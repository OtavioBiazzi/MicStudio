"""Som do PC no microfone: o que toca no PC (jogo, navegador, musica...) entra na voz que os outros ouvem.

Usa o VozLabAudioTap no modo --system (sem --allow-discord): o Discord e o proprio VozLab ficam de fora. Assim a call
nao volta para a call (eco) e os sons do soundboard e o retorno da sua voz nao entram duas vezes.

O ajudante abre quando a pessoa liga o recurso e fica aberto um tempinho depois de desligar, para o "segurar para
tocar" responder na hora nas proximas vezes. Ligar e desligar tem uma rampa curta para nao estalar."""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path

import numpy as np

from .engine import AudioRingBuffer

TAP_RATE = 48000
TAP_CHANNELS = 2
# 10 ms de PCM 16 bits estereo, o mesmo pedaco que o ajudante escreve.
CHUNK_BYTES = TAP_RATE // 100 * TAP_CHANNELS * 2


def pcm_to_mono(data: bytes) -> np.ndarray:
    usable = len(data) - (len(data) % (TAP_CHANNELS * 2))
    if usable <= 0:
        return np.zeros(0, dtype=np.float32)
    stereo = np.frombuffer(data[:usable], dtype="<i2").reshape(-1, TAP_CHANNELS).astype(np.float32)
    return (stereo.mean(axis=1) / 32768.0).astype(np.float32)


def resample_linear(samples: np.ndarray, frames: int) -> np.ndarray:
    """Estica/encolhe o bloco para `frames` amostras (o motor pode rodar a 44,1 kHz)."""
    samples = np.asarray(samples, dtype=np.float32)
    frames = int(frames)
    if samples.size == frames:
        return samples
    if samples.size == 0 or frames <= 0:
        return np.zeros(max(0, frames), dtype=np.float32)
    source_x = np.linspace(0.0, 1.0, samples.size, endpoint=False)
    target_x = np.linspace(0.0, 1.0, frames, endpoint=False)
    return np.interp(target_x, source_x, samples).astype(np.float32)


