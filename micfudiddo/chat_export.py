"""Prepara um som do soundboard para mandar no chat das salas.

Sons do soundboard podem ser WAV enormes; o chat aceita ate ~6 MB. Aqui o som vira um MP3 leve (ate 5 minutos),
com o ffmpeg que ja vem junto com o app. O resultado fica num cache e e reaproveitado enquanto o arquivo nao mudar.
"""

from __future__ import annotations

import hashlib
import subprocess
from pathlib import Path

MAX_SECONDS = 300
BITRATE = "128k"
MAX_BYTES = 7 * 1024 * 1024


def _ffmpeg() -> str | None:
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


VIDEO_MAX_SECONDS = 180
VIDEO_AUDIO_KBPS = 96


def chat_video(source: str, cache_dir: Path, duration: float = 0.0, ffmpeg: str | None = None, run=subprocess.run) -> dict:
    """Video do PC para o chat: MP4 (H.264 + AAC) que cabe no limite do chat (~7 MB), ate 3 minutos.

    A qualidade se ajusta a duracao: video curto sai nitido, video longo sai menor. Devolve {path, trimmed, duration}."""
    src = Path(source)
    if not src.is_file():
        raise RuntimeError("Nao achei esse video.")
    exe = ffmpeg or _ffmpeg()
    if not exe:
        raise RuntimeError("O conversor de video (ffmpeg) nao foi encontrado.")
    cache_dir = Path(cache_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)
    seconds = min(float(duration or 0.0) or VIDEO_MAX_SECONDS, VIDEO_MAX_SECONDS)
    trimmed = bool(duration and duration > VIDEO_MAX_SECONDS + 0.5)
    stat = src.stat()
    key = hashlib.sha1(f"video|{src.resolve()}|{stat.st_size}|{int(stat.st_mtime)}".encode("utf-8")).hexdigest()[:16]
    target = cache_dir / f"{key}.mp4"
    if target.is_file() and 0 < target.stat().st_size <= MAX_BYTES:
        return {"path": str(target), "trimmed": trimmed, "duration": seconds}
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    total_kbps = (MAX_BYTES * 8 / 1024) * 0.92 / max(1.0, seconds)
    video_kbps = int(min(2500, max(120, total_kbps - VIDEO_AUDIO_KBPS)))
    for attempt in range(3):
        width = 1280 if video_kbps >= 1400 else 854 if video_kbps >= 600 else 640
        temp = target.with_suffix(".tmp.mp4")
        command = [
            exe, "-hide_banner", "-loglevel", "error", "-y", "-i", str(src), "-t", str(VIDEO_MAX_SECONDS),
            "-vf", f"scale='min({width},iw)':-2", "-r", "30",
            "-c:v", "libx264", "-preset", "veryfast", "-b:v", f"{video_kbps}k", "-maxrate", f"{video_kbps}k",
            "-bufsize", f"{video_kbps * 2}k", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", f"{VIDEO_AUDIO_KBPS}k", "-ac", "2", "-movflags", "+faststart", str(temp),
        ]
        result = run(command, capture_output=True, text=True, check=False, creationflags=creationflags)
        if result.returncode != 0 or not temp.is_file():
            try:
                temp.unlink()
            except OSError:
                pass
            raise RuntimeError("Nao consegui preparar esse video para o chat.")
        if temp.stat().st_size <= MAX_BYTES:
            temp.replace(target)
            return {"path": str(target), "trimmed": trimmed, "duration": seconds}
        temp.unlink()
        video_kbps = int(video_kbps * 0.65)
    raise RuntimeError("Esse video ficou grande demais para o chat.")


def chat_export(source: str, cache_dir: Path, duration: float = 0.0, ffmpeg: str | None = None, run=subprocess.run) -> dict:
    """Converte `source` para MP3 de ate 5 minutos. Devolve {path, trimmed, duration}."""
    src = Path(source)
    if not src.is_file():
        raise RuntimeError("Nao achei o arquivo desse som.")
    cache_dir = Path(cache_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)
    stat = src.stat()
    key = hashlib.sha1(f"{src.resolve()}|{stat.st_size}|{int(stat.st_mtime)}".encode("utf-8")).hexdigest()[:16]
    target = cache_dir / f"{key}.mp3"
    trimmed = bool(duration and duration > MAX_SECONDS + 0.5)
    if target.is_file() and target.stat().st_size > 0:
        return {"path": str(target), "trimmed": trimmed, "duration": min(duration or 0.0, MAX_SECONDS)}

    exe = ffmpeg or _ffmpeg()
    if not exe:
        raise RuntimeError("O conversor de audio (ffmpeg) nao foi encontrado.")
    temp = target.with_suffix(".tmp.mp3")
    command = [
        exe, "-hide_banner", "-loglevel", "error", "-y",
        "-i", str(src),
        "-t", str(MAX_SECONDS),
        "-vn", "-ac", "2", "-ar", "44100",
        "-c:a", "libmp3lame", "-b:a", BITRATE,
        str(temp),
    ]
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    result = run(command, capture_output=True, text=True, check=False, creationflags=creationflags)
    if result.returncode != 0 or not temp.is_file():
        try:
            temp.unlink()
        except OSError:
            pass
        raise RuntimeError("Nao consegui preparar esse som para o chat.")
    if temp.stat().st_size > MAX_BYTES:
        temp.unlink()
        raise RuntimeError("Esse som ficou grande demais para o chat.")
    temp.replace(target)
    return {"path": str(target), "trimmed": trimmed, "duration": min(duration or 0.0, MAX_SECONDS)}