class PcAudioPassthrough:
    """Mistura o som do PC na saida do microfone virtual enquanto estiver ativo."""

    def __init__(
        self,
        executable: Path | None,
        exclude_pids: list[int] | None = None,
        popen=None,
        idle_seconds: float = 30.0,
        ramp_seconds: float = 0.03,
    ) -> None:
        import subprocess

        self.executable = Path(executable) if executable else None
        self.exclude_pids = [int(pid) for pid in (exclude_pids or []) if pid]
        self._popen = popen or subprocess.Popen
        self.idle_seconds = float(idle_seconds)
        self.ramp_seconds = max(0.001, float(ramp_seconds))
        self._lock = threading.Lock()
        self._process = None
        self._buffer = AudioRingBuffer(TAP_RATE)  # no maximo 1 s guardado
        self._active = False
        self._volume = 1.0
        self._gain_now = 0.0
        self._idle_timer: threading.Timer | None = None
        self.sources: list[str] = []
        self.error = ""

    # ---------------- estado ----------------

    @property
    def available(self) -> bool:
        return self.executable is not None

    @property
    def active(self) -> bool:
        return self._active

    @property
    def volume(self) -> float:
        return self._volume

    def set_volume(self, value) -> None:
        try:
            self._volume = max(0.0, min(10.0, float(value)))
        except (TypeError, ValueError):
            pass

    def snapshot(self) -> dict:
        return {
            "available": self.available,
            "active": self._active,
            "sources": list(self.sources),
            "error": self.error,
        }

    # ---------------- ligar / desligar ----------------

    def set_active(self, active: bool) -> bool:
        active = bool(active)
        if not active:
            with self._lock:
                self._active = False
                self._schedule_idle_stop_locked()
            return False
        if not self.available:
            self.error = "O ajudante de som do PC nao esta instalado."
            raise RuntimeError("Som do PC no microfone precisa do ajudante de som (Windows 10 versao 2004 ou mais novo).")
        with self._lock:
            self._cancel_idle_stop_locked()
            if self._process is None or self._process.poll() is not None:
                self._start_process_locked()
            self._buffer.clear()
            self._active = True
            self.error = ""
        return True

    def toggle(self) -> bool:
        return self.set_active(not self._active)

    def _start_process_locked(self) -> None:
        import subprocess

        args = [str(self.executable), "--system"]
        for pid in self.exclude_pids:
            args += ["--exclude-pid", str(pid)]
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        process = self._popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=creationflags)
        time.sleep(0.15)
        if process.poll() is not None:
            self.error = "O ajudante de som nao abriu."
            raise RuntimeError("O ajudante de som nao abriu (precisa do Windows 10 versao 2004 ou mais novo).")
        self._process = process
        self.sources = []
        threading.Thread(target=self._read_audio, args=(process,), daemon=True, name="pc-audio-read").start()
        threading.Thread(target=self._read_events, args=(process,), daemon=True, name="pc-audio-events").start()

    def _read_audio(self, process) -> None:
        stream = process.stdout
        while True:
            try:
                data = stream.read(CHUNK_BYTES)
            except Exception:
                break
            if not data:
                break
            # Desligado: continua lendo (senao o ajudante trava no cano cheio), mas joga fora.
            if self._active and self._process is process:
                self._buffer.write(pcm_to_mono(data))
        with self._lock:
            if self._process is process:
                self._process = None
                if self._active:
                    self._active = False
                    self.error = "O ajudante de som do PC parou."

    def _read_events(self, process) -> None:
        stream = process.stderr
        try:
            for raw in iter(stream.readline, b""):
                try:
                    message = json.loads(raw.decode("utf-8", "replace"))
                except Exception:
                    continue
                kind = message.get("type")
                if kind == "sources":
                    self.sources = [str(name) for name in message.get("names", [])]
                elif kind == "error":
                    self.error = str(message.get("message") or "Erro no ajudante de som.")
        except Exception:
            pass

    def _schedule_idle_stop_locked(self) -> None:
        self._cancel_idle_stop_locked()
        if self._process is None:
            return
        timer = threading.Timer(self.idle_seconds, self._idle_stop)
        timer.daemon = True
        self._idle_timer = timer
        timer.start()

    def _cancel_idle_stop_locked(self) -> None:
        if self._idle_timer is not None:
            self._idle_timer.cancel()
            self._idle_timer = None

    def _idle_stop(self) -> None:
        with self._lock:
            if self._active:
                return
            self._idle_timer = None
            self._kill_locked()

    def _kill_locked(self) -> None:
        process = self._process
        self._process = None
        self.sources = []
        if process is None:
            return
        try:
            process.kill()
        except Exception:
            pass
        try:
            process.wait(timeout=2)
        except Exception:
            pass

    def close(self) -> None:
        with self._lock:
            self._active = False
            self._cancel_idle_stop_locked()
            self._kill_locked()
        self._buffer.clear()

    # ---------------- motor de audio ----------------

    def read(self, frames: int, sample_rate: int) -> np.ndarray | None:
        """Chamado pelo motor a cada bloco. None quando desligado (e a rampa de saida ja acabou)."""
        frames = int(frames)
        target = self._volume if self._active else 0.0
        start = self._gain_now
        if start <= 0.0 and target <= 0.0:
            return None
        need = max(1, int(round(frames * TAP_RATE / max(1, int(sample_rate)))))
        block = resample_linear(self._buffer.read(need), frames)
        step = (1.0 / (self.ramp_seconds * max(1, int(sample_rate))))
        if target > start:
            end = min(target, start + step * frames)
        else:
            end = max(target, start - step * frames)
        self._gain_now = end
        if start == end:
            return block * np.float32(end)
        ramp = np.linspace(start, end, frames, endpoint=False, dtype=np.float32)
        return block * ramp
