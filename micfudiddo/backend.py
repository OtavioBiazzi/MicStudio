from __future__ import annotations

from dataclasses import asdict
import atexit
import argparse
from collections import OrderedDict, deque
from concurrent.futures import ThreadPoolExecutor
import json
import mimetypes
import os
import random
import signal
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import threading
import time
from urllib.parse import unquote, urlparse

import numpy as np

from .devices import (
    AudioDevice,
    choose_input_device,
    choose_monitor_output_device,
    choose_virtual_output_device,
    input_devices,
    likely_recording_pair_name,
    output_devices,
    query_audio_devices,
)
from .engine import AudioEngine, EngineConfig
from . import profiles as audio_profiles
from .hotkeys import HoldTracker, normalize_hotkey_text
from .pc_passthrough import PcAudioPassthrough
from .processing import EffectsSettings
from .recording import AppAudioRecorder, MultiDeviceRecorder, audiotap_path, query_record_devices
from .soundboard import (
    SoundDefaults,
    SoundLibrary,
    StreamingAudioSource,
    audio_duration_seconds,
    image_data_url,
    load_audio_mono,
    render_audio_file_edit,
    render_sound_for_playback,
    loudness_gain,
    should_level,
    resample_linear,
)
from .storage import atomic_write_json, load_json_with_backup
from .chat_export import chat_export, chat_video
from .mic_restore import describe_defaults, pick_restore_target, read_saved_defaults
from .windows_audio import (
    com_initialized,
    find_virtual_microphone_endpoint,
    get_default_capture_ids,
    restore_default_capture_ids,
    set_default_capture_id,
    list_capture_endpoints,
)


from .tts import (  # noqa: F401  (reexportados: o resto do app e os testes usam estes nomes)
    TTS_CHUNK_LIMIT,
    TTS_CHUNK_GAP_SECONDS,
    split_tts_text,
    TTS_CHUNK_TIMEOUT_SECONDS,
    TTS_MAX_PARALLEL_CHUNKS,
    TTS_CACHE_LIMIT,
    TTS_VOICES_TTL_SECONDS,
    TTS_FALLBACK_VOICES,
    _tts_audio_cache,
    _tts_audio_cache_lock,
    _tts_voices_cache,
    format_tts_offset,
    list_tts_voices,
    _synthesize_tts_chunk,
    _synthesize_sapi_chunk,
    synthesize_tts_text_to_audio,
)
from .myinstants import (  # noqa: F401  (reexportados para o resto do app e os testes)
    SoundCache,
    MYINSTANTS_CACHE,
    scrape_myinstants_page,
    fetch_myinstants_trending,
    fetch_myinstants_search,
)


SAFE_DEFAULTS_VERSION = 1
# Versao dos padroes de configuracao: 2 = a voz liga sozinha ao abrir (sem filtro).
SETTINGS_DEFAULTS_VERSION = 2

DEFAULT_APP_SETTINGS = {
    "autoStartVirtual": True,
    "rememberLastVoice": False,
    "safeDefaultsVersion": SAFE_DEFAULTS_VERSION,
    "settingsDefaultsVersion": SETTINGS_DEFAULTS_VERSION,
    "launchAtStartup": False,
    "restoreOnDisable": True,
    "minimizeToTray": True,
    "freeMemoryInTray": True,
    "allowMultipleSounds": False,
    "shortcutMuteMic": "",
    "shortcutToggleBypass": "",
    "shortcutToggleSoundboard": "",
    "shortcutToggleVoiceChanger": "",
    "shortcutRecordVoice": "",
    "shortcutRecordPC": "",
    "shortcutRecordCombo": "",
    "shortcutCommandGlitch": "Ctrl+Alt+G",
    "defaultMicOnClose": "restore",
    "defaultMicOnCloseName": "",
    "voiceEditPersistence": "save",
    "confirmClose": True,
    "closeBehavior": "ask",
    "onlinePlaybackRoute": "both",
    "onlinePreviewVolume": "0.25",
    "maxSoundVolume": "1.0",
    "clipEnabled": False,
    "clipDuration": "30",
    "shortcutClip": "",
    "clipSource": "both",
    "showTtsWidgetSpeed": True,
    "showTtsWidgetVolume": True,
    "unlimitedTts": False,
    "ttsWidgetOpacity": 82,
    "shortcutFocusTtsWidget": "",
    "shortcutToggleScreenShare": "",
    "shortcutStopSounds": "",
    # Som do PC no microfone: o botao do soundboard e a tecla (sem tecla por padrao) podem ser "segurar" ou "liga/desliga".
    "pcAudioButtonMode": "toggle",
    "shortcutPcAudio": "",
    "pcAudioShortcutMode": "hold",
    "pcAudioVolume": "1.0",
    # Perfis trocam sozinhos quando o jogo/programa ligado a eles fica em primeiro plano.
    "profileAutoSwitch": True,
    # Ao sair do jogo, volta para a voz que estava antes (alguns segundos depois, para nao trocar num Alt+Tab).
    "profileRestoreOnExit": True,
    # Nivelar volume: chave geral (desligada = recurso todo desligado) e o botao rapido "Nivelado".
    "soundLevelingEnabled": True,
    "evenSoundVolume": False,
    "keepTtsTextAfterSpeak": False,
    "ttsVolume": 100,
    "maxSoundboardStorage": 0,
    "audioSampleRate": "48000",
    "audioBufferSize": "1024",
    "inputChannels": "mono",
    "youtubeUseBrowserCookies": False,
    "importDestinationMode": "ask",
    "importDestinationTabs": ["Todos"],
    "rememberLastImportTabs": True,
    "autoOrganizeBySource": False,
    # Sons bloqueados (painel escondido): nao tocam nem pela tecla de atalho.
    "blockedSounds": [],
}

DEFAULT_PROFILE = {
    "gain": 1.0,
    "pitch": 0.0,
    "masterMicGain": 1.0,
    "masterVoiceVolume": 1.0,
    "masterPitch": 0.0,
    "masterMute": False,
    "monitor": False,
    "monitorVolume": 1.0,
    "soundboardMonitor": True,
    "soundboardMonitorVolume": 0.65,
    "effects": asdict(EffectsSettings()),
    "selected": {},
    "recordSelected": [],
    "voiceFavorites": [],
    "soundboardFavorites": [],
    "voiceRecents": [],
    "activeVoiceId": "clean",
    "audioProfiles": [],
    "activeAudioProfileId": "",
    "safeDefaultsVersion": SAFE_DEFAULTS_VERSION,
}


from .clipping import (  # noqa: F401  (reexportados para o resto do app e os testes)
    AudioClippingManager,
)


from .youtube_worker import (  # noqa: F401  (reexportados para o resto do app e os testes)
    _write_worker_status,
    _set_low_process_priority,
    run_youtube_download_worker,
)


class AppState:
    def _start_device_prefetch(self) -> None:
        """Consulta os dispositivos de audio em paralelo com o carregamento da biblioteca (economiza ~0,5 s)."""
        self._prefetch_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="micfudiddo-boot")

        def devices_job():
            with com_initialized():
                return query_audio_devices()

        def record_job():
            with com_initialized():
                return query_record_devices(include_inputs=True, include_loopback=True)

        self._prefetched = {
            "devices": self._prefetch_pool.submit(devices_job),
            "record": self._prefetch_pool.submit(record_job),
        }

    def _take_prefetched(self, key: str, fallback):
        future = (getattr(self, "_prefetched", None) or {}).pop(key, None)
        if future is not None:
            try:
                return future.result(timeout=20)
            except Exception as exc:
                print(f"Consulta antecipada de dispositivos falhou ({key}): {exc}", flush=True)
        return fallback()

    def __init__(self) -> None:
        self._start_device_prefetch()
        self.lock = threading.RLock()
        self._profile_save_lock = threading.Lock()
        self._profile_save_timer: threading.Timer | None = None
        self.engine = AudioEngine()
        self.library = SoundLibrary()
        self.app_settings_path = self.library.base_dir / "app_settings.json"
        self.profile_path = self.library.base_dir / "profile.json"
        self.settings = self.load_app_settings()
        self.profile = self.load_profile()
        self.device_recorder = MultiDeviceRecorder(self.library.base_dir / "pc_recordings")
        self.pc_recorder = self.device_recorder
        tap = audiotap_path()
        electron_pid = int(os.environ.get("VOZLAB_ELECTRON_PID", "0") or 0)
        if tap is not None:
            # Grava o som dos apps (inclui o Discord em qualquer saida), sem o proprio VozLab.
            self.pc_recorder = AppAudioRecorder(self.library.base_dir / "pc_recordings", tap, exclude_pids=[os.getpid(), electron_pid])
        # Som do PC no microfone: sem o Discord (eco da call) e sem o proprio VozLab.
        self.pc_audio = PcAudioPassthrough(tap, exclude_pids=[os.getpid(), electron_pid])
        self.pc_audio.set_volume(self.settings.get("pcAudioVolume", "1.0"))
        self.engine.set_pc_feed(self.pc_audio)
        self.clipping_manager = AudioClippingManager(self)
        self.engine._clipping_manager = self.clipping_manager
        self.combo_recording = False
        self.sound_cache: dict[str, tuple[float, int, np.ndarray]] = {}
        self.sound_cache_bytes = 0
        self.sound_cache_limit_bytes = 64 * 1024 * 1024
        self.playback_executor = ThreadPoolExecutor(max_workers=3, thread_name_prefix="micfudiddo-playback")
        self.duration_cache: dict[str, tuple[int, float]] = {}
        self._duration_cache_dirty = False
        self._storage_busy = False
        self.load_duration_cache()
        self.cover_url_cache: dict[str, tuple[int, str]] = {}
        self.devices: list[AudioDevice] = []
        self.record_devices = []
        self.windows_capture_endpoints: list[dict[str, str]] = []
        self.youtube_download_cancelled = False
        self.youtube_download_thread = None
        self.youtube_download_process = None
        self.youtube_work_dir: Path | None = None
        self.youtube_status_path: Path | None = None
        self.youtube_cancel_path: Path | None = None
        self.youtube_status = ""
        self.selected_input: int | None = None
        self.selected_input_name: str | None = None
        self.selected_input_hostapi: str | None = None
        self.selected_output: int | None = None
        self.selected_output_name: str | None = None
        self.selected_output_hostapi: str | None = None
        self.selected_monitor: int | None = None
        self.selected_monitor_name: str | None = None
        self.selected_monitor_hostapi: str | None = None
        self.gain = 1.0
        self.pitch = 0.0
        self.master_mic_gain = 1.0
        self.master_voice_volume = 1.0
        self.master_pitch = 0.0
        self.master_mute = False
        self.effects = EffectsSettings()
        self.monitor_enabled = False
        self.monitor_volume = 1.0
        self.soundboard_monitor_enabled = True
        self.soundboard_monitor_volume = 0.65
        self.record_selected_indexes: set[int] = set()
        self.api_port = 38717
        self.saved_capture_defaults_path = self.library.base_dir / "temp_capture_defaults.json"
        self.saved_capture_defaults: dict[int, str] = {}
        self.saved_capture_names: dict[int, str] = {}
        if self.saved_capture_defaults_path.exists():
            try:
                import json
                raw = json.loads(self.saved_capture_defaults_path.read_text(encoding="utf-8"))
                self.saved_capture_defaults, self.saved_capture_names = read_saved_defaults(raw)
                restored = bool(self.saved_capture_defaults) and restore_default_capture_ids(self.saved_capture_defaults)
                if not restored:
                    selected_names = self.profile.get("selected_names", {})
                    restored = self.restore_mic_by_names([*self.saved_capture_names.values(), str(selected_names.get("input") or "")])
                if restored:
                    self.saved_capture_defaults_path.unlink(missing_ok=True)
                    self.saved_capture_defaults = {}
                    print("Microfone padrao restaurado apos encerramento inesperado.", flush=True)
                elif self.saved_capture_defaults:
                    print("Restauracao pendente: mantendo os dados de seguranca do microfone.", flush=True)
            except Exception as e:
                print("Erro ao recuperar microfone padrao temporario:", e)
        self.virtual_mode_active = False
        self.monitor_only_active = False
        # A voz foi ligada pelo usuario e deve continuar ligada; o vigia religa se o audio cair.
        self.voice_wanted = False
        self.voice_problem = ""
        self.voice_notice = ""
        self._voice_recover_failures = 0
        self.status = "Backend pronto"
        self.hotkey_handles = []
        self.time_glitch_hotkey_handles = []
        self.time_glitch_hotkey_down = False
        # "Apertar" x "segurar": um disparo por pressionamento, aviso ao soltar (ver hotkeys.py).
        self._hold = HoldTracker(still_held=self._hotkey_still_held)
        self._hold_hook = None
        self._hotkey_futures = {}
        self._glitch_hold_mode = False
        self._glitch_signature = None
        self._shutdown_started = False
        
        self.custom_voices_path = self.library.base_dir / "custom_voices.json"
        self.custom_categories_path = self.library.base_dir / "custom_categories.json"
        self.theme_settings_path = self.library.base_dir / "theme_settings.json"
        self.trash_path = self.library.base_dir / "trash.json"
        
        self.custom_voices = self.load_custom_voices()
        self.custom_categories = self.load_custom_categories()
        self.theme_settings = self.load_theme_settings()
        self.trash_bin = self.load_trash_bin()

        self.refresh_devices()
        self.refresh_record_devices()
        self.apply_profile()
        self.online_cache_dir = self.library.base_dir / "online_cache"
        self.clean_online_cache()
        self.refresh_windows_capture_endpoints()
        self.register_hotkeys()
        self.clipping_manager.update()

    def load_custom_voices(self) -> list:
        raw = load_json_with_backup(self.custom_voices_path, [])
        if isinstance(raw, dict) and isinstance(raw.get("voices"), list):
            return raw["voices"]
        if isinstance(raw, list):
            return raw
        return []

    def save_custom_voices(self) -> None:
        data = {
            "version": "1.0",
            "voices": self.custom_voices
        }
        atomic_write_json(self.custom_voices_path, data)

    def load_custom_categories(self) -> dict:
        default_cats = {
            "version": "1.0",
            "soundboard": ["Geral", "Memes", "Anime", "Jogos", "Troll", "Notificações", "Customizados", "Gravações"],
            "voices": ["Humanos", "Robôs", "Monstros", "Anime", "Jogos", "Sci-Fi", "Memes", "Customizadas"]
        }
        raw = load_json_with_backup(self.custom_categories_path, {}, dict)
        if isinstance(raw, dict):
            for key in ["soundboard", "voices"]:
                if key not in raw or not isinstance(raw[key], list):
                    raw[key] = default_cats[key]
            return raw
        return default_cats

    def save_custom_categories(self) -> None:
        atomic_write_json(self.custom_categories_path, self.custom_categories)

    def load_theme_settings(self) -> dict:
        default_theme = {
            "version": "1.0",
            "accentColor": "purple",
            "customPalette": None,
            "glowIntensity": 1.0,
            "animationSpeed": 1.0,
            "layoutDensity": "comfort",
            "cardStyle": "premium",
            "gridSize": "normal",
            "reduceEffects": False,
            "darknessLevel": "normal",
            "savedThemes": []
        }
        raw = load_json_with_backup(self.theme_settings_path, {}, dict)
        if isinstance(raw, dict):
            theme = dict(default_theme)
            theme.update(raw)
            return theme
        return default_theme

    def save_theme_settings(self) -> None:
        atomic_write_json(self.theme_settings_path, self.theme_settings)

    def load_trash_bin(self) -> list:
        return load_json_with_backup(self.trash_path, [], list)

    def save_trash_bin(self) -> None:
        atomic_write_json(self.trash_path, self.trash_bin)

    def clean_online_cache(self) -> None:
        try:
            if self.online_cache_dir.exists():
                import shutil
                shutil.rmtree(self.online_cache_dir)
            self.online_cache_dir.mkdir(parents=True, exist_ok=True)
        except Exception as e:
            print("Erro ao limpar cache temporario online:", e)

    def refresh_windows_capture_endpoints(self) -> None:
        try:
            self.windows_capture_endpoints = [
                {"id": endpoint.id, "name": endpoint.name}
                for endpoint in list_capture_endpoints()
            ]
        except Exception as exc:
            print("Erro ao listar endpoints de captura do Windows:", exc)
            self.windows_capture_endpoints = []

    @property
    def duration_cache_path(self) -> Path:
        return self.library.base_dir / "duration_cache.json"

    def load_duration_cache(self) -> None:
        raw = load_json_with_backup(self.duration_cache_path, {}, dict)
        for path, entry in raw.items():
            try:
                self.duration_cache[str(path)] = (int(entry[0]), float(entry[1]))
            except (TypeError, ValueError, IndexError):
                continue

    def save_duration_cache(self) -> None:
        if not self._duration_cache_dirty:
            return
        self._duration_cache_dirty = False
        try:
            atomic_write_json(
                self.duration_cache_path,
                {path: [mtime, duration] for path, (mtime, duration) in self.duration_cache.items()},
            )
        except OSError as exc:
            print("Falha ao gravar o cache de duracoes:", exc, flush=True)

    def cached_audio_duration(self, path: str) -> float:
        try:
            stat = Path(path).stat()
        except OSError:
            return 0.0
        cached = self.duration_cache.get(path)
        if cached and cached[0] == stat.st_mtime_ns:
            return cached[1]
        duration = audio_duration_seconds(path)
        self.duration_cache[path] = (stat.st_mtime_ns, duration)
        self._duration_cache_dirty = True
        return duration

    def cached_cover_url(self, path: str) -> str:
        if not path:
            return ""
        try:
            stat = Path(path).stat()
        except OSError:
            return ""
        cached = self.cover_url_cache.get(path)
        if cached and cached[0] == stat.st_mtime_ns:
            return cached[1]
        cover_url = image_data_url(path)
        self.cover_url_cache[path] = (stat.st_mtime_ns, cover_url)
        return cover_url

    def load_app_settings(self) -> dict:
        raw = load_json_with_backup(self.app_settings_path, {}, dict)
        settings = dict(DEFAULT_APP_SETTINGS)
        if isinstance(raw, dict):
            settings.update({key: raw[key] for key in DEFAULT_APP_SETTINGS if key in raw})
            if raw.get("safeDefaultsVersion", 0) < SAFE_DEFAULTS_VERSION:
                # Antes o padrao ligava a rota virtual sozinho; migra uma unica vez.
                settings["safeDefaultsVersion"] = SAFE_DEFAULTS_VERSION
            if int(raw.get("settingsDefaultsVersion", 0) or 0) < SETTINGS_DEFAULTS_VERSION:
                # A voz deve abrir ligada e sem filtro; migra uma unica vez (a escolha seguinte do usuario e respeitada).
                settings["autoStartVirtual"] = True
                settings["settingsDefaultsVersion"] = SETTINGS_DEFAULTS_VERSION
        return settings

    def save_app_settings(self) -> None:
        atomic_write_json(self.app_settings_path, self.settings)

    def update_settings(self, patch: dict) -> None:
        patch = dict(patch or {})
        previous_time_glitch_hotkey = self.time_glitch_hotkey_signature()
        previous_pc_hotkey = self.pc_audio_hotkey_signature()
        if "sampleRate" in patch and "audioSampleRate" not in patch:
            patch["audioSampleRate"] = patch["sampleRate"]
        if "bufferSize" in patch and "audioBufferSize" not in patch:
            patch["audioBufferSize"] = patch["bufferSize"]

        audio_keys = {"audioSampleRate", "audioBufferSize", "inputChannels"}
        audio_changed = any(str(self.settings.get(key)) != str(patch.get(key)) for key in audio_keys if key in patch)
        was_running = self.engine.running
        was_virtual = self.virtual_mode_active
        was_monitor_only = self.monitor_only_active

        for key in DEFAULT_APP_SETTINGS:
            if key in patch:
                default_val = DEFAULT_APP_SETTINGS[key]
                if isinstance(default_val, bool):
                    self.settings[key] = bool(patch[key])
                elif isinstance(default_val, list):
                    self.settings[key] = [str(value).strip() for value in (patch[key] or []) if str(value).strip()]
                else:
                    self.settings[key] = str(patch[key])
        self.save_app_settings()
        self.clipping_manager.update()
        if "pcAudioVolume" in patch:
            self.pc_audio.set_volume(self.settings.get("pcAudioVolume", "1.0"))
        if self.pc_audio_hotkey_signature() != previous_pc_hotkey:
            self.set_pc_audio(False)  # trocou a tecla/modo com o som ligado: nao deixa preso
            self.register_hotkeys()
        if self.time_glitch_hotkey_signature() != previous_time_glitch_hotkey:
            self.refresh_time_glitch_hotkey()
        if audio_changed and was_running:
            if was_virtual:
                self.activate_virtual()
            elif was_monitor_only:
                self.start_monitor_only()
            else:
                self.start()

    def preferred_sample_rate(self) -> int | None:
        value = str(self.settings.get("audioSampleRate", "auto")).strip().lower()
        if value in {"", "auto", "automatico", "automático"}:
            return None
        try:
            sample_rate = int(float(value))
        except (TypeError, ValueError):
            return None
        return sample_rate if 8000 <= sample_rate <= 192000 else None

    def preferred_block_size(self) -> int | None:
        value = str(self.settings.get("audioBufferSize", "1024")).strip()
        try:
            block_size = int(float(value))
        except (TypeError, ValueError):
            return 1024
        return block_size if 64 <= block_size <= 4096 else 1024

    def preferred_input_channels(self) -> int:
        value = str(self.settings.get("inputChannels", "mono")).strip().lower()
        return 2 if value == "stereo" else 1

    def resolve_import_tabs(self, requested_tabs=None, source_kind: str = "local") -> list[str]:
        source_kind = str(source_kind or "local").strip().lower()
        source_labels = {
            "youtube": "YouTube",
            "tiktok": "TikTok",
            "local": "Importados do PC",
            "online": "Online",
            "tts": "TTS",
            "recording": "Gravacoes",
        }
        tabs = [str(tab).strip() for tab in (requested_tabs or []) if str(tab).strip()]
        mode = str(self.settings.get("importDestinationMode", "ask") or "ask")
        if not tabs:
            if mode in {"auto_tabs", "remember_last"}:
                tabs = [
                    str(tab).strip()
                    for tab in (self.settings.get("importDestinationTabs") or [])
                    if str(tab).strip()
                ]
            elif mode == "source":
                tabs = [source_labels.get(source_kind, source_kind.title()) if source_kind else "Todos"]
            else:
                tabs = ["Todos"]
        if bool(self.settings.get("autoOrganizeBySource", False)) and source_kind in {"youtube", "tiktok", "local", "online", "tts", "recording"}:
            label = source_labels.get(source_kind, source_kind.title())
            if label not in tabs:
                tabs.append(label)
        if "Todos" not in tabs:
            tabs.insert(0, "Todos")
        deduped = []
        for tab in tabs:
            if tab not in deduped:
                deduped.append(tab)
        if bool(self.settings.get("rememberLastImportTabs", True)):
            self.settings["importDestinationTabs"] = deduped
            self.save_app_settings()
        return deduped

    def _youtube_worker_command(self, job_path: Path) -> list[str]:
        import sys

        if getattr(sys, "frozen", False):
            return [sys.executable, "--youtube-worker", str(job_path)]
        return [sys.executable, "-m", "micfudiddo.backend", "--youtube-worker", str(job_path)]

    def start_youtube_import(self, youtube_url: str, tabs=None) -> None:
        import subprocess
        import tempfile
        import uuid

        youtube_url = str(youtube_url or "").strip()
        if not youtube_url:
            raise RuntimeError("URL ausente.")
        source_kind = "tiktok" if "tiktok." in youtube_url.lower() else "youtube"
        destination_tabs = self.resolve_import_tabs(tabs, source_kind)

        with self.lock:
            if self.youtube_download_process and self.youtube_download_process.poll() is None:
                raise RuntimeError("Ja existe um download em andamento.")
            if self.youtube_download_thread and self.youtube_download_thread.is_alive():
                raise RuntimeError("Ja existe um download em andamento.")

            self.youtube_download_cancelled = False
            self.youtube_status = "Iniciando download..."

        work_dir = Path(tempfile.gettempdir()) / f"micfudiddo_yt_{uuid.uuid4().hex}"
        work_dir.mkdir(parents=True, exist_ok=True)
        status_path = work_dir / "status.json"
        cancel_path = work_dir / "cancel.flag"
        job_path = work_dir / "job.json"
        job = {
            "url": youtube_url,
            "workDir": str(work_dir),
            "statusPath": str(status_path),
            "cancelPath": str(cancel_path),
            "useBrowserCookies": bool(self.settings.get("youtubeUseBrowserCookies", False)),
            "source": source_kind,
            "tabs": destination_tabs,
        }
        job_path.write_text(json.dumps(job, ensure_ascii=False), encoding="utf-8")

        creationflags = 0
        if hasattr(subprocess, "CREATE_NO_WINDOW"):
            creationflags |= subprocess.CREATE_NO_WINDOW
        if hasattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS"):
            creationflags |= subprocess.BELOW_NORMAL_PRIORITY_CLASS

        process = subprocess.Popen(
            self._youtube_worker_command(job_path),
            cwd=str(Path(__file__).resolve().parent.parent),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=creationflags,
        )

        with self.lock:
            self.youtube_download_process = process
            self.youtube_work_dir = work_dir
            self.youtube_status_path = status_path
            self.youtube_cancel_path = cancel_path

        self.youtube_download_thread = threading.Thread(
            target=self._monitor_youtube_import,
            args=(process, work_dir, status_path, cancel_path),
            daemon=True,
        )
        self.youtube_download_thread.start()

    def _monitor_youtube_import(self, process, work_dir: Path, status_path: Path, cancel_path: Path) -> None:
        import shutil

        final_payload: dict | None = None
        while True:
            payload = None
            if status_path.exists():
                try:
                    payload = json.loads(status_path.read_text(encoding="utf-8"))
                except Exception:
                    payload = None
            if payload:
                final_payload = payload
                message = str(payload.get("message") or "")
                if message:
                    with self.lock:
                        self.youtube_status = message
                if payload.get("state") in {"done", "error", "cancelled"}:
                    break

            if process.poll() is not None:
                time.sleep(0.15)
                if status_path.exists():
                    try:
                        final_payload = json.loads(status_path.read_text(encoding="utf-8"))
                    except Exception:
                        pass
                if not final_payload or final_payload.get("state") not in {"done", "error", "cancelled"}:
                    final_payload = {
                        "state": "cancelled" if cancel_path.exists() else "error",
                        "message": "Importacao cancelada." if cancel_path.exists() else "Erro: processo de download encerrou sem resultado.",
                    }
                break

            time.sleep(0.25)

        try:
            state = (final_payload or {}).get("state")
            if state == "done" and not self.youtube_download_cancelled:
                audio_path = Path(str(final_payload.get("audioPath", "")))
                name = str(final_payload.get("name") or "som_youtube")
                tabs = final_payload.get("tabs") or []
                source_kind = str(final_payload.get("source") or "youtube")
                source_url = str(final_payload.get("url") or "")
                if not audio_path.exists():
                    raise RuntimeError("Arquivo baixado nao foi encontrado.")
                with self.lock:
                    self.youtube_status = "Adicionando a biblioteca..."
                    item = self.library.add_file(
                        str(audio_path),
                        category=(tabs[1] if isinstance(tabs, list) and len(tabs) > 1 else "Geral"),
                        name=name,
                        tabs=tabs,
                        source_kind=source_kind,
                        source_url=source_url,
                    )
                    self.youtube_status = f"Concluido: '{item.name}' importado!"
                    self.register_hotkeys()
            elif state == "cancelled":
                with self.lock:
                    self.youtube_status = "Importacao cancelada."
            else:
                with self.lock:
                    self.youtube_status = str((final_payload or {}).get("message") or "Erro ao importar audio.")
        except Exception as exc:
            with self.lock:
                self.youtube_status = f"Erro: {exc}"
        finally:
            with self.lock:
                self.youtube_download_process = None
                self.youtube_work_dir = None
                self.youtube_status_path = None
                self.youtube_cancel_path = None
                self.youtube_download_cancelled = False
            try:
                shutil.rmtree(work_dir, ignore_errors=True)
            except Exception:
                pass

    def cancel_youtube_import(self) -> None:
        with self.lock:
            self.youtube_download_cancelled = True
            self.youtube_status = "Cancelando..."
            cancel_path = self.youtube_cancel_path
            process = self.youtube_download_process
        if cancel_path is not None:
            try:
                cancel_path.write_text("cancelled", encoding="utf-8")
            except Exception:
                pass
        if process is not None and process.poll() is None:
            try:
                process.terminate()
            except Exception:
                pass

    def load_profile(self) -> dict:
        raw = load_json_with_backup(self.profile_path, {}, dict)
        profile = json.loads(json.dumps(DEFAULT_PROFILE))
        if isinstance(raw, dict):
            for key in DEFAULT_PROFILE:
                if key in raw:
                    profile[key] = raw[key]
            if raw.get("safeDefaultsVersion", 0) < SAFE_DEFAULTS_VERSION:
                profile["monitor"] = False
        profile["safeDefaultsVersion"] = SAFE_DEFAULTS_VERSION
        if not self.settings.get("rememberLastVoice", False):
            # Abre sempre sem filtro; favoritos, dispositivos e volumes continuam salvos.
            for key in ("gain", "pitch", "effects", "activeVoiceId"):
                profile[key] = json.loads(json.dumps(DEFAULT_PROFILE[key]))
        return profile

    def find_device_index(self, name: str | None, hostapi: str | None, direction: str) -> int | None:
        if name is None:
            return None
        # Try to match both name and hostapi
        for device in self.devices:
            if direction == "input" and device.max_input_channels <= 0:
                continue
            if direction == "output" and device.max_output_channels <= 0:
                continue
            if device.name == name and (hostapi is None or device.hostapi == hostapi):
                return device.index
        # Fallback to name only
        for device in self.devices:
            if direction == "input" and device.max_input_channels <= 0:
                continue
            if direction == "output" and device.max_output_channels <= 0:
                continue
            if device.name == name:
                return device.index
        return None

    def update_device_names(self) -> None:
        input_dev = self.device_by_index(self.selected_input)
        self.selected_input_name = input_dev.name if input_dev else None
        self.selected_input_hostapi = input_dev.hostapi if input_dev else None

        output_dev = self.device_by_index(self.selected_output)
        self.selected_output_name = output_dev.name if output_dev else None
        self.selected_output_hostapi = output_dev.hostapi if output_dev else None

        monitor_dev = self.device_by_index(self.selected_monitor)
        self.selected_monitor_name = monitor_dev.name if monitor_dev else None
        self.selected_monitor_hostapi = monitor_dev.hostapi if monitor_dev else None

    def _validated_device_index(self, value, direction: str, *, allow_none: bool = False) -> int | None:
        if value is None or value == "":
            if allow_none:
                return None
            raise RuntimeError("Selecione um dispositivo de audio valido.")
        try:
            index = int(value)
        except (TypeError, ValueError) as exc:
            raise RuntimeError("Dispositivo de audio invalido.") from exc
        device = self.device_by_index(index)
        if device is None:
            raise RuntimeError("O dispositivo selecionado nao esta mais disponivel. Atualize a lista.")
        if direction == "input" and device.max_input_channels <= 0:
            raise RuntimeError("O dispositivo selecionado nao possui entrada de audio.")
        if direction == "output" and device.max_output_channels <= 0:
            raise RuntimeError("O dispositivo selecionado nao possui saida de audio.")
        return index

    def _restart_after_device_change(self, monitor_only: bool) -> None:
        errors: list[str] = []
        for delay in (0.08, 0.2, 0.4):
            time.sleep(delay)
            try:
                if monitor_only:
                    self.start_monitor_only()
                else:
                    self.start()
                return
            except Exception as exc:
                errors.append(str(exc))
                self.engine.stop()
                self.monitor_only_active = False
        raise RuntimeError(errors[-1] if errors else "Nao foi possivel reiniciar o audio.")

    def change_device_selection(self, selected: dict) -> None:
        previous = (self.selected_input, self.selected_output, self.selected_monitor)
        next_input, next_output, next_monitor = previous
        if "input" in selected:
            next_input = self._validated_device_index(selected.get("input"), "input")
        if "output" in selected:
            next_output = self._validated_device_index(selected.get("output"), "output")
        if "monitor" in selected:
            next_monitor = self._validated_device_index(selected.get("monitor"), "output", allow_none=True)
        next_selection = (next_input, next_output, next_monitor)
        if next_selection == previous:
            return

        was_running = self.engine.running
        was_monitor_only = self.monitor_only_active
        if was_running:
            self.stop()

        self.selected_input, self.selected_output, self.selected_monitor = next_selection
        self.update_device_names()
        try:
            if was_running:
                self._restart_after_device_change(was_monitor_only)
        except Exception as switch_error:
            self.engine.stop()
            self.monitor_only_active = False
            self.selected_input, self.selected_output, self.selected_monitor = previous
            self.update_device_names()
            rollback_error = None
            try:
                self._restart_after_device_change(was_monitor_only)
            except Exception as exc:
                rollback_error = exc
            if rollback_error is not None:
                self.status = f"Falha ao trocar e restaurar o dispositivo: {rollback_error}"
            else:
                self.status = "Troca cancelada; dispositivo anterior restaurado."
            raise RuntimeError(f"Nao foi possivel usar o dispositivo selecionado: {switch_error}") from switch_error

        self.save_profile()

    def apply_profile(self) -> None:
        self.gain = max(0.0, float(self.profile.get("gain", 1.0)))
        self.pitch = float(self.profile.get("pitch", 0.0))
        self.master_mic_gain = max(0.0, float(self.profile.get("masterMicGain", 1.0)))
        self.master_voice_volume = max(0.0, float(self.profile.get("masterVoiceVolume", 1.0)))
        self.master_pitch = float(self.profile.get("masterPitch", 0.0))
        self.master_mute = bool(self.profile.get("masterMute", False))
        self.monitor_enabled = bool(self.profile.get("monitor", False))
        self.monitor_volume = max(0.0, min(3.0, float(self.profile.get("monitorVolume", 1.0))))
        self.soundboard_monitor_enabled = bool(self.profile.get("soundboardMonitor", True))
        self.soundboard_monitor_volume = max(0.0, min(3.0, float(self.profile.get("soundboardMonitorVolume", 0.65))))
        effects = self.profile.get("effects", {})
        if isinstance(effects, dict):
            self.effects = EffectsSettings.from_mapping(effects)

        self.audio_profiles = audio_profiles.sanitize_profile_list(self.profile.get("audioProfiles", []))
        remembered_profile = str(self.profile.get("activeAudioProfileId", "") or "")
        # Sem "lembrar a ultima voz", o app abre em Sem efeito e nenhum perfil fica marcado como ativo.
        self.active_audio_profile_id = (
            remembered_profile
            if (getattr(self, "settings", None) or {}).get("rememberLastVoice", False)
            and any(p["id"] == remembered_profile for p in self.audio_profiles)
            else ""
        )
        self.profile_notice = ""
        self._last_foreground_exe = ""
        self._game_switcher = audio_profiles.GameProfileSwitcher()
        self.voice_favorites = list(self.profile.get("voiceFavorites", []))
        self.soundboard_favorites = list(self.profile.get("soundboardFavorites", []))
        self.voice_recents = list(self.profile.get("voiceRecents", []))
        self.active_voice_id = str(self.profile.get("activeVoiceId", "clean"))
        if self.active_voice_id == "glitched_temporal" and (
                not isinstance(effects, dict) or "time_glitch_clean_voice" not in effects):
            migrated_effects = asdict(self.effects)
            migrated_effects["time_glitch_clean_voice"] = True
            if self.gain == 2.8:
                self.gain = 1.0
            if self.effects.time_glitch_voice_duck == 1:
                migrated_effects["time_glitch_voice_duck"] = 0.35
            self.effects = EffectsSettings.from_mapping(migrated_effects)
        self.voice_bypassed = False
        self.controls_revision = 0

        selected = self.profile.get("selected", {})
        selected_names = self.profile.get("selected_names", {})
        if isinstance(selected, dict):
            # Tenta resolver por nome primeiro
            input_idx = self.find_device_index(selected_names.get("input"), selected_names.get("input_hostapi"), "input")
            if input_idx is None:
                input_idx = _existing_device_index(self.devices, selected.get("input"), self.selected_input)
            self.selected_input = input_idx

            output_idx = self.find_device_index(selected_names.get("output"), selected_names.get("output_hostapi"), "output")
            if output_idx is None:
                output_idx = _existing_device_index(self.devices, selected.get("output"), self.selected_output)
            self.selected_output = output_idx

            monitor_idx = self.find_device_index(selected_names.get("monitor"), selected_names.get("monitor_hostapi"), "output")
            if monitor_idx is None:
                monitor_idx = _existing_device_index(self.devices, selected.get("monitor"), self.selected_monitor)
            self.selected_monitor = monitor_idx

        self.update_device_names()

        selected_records = self.profile.get("recordSelected", [])
        try:
            self.record_selected_indexes = {int(value) for value in selected_records}
        except (TypeError, ValueError):
            self.record_selected_indexes = set()

        if self.engine.running:
            self.engine.set_controls(
                self.gain,
                self.pitch,
                self.effects,
                monitor_volume=self.monitor_volume,
                soundboard_monitor_enabled=self.soundboard_monitor_enabled,
                soundboard_monitor_volume=self.soundboard_monitor_volume,
                master_mic_gain=self.master_mic_gain,
                master_voice_volume=self.master_voice_volume,
                master_pitch=self.master_pitch,
                master_mute=self.master_mute,
            )

    def request_save_profile(self, delay: float = 0.5) -> None:
        """Agrupa gravacoes do perfil: arrastar um slider nao grava em disco a cada passo."""
        with self._profile_save_lock:
            if self._profile_save_timer is not None:
                return
            timer = threading.Timer(delay, self.flush_profile)
            timer.daemon = True
            self._profile_save_timer = timer
            timer.start()

    def flush_profile(self) -> None:
        with self._profile_save_lock:
            timer, self._profile_save_timer = self._profile_save_timer, None
        if timer is None:
            return
        timer.cancel()
        with self.lock:
            self.save_profile()

    def save_profile(self) -> None:
        saved_voice = self.profile if getattr(self, "voice_bypassed", False) else {
            "gain": self.gain, "pitch": self.pitch, "effects": asdict(self.effects)
        }
        self.profile = {
            "gain": saved_voice.get("gain", self.gain),
            "pitch": saved_voice.get("pitch", self.pitch),
            "masterMicGain": self.master_mic_gain,
            "masterVoiceVolume": self.master_voice_volume,
            "masterPitch": self.master_pitch,
            "masterMute": self.master_mute,
            "monitor": self.monitor_enabled,
            "monitorVolume": self.monitor_volume,
            "soundboardMonitor": self.soundboard_monitor_enabled,
            "soundboardMonitorVolume": self.soundboard_monitor_volume,
            "effects": saved_voice.get("effects", asdict(self.effects)),
            "selected": {
                "input": self.selected_input,
                "output": self.selected_output,
                "monitor": self.selected_monitor,
            },
            "selected_names": {
                "input": self.selected_input_name,
                "input_hostapi": self.selected_input_hostapi,
                "output": self.selected_output_name,
                "output_hostapi": self.selected_output_hostapi,
                "monitor": self.selected_monitor_name,
                "monitor_hostapi": self.selected_monitor_hostapi,
            },
            "recordSelected": sorted(self.record_selected_indexes),
            "recordUsesApps": isinstance(self.pc_recorder, AppAudioRecorder),
            "voiceFavorites": self.voice_favorites,
            "soundboardFavorites": self.soundboard_favorites,
            "voiceRecents": self.voice_recents,
            "activeVoiceId": self.active_voice_id,
            "audioProfiles": self.audio_profiles,
            "activeAudioProfileId": self.active_audio_profile_id,
            "safeDefaultsVersion": SAFE_DEFAULTS_VERSION,
        }
        atomic_write_json(self.profile_path, self.profile)

    def refresh_devices(self) -> None:
        self.devices = self._take_prefetched("devices", query_audio_devices)
        
        # Tenta resolver pelos nomes salvos
        input_idx = self.find_device_index(self.selected_input_name, self.selected_input_hostapi, "input")
        if input_idx is not None:
            self.selected_input = input_idx
        elif not self.device_by_index(self.selected_input):
            input_device = choose_input_device(self.devices)
            self.selected_input = input_device.index if input_device else None

        output_idx = self.find_device_index(self.selected_output_name, self.selected_output_hostapi, "output")
        if output_idx is not None:
            self.selected_output = output_idx
        elif not self.device_by_index(self.selected_output):
            output_device = choose_virtual_output_device(self.devices)
            self.selected_output = output_device.index if output_device else None

        monitor_idx = self.find_device_index(self.selected_monitor_name, self.selected_monitor_hostapi, "output")
        if monitor_idx is not None:
            self.selected_monitor = monitor_idx
        elif not self.device_by_index(self.selected_monitor):
            monitor_device = choose_monitor_output_device(self.devices, self.selected_output)
            self.selected_monitor = monitor_device.index if monitor_device else None

        self.update_device_names()
        self.refresh_windows_capture_endpoints()

    def refresh_record_devices(self) -> None:
        self.record_devices = self._take_prefetched(
            "record", lambda: query_record_devices(include_inputs=True, include_loopback=True)
        )

    def device_by_index(self, index: int | None) -> AudioDevice | None:
        if index is None:
            return None
        for device in self.devices:
            if device.index == index:
                return device
        return None

    def config(self) -> EngineConfig:
        input_device = self.device_by_index(self.selected_input)
        if input_device is None:
            raise RuntimeError("Nenhum microfone selecionado.")
        return EngineConfig(
            input_device=input_device,
            processed_output_device=self.device_by_index(self.selected_output),
            monitor_output_device=self.device_by_index(self.selected_monitor),
            gain=self.gain,
            pitch_semitones=self.pitch,
            effects=self.effects,
            monitor_enabled=self.monitor_enabled,
            monitor_volume=self.monitor_volume,
            soundboard_monitor_enabled=self.soundboard_monitor_enabled,
            soundboard_monitor_volume=self.soundboard_monitor_volume,
            master_mic_gain=self.master_mic_gain,
            master_voice_volume=self.master_voice_volume,
            master_pitch=self.master_pitch,
            master_mute=self.master_mute,
            preferred_sample_rate=self.preferred_sample_rate(),
            preferred_block_size=self.preferred_block_size(),
            input_channels=self.preferred_input_channels(),
        )

    def register_hotkeys(self) -> None:
        try:
            import keyboard
        except Exception as e:
            print("keyboard library not available or error:", e)
            return
            
        with self.lock:
            if hasattr(self, "hotkey_handles"):
                for handle in self.hotkey_handles:
                    try:
                        keyboard.remove_hotkey(handle)
                    except Exception:
                        pass
            self.hotkey_handles = []
            
            for item in self.library.items:
                if not item.shortcut:
                    continue
                hotkey = item.shortcut.strip().lower().replace("control", "ctrl").replace("commandorcontrol", "ctrl").replace("cmdorctrl", "ctrl").replace(" ", "")
                if not hotkey:
                    continue
                try:
                    handle = keyboard.add_hotkey(
                        hotkey, 
                        lambda item_id=item.id, combo=hotkey: self._sound_hotkey_pressed(item_id, combo),
                        suppress=False
                    )
                    self.hotkey_handles.append(handle)
                except Exception as e:
                    print(f"Error registering hotkey {hotkey} for sound {item.name}: {e}")
        for profile in self.audio_profiles:
            hotkey = str(profile.get("hotkey") or "").strip().lower().replace("control", "ctrl").replace(" ", "")
            if not hotkey:
                continue
            try:
                handle = keyboard.add_hotkey(
                    hotkey,
                    lambda profile_id=profile["id"], combo=hotkey: self._profile_hotkey_pressed(profile_id, combo),
                    suppress=False,
                )
                self.hotkey_handles.append(handle)
            except Exception as e:
                print(f"Error registering hotkey {hotkey} for profile {profile['name']}: {e}")
        pc_hotkey = normalize_hotkey_text((getattr(self, "settings", None) or {}).get("shortcutPcAudio", ""))
        if pc_hotkey:
            try:
                handle = keyboard.add_hotkey(
                    pc_hotkey,
                    lambda combo=pc_hotkey: self._pc_audio_hotkey_pressed(combo),
                    suppress=False,
                )
                self.hotkey_handles.append(handle)
            except Exception as e:
                print(f"Error registering PC audio hotkey {pc_hotkey}: {e}")
        self._ensure_key_hook()
        self.refresh_time_glitch_hotkey()

    # ---------------- apertar x segurar ----------------

    def _hotkey_still_held(self, hotkey: str) -> bool:
        try:
            import keyboard

            return bool(keyboard.is_pressed(hotkey))
        except Exception:
            return True

    def _ensure_key_hook(self) -> None:
        """Um unico observador de teclas soltas para todos os atalhos (som, perfil e glitch)."""
        if self._hold_hook is not None:
            return
        try:
            import keyboard

            self._hold_hook = keyboard.hook(self._on_global_key_event, suppress=False)
        except Exception as exc:
            print("Nao foi possivel observar as teclas soltas:", exc)

    def _on_global_key_event(self, event) -> None:
        if getattr(event, "event_type", "") != "up":
            return
        for hotkey_id in self._hold.key_up(getattr(event, "name", "")):
            try:
                self._on_hotkey_released(hotkey_id)
            except Exception as exc:
                print("Atalho solto:", exc)

    def _on_hotkey_released(self, hotkey_id: str) -> None:
        if hotkey_id == "pcaudio":
            future = self._hotkey_futures.pop(hotkey_id, None)
            if self.pc_audio_shortcut_mode() != "hold":
                return

            def release(*_args) -> None:
                self.set_pc_audio(False)

            # Soltou antes de terminar de ligar: desliga logo depois que ligar.
            if future is not None and not future.done():
                future.add_done_callback(release)
            else:
                release()
            return
        if hotkey_id == "glitch":
            self.time_glitch_hotkey_down = False
            # So solta o glitch se ainda for a mesma configuracao/voz que foi registrada (callback velho nao pode parar uma voz nova).
            if self._glitch_hold_mode and self.time_glitch_hotkey_signature() == getattr(self, "_glitch_signature", None):
                self.engine.release_time_glitch()
            return
        if hotkey_id.startswith("sound:"):
            item_id = hotkey_id[len("sound:"):]
            future = self._hotkey_futures.pop(hotkey_id, None)
            item = self.library.by_id(item_id)
            if item is not None and str(item.playback_mode or "").strip().lower() == "hold_loop":
                # "Segurar para repetir": soltou a tecla, para o som (depois que ele de fato comecou a tocar).
                def stop(*_args) -> None:
                    self.engine.stop_sound(sound_id=item_id)

                if future is not None and not future.done():
                    future.add_done_callback(stop)
                else:
                    stop()

    def _sound_hotkey_pressed(self, item_id: str, hotkey: str) -> None:
        hotkey_id = f"sound:{item_id}"
        if not self._hold.press(hotkey_id, hotkey):
            return  # repeticao automatica do teclado enquanto a tecla esta segurada
        try:
            self._hotkey_futures[hotkey_id] = self.playback_executor.submit(self._play_sound_from_hotkey, item_id)
        except RuntimeError:
            self._hold.release(hotkey_id)  # o app esta fechando

    # ---------------- som do PC no microfone ----------------

    def pc_audio_snapshot(self) -> dict:
        pc_audio = getattr(self, "pc_audio", None)
        if pc_audio is None:
            return {"available": False, "active": False, "sources": [], "error": "", "volume": 1.0}
        return {**pc_audio.snapshot(), "volume": pc_audio.volume}

    def pc_audio_shortcut_mode(self) -> str:
        return "toggle" if str(self.settings.get("pcAudioShortcutMode", "hold")) == "toggle" else "hold"

    def pc_audio_hotkey_signature(self) -> tuple:
        return (normalize_hotkey_text(self.settings.get("shortcutPcAudio", "")), self.pc_audio_shortcut_mode())

    def set_pc_audio(self, active: bool) -> bool:
        """Liga/desliga o som do PC no microfone. Ligar tambem liga o audio, como tocar um som."""
        if getattr(self, "pc_audio", None) is None:
            if active:
                raise RuntimeError("Som do PC no microfone indisponivel.")
            return False
        if not active:
            return self.pc_audio.set_active(False)
        if not self.engine.running:
            with self.lock:
                if not self.engine.running:
                    self.start()
        return self.pc_audio.set_active(True)

    def _pc_audio_hotkey_pressed(self, hotkey: str) -> None:
        if not self._hold.press("pcaudio", hotkey):
            return  # repeticao automatica do teclado enquanto a tecla esta segurada
        hold = self.pc_audio_shortcut_mode() == "hold"

        def run() -> None:
            try:
                if hold:
                    self.set_pc_audio(True)
                else:
                    self.set_pc_audio(not self.pc_audio.active)
            except Exception as exc:
                print("Atalho do som do PC:", exc, flush=True)

        try:
            self._hotkey_futures["pcaudio"] = self.playback_executor.submit(run)
        except RuntimeError:
            self._hold.release("pcaudio")  # o app esta fechando

    def _play_sound_from_hotkey(self, item_id: str) -> None:
        try:
            self.play_sound(item_id)
        except Exception as exc:
            print("Atalho de som:", exc, flush=True)

    def _profile_hotkey_pressed(self, profile_id: str, hotkey: str) -> None:
        if not self._hold.press(f"profile:{profile_id}", hotkey):
            return
        try:
            self.playback_executor.submit(self._apply_profile_from_background, profile_id, automatic=False)
        except RuntimeError:
            pass

    def time_glitch_hotkey_signature(self) -> tuple:
        return (
            bool(self.effects.time_glitch_enabled),
            str(self.effects.time_glitch_trigger_mode or ""),
            str(self.effects.time_glitch_shortcut_mode or ""),
            str(self.settings.get("shortcutCommandGlitch", "")),
            bool(getattr(self, "voice_bypassed", False)),
        )

    def refresh_time_glitch_hotkey(self) -> None:
        try:
            import keyboard
        except Exception as e:
            print("keyboard library not available or error:", e)
            return

        for kind, handle in self.time_glitch_hotkey_handles:
            try:
                if kind == "hotkey":
                    keyboard.remove_hotkey(handle)
                else:
                    keyboard.unhook(handle)
            except Exception:
                pass
        self.time_glitch_hotkey_handles = []
        self.time_glitch_hotkey_down = False
        self._hold.release("glitch")
        self.engine.release_time_glitch()

        effects = self.effects
        if not effects.time_glitch_enabled or effects.time_glitch_trigger_mode != "shortcut":
            return

        hotkey = (
            str(self.settings.get("shortcutCommandGlitch", ""))
            .strip()
            .lower()
            .replace("commandorcontrol", "ctrl")
            .replace("cmdorctrl", "ctrl")
            .replace("control", "ctrl")
            .replace(" ", "")
        )
        if not hotkey:
            return

        hold_mode = effects.time_glitch_shortcut_mode == "hold"
        self._glitch_hold_mode = hold_mode
        registered_signature = self.time_glitch_hotkey_signature()
        self._glitch_signature = registered_signature

        def trigger() -> None:
            # Ignore callbacks racing with a refresh or a voice change.
            if self.time_glitch_hotkey_signature() != registered_signature:
                return
            if not self.engine.running or self.monitor_only_active or getattr(self, "voice_bypassed", False):
                return
            if not self._hold.press("glitch", hotkey):
                return  # repeticao do teclado enquanto segura
            self.time_glitch_hotkey_down = True
            self.engine.trigger_time_glitch(hold=hold_mode)

        try:
            press_handle = keyboard.add_hotkey(hotkey, trigger, suppress=False)
            self.time_glitch_hotkey_handles.append(("hotkey", press_handle))
        except Exception as e:
            print(f"Error registering command glitch hotkey {hotkey}: {e}")
            for kind, handle in self.time_glitch_hotkey_handles:
                try:
                    if kind == "hotkey":
                        keyboard.remove_hotkey(handle)
                    else:
                        keyboard.unhook(handle)
                except Exception:
                    pass
            self.time_glitch_hotkey_handles = []

    def start(self) -> None:
        self.monitor_only_active = False
        self.engine.start(self.config())
        self.status = f"Processando em {self.engine.sample_rate} Hz"

    def stop(self) -> None:
        self.engine.stop()
        self.monitor_only_active = False
        self.status = "Processamento desligado"

    def apply_controls(self, data: dict) -> None:
        controls = data.get("controls", data)
        previous_time_glitch_hotkey = self.time_glitch_hotkey_signature()
        voice_id = str(data.get("activeVoiceId") or self.active_voice_id)
        if voice_id != self.active_voice_id or data.get("resetVoice", False):
            self.engine.reset_voice_effects()
        if voice_id != self.active_voice_id:
            self.active_voice_id = voice_id
            self.voice_recents = [voice_id] + [v for v in self.voice_recents if v != voice_id][:19]
        self.voice_bypassed = bool(data.get("voiceBypassed", getattr(self, "voice_bypassed", False)))
        self.gain = max(0.0, float(controls.get("gain", self.gain)))
        self.pitch = float(controls.get("pitch", self.pitch))
        self.master_mic_gain = max(0.0, float(controls.get("masterMicGain", self.master_mic_gain)))
        self.master_voice_volume = max(0.0, float(controls.get("masterVoiceVolume", self.master_voice_volume)))
        self.master_pitch = float(controls.get("masterPitch", self.master_pitch))
        self.master_mute = bool(controls.get("masterMute", self.master_mute))
        self.monitor_enabled = bool(controls.get("monitor", self.monitor_enabled))
        self.monitor_volume = max(0.0, min(3.0, float(controls.get("monitorVolume", self.monitor_volume))))
        self.soundboard_monitor_enabled = bool(controls.get("soundboardMonitor", self.soundboard_monitor_enabled))
        self.soundboard_monitor_volume = max(0.0, min(3.0, float(controls.get("soundboardMonitorVolume", self.soundboard_monitor_volume))))
        effects = controls.get("effects")
        if effects:
            self.effects = EffectsSettings.from_mapping(effects, self.effects)
        if self.time_glitch_hotkey_signature() != previous_time_glitch_hotkey:
            self.refresh_time_glitch_hotkey()
        if self.monitor_only_active:
            if self.monitor_enabled or self.soundboard_monitor_enabled:
                self.engine.set_controls(
                    1.0,
                    0.0,
                    EffectsSettings(),
                    monitor_volume=self.monitor_volume,
                    soundboard_monitor_enabled=self.soundboard_monitor_enabled,
                    soundboard_monitor_volume=self.soundboard_monitor_volume,
                    master_mic_gain=self.master_mic_gain,
                    master_voice_volume=self.master_voice_volume,
                    master_pitch=self.master_pitch,
                    master_mute=self.master_mute,
                )
                self.engine.set_monitor(
                    self.monitor_enabled,
                    self.device_by_index(self.selected_monitor),
                    monitor_volume=self.monitor_volume,
                    soundboard_monitor_enabled=self.soundboard_monitor_enabled,
                    soundboard_monitor_volume=self.soundboard_monitor_volume,
                )
            else:
                self.stop()
        else:
            self.engine.set_controls(
                self.gain,
                self.pitch,
                self.effects,
                monitor_volume=self.monitor_volume,
                soundboard_monitor_enabled=self.soundboard_monitor_enabled,
                soundboard_monitor_volume=self.soundboard_monitor_volume,
                master_mic_gain=self.master_mic_gain,
                master_voice_volume=self.master_voice_volume,
                master_pitch=self.master_pitch,
                master_mute=self.master_mute,
            )
            self.engine.set_monitor(
                self.monitor_enabled,
                self.device_by_index(self.selected_monitor),
                monitor_volume=self.monitor_volume,
                soundboard_monitor_enabled=self.soundboard_monitor_enabled,
                soundboard_monitor_volume=self.soundboard_monitor_volume,
            )
            if (self.monitor_enabled or self.soundboard_monitor_enabled) and not self.engine.running:
                self.start_monitor_only()
        self.controls_revision += 1
        self.request_save_profile()

    # ---------------- perfis de audio ----------------

    def _profile_by_id(self, profile_id: str) -> dict | None:
        for profile in self.audio_profiles:
            if profile["id"] == str(profile_id):
                return profile
        return None

    def _current_controls(self) -> dict:
        return {
            "gain": self.gain,
            "pitch": self.pitch,
            "masterMicGain": self.master_mic_gain,
            "masterVoiceVolume": self.master_voice_volume,
            "masterPitch": self.master_pitch,
            "masterMute": self.master_mute,
            "monitor": self.monitor_enabled,
            "monitorVolume": self.monitor_volume,
            "soundboardMonitor": self.soundboard_monitor_enabled,
            "soundboardMonitorVolume": self.soundboard_monitor_volume,
            "effects": asdict(self.effects),
        }

    def _current_device_refs(self) -> dict:
        def ref(name, hostapi):
            return {"name": name, "hostapi": hostapi} if name else None

        return {
            "input": ref(self.selected_input_name, self.selected_input_hostapi),
            "output": ref(self.selected_output_name, self.selected_output_hostapi),
            "monitor": ref(self.selected_monitor_name, self.selected_monitor_hostapi),
        }

    def create_audio_profile(self, data: dict) -> dict:
        if len(self.audio_profiles) >= audio_profiles.MAX_PROFILES:
            raise RuntimeError(f"Limite de {audio_profiles.MAX_PROFILES} perfis atingido.")
        profile = audio_profiles.make_profile(
            data.get("name"),
            data.get("emoji"),
            self.active_voice_id,
            self._current_controls(),
            self._current_device_refs(),
            apply_devices=bool(data.get("applyDevices", False)),
            processes=data.get("processes"),
            hotkey=str(data.get("hotkey") or ""),
        )
        self.audio_profiles.append(profile)
        self.active_audio_profile_id = profile["id"]
        self.save_profile()
        self.register_hotkeys()
        return profile

    def update_audio_profile(self, profile_id: str, patch: dict) -> None:
        profile = self._profile_by_id(profile_id)
        if profile is None:
            raise RuntimeError("Perfil nao encontrado.")
        merged = dict(profile)
        for key in ("name", "emoji", "processes", "hotkey", "applyDevices"):
            if key in patch:
                merged[key] = patch[key]
        if patch.get("capture"):
            # "Atualizar com o estado atual": regrava voz, efeitos, volumes e dispositivos.
            merged["voiceId"] = self.active_voice_id
            merged["controls"] = self._current_controls()
            merged["devices"] = self._current_device_refs()
        cleaned = audio_profiles.sanitize_profile(merged)
        if cleaned is None:
            raise RuntimeError("Dê um nome para o perfil.")
        cleaned["id"] = profile["id"]
        cleaned["createdAt"] = profile.get("createdAt", cleaned["createdAt"])
        self.audio_profiles[self.audio_profiles.index(profile)] = cleaned
        self.save_profile()
        self.register_hotkeys()

    def delete_audio_profile(self, profile_id: str) -> None:
        profile = self._profile_by_id(profile_id)
        if profile is None:
            return
        self.audio_profiles.remove(profile)
        if self.active_audio_profile_id == profile["id"]:
            self.active_audio_profile_id = ""
        self.save_profile()
        self.register_hotkeys()

    def apply_audio_profile(self, profile_id: str, *, automatic: bool = False) -> None:
        profile = self._profile_by_id(profile_id)
        if profile is None:
            raise RuntimeError("Perfil nao encontrado.")
        self.apply_controls(
            {
                "controls": dict(profile["controls"]),
                "activeVoiceId": profile["voiceId"],
                "voiceBypassed": False,
                "resetVoice": True,
            }
        )
        if profile.get("applyDevices"):
            problem = self._apply_device_refs(profile.get("devices") or {})
            if problem:
                self.profile_notice = f"Perfil aplicado, mas nao foi possivel trocar os dispositivos: {problem}"
        self.active_audio_profile_id = profile["id"]
        origin = "automaticamente" if automatic else "aplicado"
        if not self.profile_notice or "dispositivos" not in self.profile_notice:
            self.profile_notice = f"Perfil \"{profile['name']}\" {origin}."
        self.save_profile()

    def _apply_device_refs(self, refs: dict) -> str:
        """Troca microfone/fone pelos nomes guardados. Devolve o erro (ou "" se deu certo)."""
        selection = {}
        for key, direction in (("input", "input"), ("output", "output"), ("monitor", "output")):
            ref = (refs or {}).get(key)
            if not ref:
                continue
            index = self.find_device_index(ref["name"], ref.get("hostapi"), direction)
            if index is not None:
                selection[key] = index
        if not selection:
            return ""
        try:
            self.change_device_selection(selection)
        except Exception as exc:
            return str(exc)
        return ""

    def _capture_restore_point(self, game_profile_id: str) -> dict:
        """A voz de antes de entrar no jogo (para voltar quando sair)."""
        game = self._profile_by_id(game_profile_id) or {}
        return {
            "profileId": self.active_audio_profile_id or "",
            "voiceId": self.active_voice_id,
            "voiceBypassed": bool(getattr(self, "voice_bypassed", False)),
            "controls": self._current_controls(),
            "devices": self._current_device_refs() if game.get("applyDevices") else None,
        }

    def restore_voice_before_game(self, saved: dict) -> None:
        self.apply_controls(
            {
                "controls": dict(saved.get("controls") or {}),
                "activeVoiceId": saved.get("voiceId"),
                "voiceBypassed": bool(saved.get("voiceBypassed", False)),
                "resetVoice": True,
            }
        )
        if saved.get("devices"):
            self._apply_device_refs(saved["devices"])
        self.active_audio_profile_id = saved.get("profileId") or ""
        self.profile_notice = "Saiu do jogo: a voz de antes voltou."
        self.save_profile()

    def import_audio_profiles(self, raw_profiles) -> int:
        added = 0
        for item in raw_profiles if isinstance(raw_profiles, list) else []:
            if len(self.audio_profiles) >= audio_profiles.MAX_PROFILES:
                break
            profile = audio_profiles.sanitize_profile(item, keep_id=False)
            if profile is not None:
                self.audio_profiles.append(profile)
                added += 1
        if added:
            self.save_profile()
            self.register_hotkeys()
        return added

    def _apply_profile_from_background(self, profile_id: str, *, automatic: bool) -> None:
        """Usado pelo vigia de programas e pelos atalhos, que rodam fora das rotas HTTP."""
        with self.lock:
            with com_initialized():
                self.apply_audio_profile(profile_id, automatic=automatic)

    def profile_watch_loop(self) -> None:
        """Troca o perfil sozinho quando um programa configurado fica em primeiro plano.

        So consulta o Windows se algum perfil tiver programas; sem isso o custo e zero."""
        switcher = self._game_switcher
        while True:
            time.sleep(2.0)
            try:
                if not self.settings.get("profileAutoSwitch", True) or not any(profile.get("processes") for profile in self.audio_profiles):
                    switcher.reset()
                    continue
                exe = audio_profiles.foreground_process_name()
                action, value = switcher.step(
                    exe,
                    time.monotonic(),
                    self.audio_profiles,
                    self.active_audio_profile_id,
                    restore_enabled=bool(self.settings.get("profileRestoreOnExit", True)),
                )
                if action == "apply":
                    with self.lock:
                        if switcher.saved is None:
                            switcher.saved = self._capture_restore_point(value)
                    self._apply_profile_from_background(value, automatic=True)
                elif action == "restore":
                    with self.lock:
                        with com_initialized():
                            self.restore_voice_before_game(value)
            except Exception as exc:
                print("Vigia de perfis:", exc, flush=True)

    def set_voice_wanted(self, wanted: bool) -> None:
        self.voice_wanted = bool(wanted)
        self.voice_problem = ""
        self._voice_recover_failures = 0

    def recover_voice_if_needed(self) -> None:
        """Religa a voz quando ela caiu sozinha (microfone desconectado, troca de dispositivo, driver)."""
        if not self.voice_wanted or self.engine.running or self.monitor_only_active:
            if self.engine.running:
                self.voice_problem = ""
                self._voice_recover_failures = 0
            return
        if self._voice_recover_failures >= 5:
            return
        try:
            previous_mic = self.selected_input_name
            self.refresh_devices()
            self.start()
            self.voice_problem = ""
            self._voice_recover_failures = 0
            self.status = "Voz reconectada automaticamente"
            if previous_mic and self.selected_input_name and previous_mic != self.selected_input_name:
                self.voice_notice = (
                    f"O microfone \"{previous_mic}\" não está disponível. "
                    f"Troquei automaticamente para \"{self.selected_input_name}\"."
                )
        except Exception as exc:
            self._voice_recover_failures += 1
            self.voice_problem = (
                f"A voz caiu e nao foi possivel reconectar ({exc}). "
                "Confira o microfone em Configuracoes e ligue a voz de novo."
            )

    def voice_watchdog_loop(self) -> None:
        while True:
            time.sleep(2.0)
            # Conferencia rapida sem trava nem COM: quase sempre nao ha nada a religar.
            running = self.engine.running
            if running and not self.voice_problem and not self._voice_recover_failures:
                continue
            if not running and (not self.voice_wanted or self.monitor_only_active or self._voice_recover_failures >= 5):
                continue
            try:
                with self.lock:
                    with com_initialized():
                        self.recover_voice_if_needed()
            except Exception as exc:
                print("Vigia da voz:", exc, flush=True)

    def shutdown_resources(self) -> None:
        with self.lock:
            if self._shutdown_started:
                return
            self._shutdown_started = True

        # Restore the Windows capture endpoint before audio streams and workers are
        # stopped, because Windows can end child processes very quickly on shutdown.
        self.restore_microphone_safety()
        self.cancel_youtube_import()
        if self.pc_recorder.running:
            self.pc_recorder.stop(discard=True)
        self.combo_recording = False
        self.clipping_manager.stop_capture()
        if getattr(self, "pc_audio", None) is not None:
            self.pc_audio.close()
        self.stop()

        try:
            import keyboard

            for handle in self.hotkey_handles:
                try:
                    keyboard.remove_hotkey(handle)
                except Exception:
                    pass
            for kind, handle in self.time_glitch_hotkey_handles:
                try:
                    if kind == "hotkey":
                        keyboard.remove_hotkey(handle)
                    else:
                        keyboard.unhook(handle)
                except Exception:
                    pass
            if self._hold_hook is not None:
                try:
                    keyboard.unhook(self._hold_hook)
                except Exception:
                    pass
                self._hold_hook = None
        except Exception:
            pass
        self.hotkey_handles = []
        self.time_glitch_hotkey_handles = []
        self.playback_executor.shutdown(wait=False, cancel_futures=True)

    def start_monitor_only(self) -> None:
        input_device = self.device_by_index(self.selected_input)
        monitor_device = self.device_by_index(self.selected_monitor)
        if input_device is None or monitor_device is None:
            self.stop()
            return
        self.monitor_only_active = False
        self.engine.start(
            EngineConfig(
                input_device=input_device,
                processed_output_device=monitor_device,
                monitor_output_device=None,
                gain=self.gain,
                pitch_semitones=self.pitch,
                effects=self.effects,
                monitor_enabled=self.monitor_enabled,
                monitor_volume=self.monitor_volume,
                soundboard_monitor_enabled=self.soundboard_monitor_enabled,
                soundboard_monitor_volume=self.soundboard_monitor_volume,
                primary_outputs_monitor_mix=True,
                preferred_sample_rate=self.preferred_sample_rate(),
                preferred_block_size=self.preferred_block_size(),
                input_channels=self.preferred_input_channels(),
            )
        )
        self.monitor_only_active = True
        self.status = "Monitoramento local ativo"

    def activate_virtual(self) -> None:
        self.monitor_only_active = False
        if self.saved_capture_defaults:
            # Keep the original device captured before a previous interrupted shutdown.
            restore_default_capture_ids(self.saved_capture_defaults, attempts=8)
        if not self.saved_capture_defaults:
            # Guarda o microfone de antes com id E nome (o id muda; o nome nao). O CABLE nunca e guardado como original.
            try:
                described = describe_defaults(get_default_capture_ids(), list_capture_endpoints())
            except Exception:
                described = {"ids": {}, "names": {}}
            self.saved_capture_defaults, self.saved_capture_names = read_saved_defaults(described)
            try:
                import json
                temporary_path = self.saved_capture_defaults_path.with_suffix(".tmp")
                temporary_path.write_text(json.dumps(described), encoding="utf-8")
                temporary_path.replace(self.saved_capture_defaults_path)
            except Exception as e:
                print("Erro ao persistir microfone padrao temporario:", e)
        endpoint = find_virtual_microphone_endpoint()
        try:
            if endpoint is not None:
                set_default_capture_id(endpoint.id)
                self.virtual_mode_active = True
            self.start()
        except Exception:
            restored = restore_default_capture_ids(self.saved_capture_defaults, attempts=8)
            if restored:
                self.saved_capture_defaults = {}
                if self.saved_capture_defaults_path.exists():
                    try:
                        self.saved_capture_defaults_path.unlink(missing_ok=True)
                    except Exception:
                        pass
            self.virtual_mode_active = False
            raise

    def deactivate_virtual(self) -> None:
        self.voice_wanted = False
        self.stop()
        self.restore_microphone_safety()
        self.virtual_mode_active = False

    def restore_mic_by_names(self, names: list) -> bool:
        """Volta o microfone padrao do Windows procurando pelo nome (o id do aparelho pode ter mudado)."""
        try:
            endpoints = list_capture_endpoints()
        except Exception:
            return False
        target = pick_restore_target(endpoints, "", "", [name for name in names if name])
        if target is None:
            return False
        try:
            set_default_capture_id(target.id)
            current = get_default_capture_ids()
            return bool(current) and all(device_id == target.id for device_id in current.values())
        except Exception:
            return False

    def restore_capture_by_name(self, preferred_name: str) -> bool:
        preferred = str(preferred_name or "").strip().casefold()
        if not preferred:
            return False
        try:
            endpoints = list_capture_endpoints()
        except Exception:
            return False
        candidates = [
            endpoint for endpoint in endpoints
            if "cable output" not in endpoint.name.casefold() and "vb-audio" not in endpoint.name.casefold()
        ]
        match = next((endpoint for endpoint in candidates if endpoint.name.casefold() == preferred), None)
        if match is None:
            match = next(
                (endpoint for endpoint in candidates if preferred in endpoint.name.casefold() or endpoint.name.casefold() in preferred),
                None,
            )
        if match is None:
            return False
        try:
            set_default_capture_id(match.id)
            current_defaults = get_default_capture_ids()
            return bool(current_defaults) and all(device_id == match.id for device_id in current_defaults.values())
        except Exception:
            return False

    def restore_microphone_safety(self) -> bool:
        restore_mic = bool(self.settings.get("restoreOnDisable", True))
        default_mic = str(self.settings.get("defaultMicOnClose", "restore"))
        restored = not restore_mic or default_mic == "keep"
        if restore_mic:
            if default_mic == "restore" or default_mic == "choose":
                restored = restore_default_capture_ids(self.saved_capture_defaults, attempts=8)
            elif default_mic == "keep":
                restored = True
            else:
                # Microfone escolhido nas Configuracoes. Se o id dele mudou, acha pelo nome e corrige o id salvo.
                try:
                    endpoints = list_capture_endpoints()
                except Exception:
                    endpoints = []
                target = pick_restore_target(
                    endpoints,
                    default_mic,
                    str(self.settings.get("defaultMicOnCloseName") or ""),
                    [*self.saved_capture_names.values(), self.selected_input_name],
                )
                if target is not None:
                    try:
                        set_default_capture_id(target.id)
                        restored = True
                        if target.id != default_mic:
                            self.settings["defaultMicOnClose"] = target.id
                            self.settings["defaultMicOnCloseName"] = target.name
                            self.save_app_settings()
                    except Exception as e:
                        print("Erro ao restaurar o microfone selecionado no encerramento:", e)
                if not restored:
                    restored = restore_default_capture_ids(self.saved_capture_defaults, attempts=8)
            if not restored:
                restored = self.restore_mic_by_names([*self.saved_capture_names.values(), self.selected_input_name])
        if restored:
            self.saved_capture_defaults = {}
            self.saved_capture_names = {}
            if self.saved_capture_defaults_path.exists():
                try:
                    self.saved_capture_defaults_path.unlink(missing_ok=True)
                except Exception:
                    pass
        else:
            print("Falha ao confirmar restauracao; arquivo de seguranca preservado.", flush=True)
        return restored

    def reset_defaults(self) -> None:
        if self.pc_recorder.running:
            self.pc_recorder.stop(discard=True)
        self.combo_recording = False
        self.deactivate_virtual()
        self.gain = 1.0
        self.pitch = 0.0
        self.effects = EffectsSettings()
        self.monitor_enabled = False
        self.monitor_volume = 1.0
        self.soundboard_monitor_enabled = True
        self.soundboard_monitor_volume = 0.65
        self.engine.set_controls(
            self.gain,
            self.pitch,
            self.effects,
            monitor_volume=self.monitor_volume,
            soundboard_monitor_enabled=self.soundboard_monitor_enabled,
            soundboard_monitor_volume=self.soundboard_monitor_volume,
        )
        if self.monitor_enabled or self.soundboard_monitor_enabled:
            self.engine.set_monitor(
                self.monitor_enabled,
                self.device_by_index(self.selected_monitor),
                monitor_volume=self.monitor_volume,
                soundboard_monitor_enabled=self.soundboard_monitor_enabled,
                soundboard_monitor_volume=self.soundboard_monitor_volume,
            )
        else:
            self.engine.set_monitor(False, None, soundboard_monitor_enabled=False)
        self.engine.stop_sounds()
        self.refresh_devices()
        self.refresh_record_devices()
        self.save_profile()
        self.status = "Padrao restaurado"

    def reset_section(self, section: str) -> None:
        section = str(section or "").lower()
        if section == "voice":
            self.gain = 1.0
            self.pitch = 0.0
            self.engine.set_controls(
                self.gain,
                self.pitch,
                self.effects,
                monitor_volume=self.monitor_volume,
                soundboard_monitor_enabled=self.soundboard_monitor_enabled,
                soundboard_monitor_volume=self.soundboard_monitor_volume,
            )
            if self.monitor_only_active:
                self.engine.set_controls(
                    1.0,
                    0.0,
                    EffectsSettings(),
                    monitor_volume=self.monitor_volume,
                    soundboard_monitor_enabled=self.soundboard_monitor_enabled,
                    soundboard_monitor_volume=self.soundboard_monitor_volume,
                )
            elif self.engine.running and (self.monitor_enabled or self.soundboard_monitor_enabled):
                self.engine.set_monitor(
                    self.monitor_enabled,
                    self.device_by_index(self.selected_monitor),
                    monitor_volume=self.monitor_volume,
                    soundboard_monitor_enabled=self.soundboard_monitor_enabled,
                    soundboard_monitor_volume=self.soundboard_monitor_volume,
                )
            self.status = "Voz restaurada"
        elif section == "effects":
            self.effects = EffectsSettings()
            self.engine.set_controls(
                self.gain,
                self.pitch,
                self.effects,
                monitor_volume=self.monitor_volume,
                soundboard_monitor_enabled=self.soundboard_monitor_enabled,
                soundboard_monitor_volume=self.soundboard_monitor_volume,
            )
            self.status = "Efeitos restaurados"
        elif section == "soundboard":
            self.engine.stop_sounds()
            self.library.defaults = SoundDefaults()
            self.library.save_settings()
            self.status = "Soundboard restaurado"
        elif section == "recorder":
            if self.pc_recorder.running:
                self.pc_recorder.stop(discard=True)
            self.combo_recording = False
            if self.engine.recording:
                out = self.library.base_dir / "recordings" / "_discarded.wav"
                out.parent.mkdir(parents=True, exist_ok=True)
                self.engine.stop_recording(str(out))
                try:
                    out.unlink(missing_ok=True)
                except OSError:
                    pass
            self.record_selected_indexes = set()
            self.status = "Gravador restaurado"
        elif section == "interface":
            self.settings = dict(DEFAULT_APP_SETTINGS)
            self.save_app_settings()
            self.status = "Interface restaurada"
        else:
            raise RuntimeError("Secao de reset desconhecida.")
        self.save_profile()

    def resolve_pc_record_devices(self, indexes: set[int]) -> list:
        if not self.record_devices:
            self.refresh_record_devices()
        devices = [device for device in self.record_devices if device.index in indexes]
        if indexes and not devices:
            self.record_devices = query_record_devices(include_inputs=True, include_loopback=True)
            devices = [device for device in self.record_devices if device.index in indexes]
        selected_loopbacks = [device for device in devices if device.is_loopback]
        if selected_loopbacks:
            return selected_loopbacks
        if devices:
            return devices
        jbl_loopbacks = [
            device
            for device in self.record_devices
            if device.is_loopback and "jbl" in device.name.lower() and "quantum" in device.name.lower()
        ]
        devices = jbl_loopbacks or [device for device in self.record_devices if device.is_loopback]
        self.record_selected_indexes = {device.index for device in devices[:2]}
        self.save_profile()
        return devices[:2]

    def start_pc_recorder(self, devices: list) -> str:
        """Comeca a gravar o PC. Se o ajudante de som falhar, volta para a gravacao por dispositivo."""
        if isinstance(self.pc_recorder, AppAudioRecorder):
            try:
                self.pc_recorder.start(devices)
                return "o som dos apps (com o Discord, sem o VozLab)"
            except Exception as exc:
                print("Gravacao por apps indisponivel, usando dispositivos:", exc)
                self.pc_recorder = self.device_recorder
        if not devices:
            raise RuntimeError("Nenhuma fonte de PC/loopback encontrada para gravar.")
        self.pc_recorder.start(devices)
        return ", ".join(device.name for device in devices)

    def start_combo_recording(self, indexes: set[int]) -> None:
        if self.combo_recording:
            return
        if self.engine.recording or self.pc_recorder.running:
            raise RuntimeError("Pare a gravacao atual antes de iniciar voz + PC.")
        devices = [] if isinstance(self.pc_recorder, AppAudioRecorder) else self.resolve_pc_record_devices(indexes)
        if not self.engine.running:
            self.start()
        source_label = self.start_pc_recorder(devices)
        try:
            self.engine.start_recording()
        except Exception:
            self.pc_recorder.stop(discard=True)
            raise
        self.combo_recording = True
        self.status = f"Gravando voz + {source_label}"

    def stop_combo_recording(self) -> dict:
        if not self.combo_recording:
            raise RuntimeError("Gravacao voz + PC nao esta ativa.")
        stamp = time.strftime("%Y%m%d_%H%M%S")
        voice_out = self.library.base_dir / "recordings" / f"voz_combo_{stamp}.wav"
        voice_out.parent.mkdir(parents=True, exist_ok=True)
        frames = self.engine.stop_recording(str(voice_out))
        pc_paths = self.pc_recorder.stop()
        self.combo_recording = False
        mix_path = self.library.base_dir / "recordings" / f"voz_pc_mix_{stamp}.wav"
        self.write_recording_mix(voice_out, pc_paths, mix_path)
        item = self.add_recording_to_soundboard(mix_path, name=f"Voz + PC {time.strftime('%H%M%S')}")
        self.status = f"Gravacao voz + PC salva no soundboard: {item.name}"
        return {
            "path": str(mix_path),
            "voicePath": str(voice_out),
            "pcPaths": [str(path) for path in pc_paths],
            "frames": frames,
            "soundId": item.id,
        }

    def write_recording_mix(self, voice_path: Path, pc_paths: list[Path], output_path: Path) -> None:
        try:
            import soundfile as sf
        except Exception as exc:  # pragma: no cover - depends on user environment
            raise RuntimeError("A biblioteca soundfile nao esta instalada.") from exc

        sample_rate = int(self.engine.sample_rate or 48000)
        tracks: list[np.ndarray] = []
        if voice_path.exists():
            voice = load_audio_mono(str(voice_path), sample_rate)
            if voice.size:
                tracks.append(voice)
        pc_candidates = [path for path in pc_paths if path.name.startswith("mix_pc_")] or pc_paths[:1]
        for path in pc_candidates:
            if Path(path).exists():
                pc_audio = load_audio_mono(str(path), sample_rate)
                if pc_audio.size:
                    tracks.append(pc_audio)
        if not tracks:
            tracks.append(np.zeros(1, dtype=np.float32))
        max_len = max(track.size for track in tracks)
        mix = np.zeros(max_len, dtype=np.float32)
        for track in tracks:
            mix[: track.size] += track
        # Voz + PC somados sem cortar o volume pela metade; so abaixa se for estourar.
        peak = float(np.max(np.abs(mix))) if mix.size else 0.0
        if peak > 0.99:
            mix *= 0.99 / peak
        output_path.parent.mkdir(parents=True, exist_ok=True)
        sf.write(output_path, np.nan_to_num(mix, nan=0.0, posinf=1.0, neginf=-1.0).astype(np.float32), sample_rate)

    def level_sound(self, level_mode: str = "auto") -> bool:
        return should_level(
            level_mode,
            enabled=bool(self.settings.get("soundLevelingEnabled", True)),
            even_default=bool(self.settings.get("evenSoundVolume", False)),
        )

    def sound_level_gain(self, item: SoundItem, source: np.ndarray) -> float:
        """Ganho do "volume igual nos sons", calculado uma vez por arquivo (fica guardado)."""
        try:
            stamp = Path(item.path).stat().st_mtime
        except OSError:
            stamp = 0.0
        cache = getattr(self, "level_gain_cache", None)
        if cache is None:
            cache = self.level_gain_cache = {}
        cached = cache.get(item.id)
        if cached and cached[0] == stamp:
            return cached[1]
        gain = loudness_gain(source, int(self.engine.sample_rate or 48000))
        if len(cache) > 2000:
            cache.clear()
        cache[item.id] = (stamp, gain)
        return gain

    def load_sound_source(self, item: SoundItem) -> np.ndarray:
        path = Path(item.path)
        if not path.exists():
            return np.zeros(1, dtype=np.float32)
        stamp = path.stat().st_mtime
        sr = self.engine.sample_rate or 48000
        with self.lock:
            cached = self.sound_cache.pop(item.id, None)
            if cached and cached[0] == stamp and cached[1] == sr:
                self.sound_cache[item.id] = cached
                return cached[2]
            if cached:
                self.sound_cache_bytes = max(0, self.sound_cache_bytes - int(cached[2].nbytes))
        audio = load_audio_mono(item.path, sr)
        if audio.nbytes <= self.sound_cache_limit_bytes:
            with self.lock:
                while self.sound_cache and self.sound_cache_bytes + audio.nbytes > self.sound_cache_limit_bytes:
                    _old_id, old_cached = next(iter(self.sound_cache.items()))
                    self.sound_cache.pop(_old_id, None)
                    self.sound_cache_bytes = max(0, self.sound_cache_bytes - int(old_cached[2].nbytes))
                self.sound_cache[item.id] = (stamp, sr, audio)
                self.sound_cache_bytes += int(audio.nbytes)
        return audio

    def play_online_sound(self, sound_id: str, url: str, name: str) -> None:
        suffix = ".mp3"
        if ".wav" in url.lower():
            suffix = ".wav"
        elif ".ogg" in url.lower():
            suffix = ".ogg"
        elif ".m4a" in url.lower():
            suffix = ".m4a"
            
        cached_path = self.online_cache_dir / f"{sound_id}{suffix}"
        
        if not cached_path.exists():
            import urllib.request
            headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}
            req = urllib.request.Request(url, headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=8) as response, open(cached_path, "wb") as out_file:
                    out_file.write(response.read())
            except Exception as e:
                raise RuntimeError(f"Erro ao baixar audio da nuvem: {e}")
                
        sr = self.engine.sample_rate or 48000
        try:
            audio = load_audio_mono(str(cached_path), sr)
        except Exception as e:
            raise RuntimeError(f"Erro ao carregar audio: {e}")
            
        route = str(self.settings.get("onlinePlaybackRoute", "both")).strip().lower()
        
        rendered = render_sound_for_playback(
            audio,
            volume=1.0,
            pitch_semitones=0.0,
            repeats=1,
            sample_rate=sr,
            # Explorar Sons tambem nivela quando o botao "Nivelado" esta ligado.
            level_gain=loudness_gain(audio, int(sr)) if self.level_sound("auto") else 1.0,
        )
        
        with self.lock:
            for p in list(self.engine._playbacks):
                if p.sound_id.startswith("online_"):
                    self.engine.stop_sound(playback_id=p.playback_id)
                    
        self.engine.play_sound(
            rendered,
            block_voice=False,
            mute_others=False,
            sound_id=sound_id,
            name=f"Online: {name}",
            replace=False,
            loop=False,
            output_route=route,
            initial_volume=max(0.0, min(1.0, float(self.settings.get("onlinePreviewVolume", "0.25"))))
        )
        
        with self.lock:
            self.status = f"Tocando online: {name}"

    def play_sound(self, item_id: str, start_seconds: float = 0.0) -> None:
        item = self.library.by_id(item_id)
        if item is None:
            raise RuntimeError("Som nao encontrado.")
        if item.id in (self.settings.get("blockedSounds") or []):
            with self.lock:
                self.status = f"Som bloqueado: {item.name}"
            return
        if not self.engine.running:
            with self.lock:
                if not self.engine.running:
                    self.start()

        mode = str(item.playback_mode or "restart").strip().lower()
        if mode == "pause":
            matching = [player for player in self.engine.player_states() if player.get("soundId") == item.id]
            if matching and any(player.get("state") == "playing" for player in matching):
                self.engine.pause_sound(sound_id=item.id)
                with self.lock:
                    self.status = f"Pausado: {item.name}"
                return
            if matching and any(player.get("state") == "paused" for player in matching):
                self.engine.resume_sound(sound_id=item.id)
                with self.lock:
                    self.status = f"Continuando: {item.name}"
                return
        elif mode == "stop":
            if self.engine.stop_sound(sound_id=item.id):
                with self.lock:
                    self.status = f"Parado: {item.name}"
                return
        elif mode == "hold_loop":
            if self.engine.stop_sound(sound_id=item.id):
                with self.lock:
                    self.status = f"Loop parado: {item.name}"
                return
        elif mode == "restart":
            self.engine.stop_sound(sound_id=item.id)

        max_vol = float(self.settings.get("maxSoundVolume", "1.0"))
        effective_volume = min(float(item.volume), max_vol)
        duration = self.cached_audio_duration(item.path)
        can_stream = (
            duration > 6 * 60
            and abs(float(item.pitch_semitones)) < 0.0001
            and int(item.repeats) == 1
            and not item.normalize
            and float(item.fade_in_ms) <= 0.0
            and float(item.fade_out_ms) <= 0.0
        )
        if can_stream:
            rendered = StreamingAudioSource(item.path, self.engine.sample_rate)
            playback_volume = effective_volume
            playback_speed = item.speed
        else:
            source = self.load_sound_source(item)
            even = self.level_sound(item.level_mode)
            rendered = render_sound_for_playback(
                source,
                effective_volume,
                item.pitch_semitones,
                item.repeats,
                pitch_mode=item.pitch_mode,
                speed=item.speed,
                normalize=item.normalize and not even,
                fade_in_ms=item.fade_in_ms,
                fade_out_ms=item.fade_out_ms,
                sample_rate=self.engine.sample_rate,
                level_gain=self.sound_level_gain(item, source) if even else 1.0,
            )
            playback_volume = effective_volume
            playback_speed = item.speed
        replace = bool(item.stop_other_sounds or not self.settings.get("allowMultipleSounds", False))
        if mode == "overlap":
            replace = False
        loop = bool(item.loop or mode == "hold_loop")
        self.engine.play_sound(
            rendered,
            block_voice=item.block_voice,
            mute_others=item.mute_other_sounds,
            sound_id=item.id,
            name=item.name,
            replace=replace,
            start_seconds=start_seconds,
            loop=loop,
            output_route=item.output_route,
            initial_volume=playback_volume,
            initial_speed=playback_speed,
        )
        with self.lock:
            self.library.record_play(item.id)
            self.play_seq = getattr(self, "play_seq", 0) + 1
            events = getattr(self, "play_events", None)
            if events is None:
                events = self.play_events = deque(maxlen=40)
            events.append({"seq": self.play_seq, "id": item.id, "plays": item.play_count, "at": item.last_played_at})
            self.status = f"Tocando: {item.name}"

    def preview_sound_edit(self, data: dict) -> None:
        item = self.library.by_id(str(data["id"]))
        if item is None:
            raise RuntimeError("Som nao encontrado.")
        if not self.engine.running:
            with self.lock:
                if not self.engine.running:
                    self.start()
        rendered, sample_rate = render_audio_file_edit(
            item.path,
            data.get("start", 0.0),
            data.get("end"),
            volume=max(0.0, float(data.get("volume", item.volume))),
            pitch_semitones=float(data.get("pitch_semitones", item.pitch_semitones)),
            pitch_mode=str(data.get("pitch_mode", item.pitch_mode)),
            speed=float(data.get("speed", item.speed)),
            normalize=bool(data.get("normalize", item.normalize)),
            fade_in_ms=float(data.get("fade_in_ms", item.fade_in_ms)),
            fade_out_ms=float(data.get("fade_out_ms", item.fade_out_ms)),
            repeats=max(1, min(20, int(round(float(data.get("repeats", item.repeats)))))),
            effects=data.get("effects"),
        )
        if sample_rate != self.engine.sample_rate:
            from .soundboard import resample_linear

            rendered = resample_linear(rendered, sample_rate, self.engine.sample_rate)
        name = str(data.get("name") or item.name or "Som").strip() or "Som"
        self.engine.play_sound(
            rendered,
            block_voice=bool(data.get("block_voice", item.block_voice)),
            loop=bool(data.get("loop", item.loop)),
            sound_id=item.id,
            name=f"Previa: {name}",
            output_route=str(data.get("output_route", item.output_route)),
        )
        with self.lock:
            self.status = f"Previa: {name}"

    def save_sound_edit(self, data: dict, replace: bool):
        item = self.library.by_id(str(data["id"]))
        if item is None:
            raise RuntimeError("Som nao encontrado.")
        
        name_val = data.get("name")
        if name_val is not None:
            name_val = str(name_val).strip()
        if not name_val:
            name_val = item.name

        category_val = data.get("category")
        if category_val is not None:
            category_val = str(category_val).strip()
        if not category_val:
            category_val = item.category

        saved = self.library.save_edited(
            item.id,
            replace=replace,
            name=name_val,
            category=category_val,
            color=_sanitize_color(data.get("color", item.color)),
            volume=max(0.0, float(data.get("volume", item.volume))),
            pitch_semitones=float(data.get("pitch_semitones", item.pitch_semitones)),
            pitch_mode=str(data.get("pitch_mode", item.pitch_mode)),
            speed=float(data.get("speed", item.speed)),
            normalize=bool(data.get("normalize", item.normalize)),
            fade_in_ms=float(data.get("fade_in_ms", item.fade_in_ms)),
            fade_out_ms=float(data.get("fade_out_ms", item.fade_out_ms)),
            repeats=max(1, min(20, int(round(float(data.get("repeats", item.repeats)))))),
            shortcut=str(data.get("shortcut", item.shortcut) or ""),
            block_voice=bool(data.get("block_voice", item.block_voice)),
            loop=bool(data.get("loop", item.loop)),
            playback_mode=str(data.get("playback_mode", item.playback_mode)),
            stop_other_sounds=bool(data.get("stop_other_sounds", item.stop_other_sounds)),
            mute_other_sounds=bool(data.get("mute_other_sounds", item.mute_other_sounds)),
            output_route=str(data.get("output_route", item.output_route)),
            start_seconds=float(data.get("start") or 0.0),
            end_seconds=data.get("end"),
            effects=data.get("effects"),
        )
        with self.lock:
            self.status = f"{'Som atualizado' if replace else 'Copia criada'}: {saved.name}"
        return saved

    def add_recording_to_soundboard(self, path: Path, name: str | None = None):
        tabs = self.resolve_import_tabs(["Todos", "Gravacoes"], "recording")
        return self.library.add_file(
            str(path),
            category="Gravacoes",
            name=name or Path(path).stem,
            color="#49e2d1",
            tabs=tabs,
            source_kind="recording",
        )

    def calculate_total_storage(self) -> int:
        """Devolve o ultimo total conhecido; a varredura de arquivos roda em segundo plano."""
        now = time.monotonic()
        cached_at, cached_total = getattr(self, "_storage_cache", (0.0, 0))
        if now - cached_at >= 10.0 and not self._storage_busy:
            self._storage_busy = True
            threading.Thread(target=self._refresh_total_storage, daemon=True, name="micfudiddo-storage").start()
        return cached_total

    def _refresh_total_storage(self) -> None:
        total = 0
        try:
            for folder in (self.library.sounds_dir, self.library.base_dir / "recordings"):
                if folder.exists():
                    for f in folder.rglob("*"):
                        if f.is_file():
                            total += f.stat().st_size
            self._storage_cache = (time.monotonic(), total)
        except Exception:
            pass
        finally:
            self._storage_busy = False

    def runtime_snapshot(self) -> dict:
        return {
            "status": self.status,
            "running": self.engine.running,
            "monitorOnly": self.monitor_only_active,
            "voiceWanted": self.voice_wanted,
            "voiceProblem": self.voice_problem,
            "voiceNotice": self.voice_notice,
            "activeAudioProfileId": self.active_audio_profile_id,
            "profileNotice": self.profile_notice,
            "sampleRate": self.engine.sample_rate,
            "blockSize": self.engine.block_size,
            "level": self.engine.last_level,
            "lastError": self.engine.last_error,
            "lastCallbackStatus": self.engine.last_callback_status,
            "youtubeStatus": self.youtube_status,
            "clipStats": self.clipping_manager.stats(),
            "virtualMode": self.virtual_mode_active,
            "pcAudio": self.pc_audio_snapshot(),
            "controlsRevision": self.controls_revision,
            "controls": {
                "voiceBypassed": self.voice_bypassed,
                "gain": self.gain,
                "pitch": self.pitch,
                "masterMicGain": self.master_mic_gain,
                "masterVoiceVolume": self.master_voice_volume,
                "masterPitch": self.master_pitch,
                "masterMute": self.master_mute,
                "monitor": self.monitor_enabled,
                "monitorVolume": self.monitor_volume,
                "soundboardMonitor": self.soundboard_monitor_enabled,
                "soundboardMonitorVolume": self.soundboard_monitor_volume,
                "effects": asdict(self.effects),
            },
            "player": self.engine.player_state(),
            "players": self.engine.player_states(),
            "recording": {
                "voice": self.engine.recording,
                "pc": self.pc_recorder.running,
                "combo": self.combo_recording,
            },
            "settings": dict(self.settings),
            "activeVoiceId": self.active_voice_id,
            "voiceRecents": list(self.voice_recents),
            "libraryRevision": self.library_revision(),
            "playEvents": list(getattr(self, "play_events", [])),
            "diagnostics": {
                "pid": os.getpid(),
                "threads": threading.active_count(),
                "soundCacheMb": round(self.sound_cache_bytes / (1024 * 1024), 2),
                "soundCacheLimitMb": round(self.sound_cache_limit_bytes / (1024 * 1024), 2),
                "activePlaybacks": len(self.engine.player_states()),
            },
        }

    def snapshot(self) -> dict:
        data = self._build_snapshot()
        if self._duration_cache_dirty:
            threading.Thread(target=self.save_duration_cache, daemon=True, name="micfudiddo-duration-cache").start()
        return data

    def _build_snapshot(self) -> dict:
        input_device = self.device_by_index(self.selected_input)
        output_device = self.device_by_index(self.selected_output)
        route = ""
        if input_device and output_device:
            route = (
                f"Entrada: {input_device.name} -> Saida: {output_device.name}. "
                f"No Discord use: {likely_recording_pair_name(output_device.name)}."
            )
        return {
            "status": self.status,
            "running": self.engine.running,
            "monitorOnly": self.monitor_only_active,
            "sampleRate": self.engine.sample_rate,
            "blockSize": self.engine.block_size,
            "level": self.engine.last_level,
            "lastError": self.engine.last_error,
            "lastCallbackStatus": self.engine.last_callback_status,
            "route": route,
            "storageUsed": self.calculate_total_storage(),
            "youtubeStatus": self.youtube_status,
            "audioConfig": {
                "preferredSampleRate": self.settings.get("audioSampleRate", "auto"),
                "preferredBlockSize": self.settings.get("audioBufferSize", "1024"),
                "inputChannels": self.settings.get("inputChannels", "mono"),
            },
            "clipStats": self.clipping_manager.stats(),
            "audioProfiles": self.audio_profiles,
            "activeAudioProfileId": self.active_audio_profile_id,
            "virtualMode": self.virtual_mode_active,
            "virtualCableDetected": choose_virtual_output_device(self.devices) is not None,
            "controlsRevision": self.controls_revision,
            "selected": {
                "input": self.selected_input,
                "output": self.selected_output,
                "monitor": self.selected_monitor,
            },
            "controls": {
                "gain": self.gain,
                "pitch": self.pitch,
                "masterMicGain": self.master_mic_gain,
                "masterVoiceVolume": self.master_voice_volume,
                "masterPitch": self.master_pitch,
                "masterMute": self.master_mute,
                "monitor": self.monitor_enabled,
                "monitorVolume": self.monitor_volume,
                "soundboardMonitor": self.soundboard_monitor_enabled,
                "soundboardMonitorVolume": self.soundboard_monitor_volume,
                "effects": asdict(self.effects),
                "voiceBypassed": self.voice_bypassed,
            },
            "devices": {
                "inputs": [asdict(device) for device in input_devices(self.devices)],
                "outputs": [asdict(device) for device in output_devices(self.devices)],
            },
            "player": self.engine.player_state(),
            "players": self.engine.player_states(),
            "totalPlayCount": sum(max(0, int(item.play_count or 0)) for item in self.library.items),
            "playEvents": list(getattr(self, "play_events", [])),
            "sounds": [
                {
                    **asdict(item),
                    "plays": item.play_count,
                    "duration": self.cached_audio_duration(item.path),
                    "coverUrl": self.cover_http_url(item),
                    "hasOriginal": (self.library.sounds_dir / f"{item.id}.original.wav").exists(),
                    "isClip": Path(item.path).name.startswith("clip_") and (
                        (Path(item.path).parent / f"{Path(item.path).stem}.voice.wav").exists() or
                        (Path(item.path).parent / f"{Path(item.path).stem}.pc.wav").exists()
                    ),
                    "clipVoiceEnabled": not (Path(item.path).parent / f"{Path(item.path).stem}.voice.disabled").exists() if Path(item.path).name.startswith("clip_") else True,
                    "clipPcEnabled": not (Path(item.path).parent / f"{Path(item.path).stem}.pc.disabled").exists() if Path(item.path).name.startswith("clip_") else True,
                }
                for item in self.library.items
            ],
            "soundCategories": self.library.categories(),
            "soundDefaults": asdict(self.library.defaults),
            "settings": dict(self.settings),
            "recordDevices": [asdict(device) for device in self.record_devices],
            "recordSelected": sorted(self.record_selected_indexes),
            "recordUsesApps": isinstance(self.pc_recorder, AppAudioRecorder),
            "recordUsesApps": isinstance(self.pc_recorder, AppAudioRecorder),
            "recording": {
                "voice": self.engine.recording,
                "pc": self.pc_recorder.running,
                "combo": self.combo_recording,
            },
            "folders": {
                "sounds": str(self.library.sounds_dir),
                "recordings": str(self.library.base_dir / "recordings"),
                "pcRecordings": str(self.library.base_dir / "pc_recordings"),
            },
            "windowsCaptureEndpoints": list(self.windows_capture_endpoints),
            "customVoices": self.custom_voices,
            "customVoiceCategories": self.custom_categories.get("voices", []),
            "customSoundCategories": self.custom_categories.get("soundboard", []),
            "themeSettings": self.theme_settings,
            "trash": self.trash_bin,
            "voiceFavorites": self.voice_favorites,
            "soundboardFavorites": self.soundboard_favorites,
            "voiceRecents": self.voice_recents,
            "activeVoiceId": self.active_voice_id,
            "libraryRevision": self.library_revision(),
        }

    def library_revision(self) -> int:
        return int(self.library.revision)

    def cover_http_url(self, item: SoundItem) -> str:
        if not item.cover_path:
            return ""
        try:
            stamp = Path(item.cover_path).stat().st_mtime_ns
        except OSError:
            return ""
        return f"http://127.0.0.1:{self.api_port}/api/covers/{item.id}?v={stamp}"

def _optional_int(value, fallback: int | None) -> int | None:
    if value is None or value == "":
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return fallback


def _existing_device_index(devices: list[AudioDevice], value, fallback: int | None) -> int | None:
    index = _optional_int(value, None)
    if index is None:
        return fallback
    for device in devices:
        if device.index == index:
            return index
    return fallback


def _sanitize_color(value) -> str:
    text = str(value or "#25a7f2").strip()
    if len(text) == 7 and text.startswith("#"):
        try:
            int(text[1:], 16)
            return text.lower()
        except ValueError:
            pass
    return "#25a7f2"


STATE = None

PLAYBACK_WAIT_SECONDS = 0.6


def wait_for_playback(future) -> None:
    """Espera o som registrar no motor para a resposta ja trazer o estado novo."""
    try:
        future.result(timeout=PLAYBACK_WAIT_SECONDS)
    except Exception:
        pass


def playback_response() -> dict:
    with STATE.lock:
        return {**STATE.runtime_snapshot(), "queued": True}


def emergency_restore_microphone() -> None:
    state = globals().get("STATE")
    if state is None:
        return
    try:
        state.deactivate_virtual()
    except Exception as exc:
        print("Falha na restauracao emergencial do microfone:", exc, flush=True)


def flush_profile_on_exit() -> None:
    state = globals().get("STATE")
    if state is not None:
        try:
            state.flush_profile()
        except Exception as exc:
            print("Falha ao gravar o perfil ao sair:", exc, flush=True)
        try:
            state.library.flush_stats()
        except Exception as exc:
            print("Falha ao gravar o placar de plays ao sair:", exc, flush=True)


def install_microphone_safety_handlers() -> None:
    atexit.register(flush_profile_on_exit)
    atexit.register(emergency_restore_microphone)

    def signal_handler(signum, _frame):
        emergency_restore_microphone()
        raise SystemExit(128 + int(signum))

    for sig_name in ("SIGINT", "SIGTERM", "SIGBREAK"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                signal.signal(sig, signal_handler)
            except Exception:
                pass

    if sys.platform.startswith("win"):
        try:
            import ctypes

            HandlerRoutine = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_uint)

            def console_handler(_event):
                emergency_restore_microphone()
                return False

            globals()["_MICFUDIDDO_CONSOLE_HANDLER"] = HandlerRoutine(console_handler)
            ctypes.windll.kernel32.SetConsoleCtrlHandler(globals()["_MICFUDIDDO_CONSOLE_HANDLER"], True)
        except Exception as exc:
            print("Nao foi possivel registrar handler de encerramento do Windows:", exc, flush=True)


class Handler(BaseHTTPRequestHandler):
    server_version = "MicFudiddoBackend/0.1"

    def do_OPTIONS(self) -> None:
        self._empty(204)

    def do_GET(self) -> None:
        try:
            path = urlparse(self.path).path
            if path == "/api/health":
                self._json({"ok": True, "ready": STATE is not None, "time": time.time()})
                return
            if STATE is None:
                self._json({"error": "Backend inicializando", "initializing": True}, 503)
                return
            if path == "/api/state":
                with STATE.lock:
                    self._json(STATE.snapshot())
                return
            if path == "/api/runtime":
                with STATE.lock:
                    self._json(STATE.runtime_snapshot())
                return
            if path == "/api/hotkeys":
                with STATE.lock:
                    self._json({"settings": dict(STATE.settings)})
                return
            if path.startswith("/api/covers/"):
                item_id = unquote(path.removeprefix("/api/covers/"))
                item = STATE.library.by_id(item_id)
                cover_path = Path(item.cover_path) if item and item.cover_path else None
                if not cover_path or not cover_path.is_file():
                    self._empty(404)
                    return
                body = cover_path.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", mimetypes.guess_type(cover_path.name)[0] or "application/octet-stream")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "public, max-age=31536000, immutable")
                self._cors()
                self.end_headers()
                self.wfile.write(body)
                return
            if path == "/api/level":
                self._json({"level": STATE.engine.last_level if STATE.engine else 0.0})
                return
            if path == "/api/sounds/trending":
                from urllib.parse import parse_qs
                query_params = parse_qs(urlparse(self.path).query)
                page = int(query_params.get("page", [1])[0])
                results = fetch_myinstants_trending(page)
                self._json({"sounds": results})
                return
            if path == "/api/sounds/search":
                from urllib.parse import parse_qs
                query_params = parse_qs(urlparse(self.path).query)
                q = query_params.get("q", [""])[0].strip()
                page = int(query_params.get("page", [1])[0])
                results = fetch_myinstants_search(q, page)
                self._json({"sounds": results})
                return
            self._json({"error": "not found"}, 404)
        except Exception as exc:
            self._json({"error": str(exc)}, 500)

    def do_HEAD(self) -> None:
        try:
            path = urlparse(self.path).path
            if path in ("/api/state", "/api/runtime", "/api/hotkeys", "/api/health", "/api/sounds/trending", "/api/sounds/search", "/api/level"):
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self._cors()
                self.end_headers()
                return
            self.send_response(404)
            self._cors()
            self.end_headers()
        except Exception:
            self.send_response(500)
            self._cors()
            self.end_headers()

    def do_POST(self) -> None:
        try:
            path = urlparse(self.path).path
            data = self._read_json()
            if STATE is None:
                self._json({"error": "Backend inicializando", "initializing": True}, 503)
                return
            # If the path is a slow audio rendering path, run it without holding the global STATE.lock
            # to prevent blocking other HTTP requests (like /api/state polling) during loading & DSP.
            slow_paths = {
                "/api/sounds/play",
                "/api/sounds/play-online",
                "/api/sounds/random",
                "/api/sounds/preview",
                "/api/sounds/save-edited",
                "/api/sounds/trim",
                "/api/sounds/trending",
                "/api/sounds/search",
                "/api/sounds/import-youtube",
                "/api/sounds/export-mfsound",
                "/api/sounds/import-mfsound",
                "/api/sounds/chat-export",
                "/api/chat/convert-file",
                "/api/chat/convert-video",
                # A sintese de voz pode levar minutos em textos longos; nao pode travar o app inteiro.
                "/api/tts/speak",
                "/api/tts/save",
                "/api/tts/voices"
            }
            if path in slow_paths:
                with com_initialized():
                    result = self._route_post(path, data)
            else:
                with STATE.lock:
                    with com_initialized():
                        result = self._route_post(path, data)
            self._json(result if result is not None else STATE.runtime_snapshot())
        except Exception as exc:
            self._json({"error": str(exc)}, 500)

    def _route_post(self, path: str, data: dict):
        if path == "/api/profiles/create":
            STATE.create_audio_profile(data)
            return STATE.snapshot()
        if path == "/api/profiles/update":
            STATE.update_audio_profile(str(data.get("id") or ""), data.get("patch") or {})
            return STATE.snapshot()
        if path == "/api/profiles/delete":
            STATE.delete_audio_profile(str(data.get("id") or ""))
            return STATE.snapshot()
        if path == "/api/profiles/apply":
            STATE.apply_audio_profile(str(data.get("id") or ""))
            return STATE.snapshot()
        if path == "/api/profiles/import":
            added = STATE.import_audio_profiles(data.get("profiles"))
            if not added:
                raise RuntimeError("Nenhum perfil valido encontrado no arquivo.")
            return STATE.snapshot()
        if path == "/api/profiles/notice-dismiss":
            STATE.profile_notice = ""
            return STATE.runtime_snapshot()
        if path == "/api/profiles/foreground":
            return {"process": audio_profiles.foreground_process_name()}
        if path == "/api/window/rect":
            # Onde esta a janela que a pessoa transmite (para a marca de "apontar" cair no lugar certo).
            return audio_profiles.window_rect(data.get("hwnd"))
        if path == "/api/screen/fullscreen":
            # Jogo em tela cheia exclusiva esconde a camada das marcacoes: o app avisa quem desenhou.
            return audio_profiles.exclusive_fullscreen()
        if path == "/api/profiles/running":
            return {"programs": audio_profiles.visible_window_processes()}
        if path == "/api/voice/notice-dismiss":
            STATE.voice_notice = ""
            return STATE.runtime_snapshot()
        if path == "/api/devices/refresh":
            STATE.refresh_devices()
            STATE.refresh_record_devices()
            return STATE.snapshot()
        if path == "/api/selection":
            selected = data.get("selected", data)
            STATE.change_device_selection(selected)
            return STATE.snapshot()
        if path == "/api/controls":
            STATE.apply_controls(data)
            return None
        if path == "/api/glitch/trigger":
            if (not STATE.effects.time_glitch_enabled or STATE.effects.time_glitch_trigger_mode != "shortcut"
                    or not STATE.engine.running or STATE.monitor_only_active or STATE.voice_bypassed):
                raise ValueError("Ative o Glitch Sob Comando e o modificador de voz primeiro.")
            STATE.engine.trigger_time_glitch(hold=bool(data.get("hold", False)))
            return None
        if path == "/api/glitch/stop":
            STATE.engine.release_time_glitch()
            return None
        if path == "/api/start":
            STATE.start()
            STATE.set_voice_wanted(True)
            return None
        if path == "/api/stop":
            STATE.set_voice_wanted(False)
            if STATE.virtual_mode_active and STATE.settings.get("restoreOnDisable", True):
                STATE.deactivate_virtual()
            else:
                STATE.stop()
            if STATE.monitor_enabled or STATE.soundboard_monitor_enabled:
                STATE.start_monitor_only()
            return None
        if path == "/api/virtual/start":
            STATE.activate_virtual()
            STATE.set_voice_wanted(True)
            return None
        if path == "/api/virtual/stop":
            STATE.set_voice_wanted(False)
            STATE.deactivate_virtual()
            if STATE.monitor_enabled or STATE.soundboard_monitor_enabled:
                STATE.start_monitor_only()
            return None
        if path == "/api/reset":
            STATE.reset_defaults()
            return None
        if path == "/api/reset-section":
            STATE.reset_section(str(data.get("section", "")))
            return None
        if path == "/api/settings":
            STATE.update_settings(data.get("settings", data))
            return None
        if path == "/api/sounds/chat-export":
            # Som do soundboard para o chat das salas: MP3 leve de ate 3 minutos.
            item = STATE.library.by_id(str(data.get("id") or ""))
            if item is None:
                raise RuntimeError("Som nao encontrado.")
            duration = 0.0
            try:
                duration = float(audio_duration_seconds(item.path) or 0.0)
            except Exception:
                pass
            result = chat_export(item.path, STATE.library.base_dir / "chat_cache", duration)
            return {"ok": True, "name": item.name, **result}
        if path == "/api/chat/convert-video":
            # Video do PC para o chat: MP4 leve (ate 3 min) que toca direto no chat.
            source = str(data.get("path") or "")
            if not source or not os.path.isfile(source):
                raise RuntimeError("Nao achei esse video.")
            duration = 0.0
            try:
                duration = float(audio_duration_seconds(source) or 0.0)
            except Exception:
                pass
            result = chat_video(source, STATE.library.base_dir / "chat_cache", duration)
            return {"ok": True, "name": os.path.splitext(os.path.basename(source))[0], **result}
        if path == "/api/chat/convert-file":
            # Arquivo do PC (audio OU video) para o chat das salas: vira MP3 leve de ate 5 minutos.
            source = str(data.get("path") or "")
            # (os.path: mais abaixo nesta funcao ha "from pathlib import Path", que torna Path local aqui)
            if not source or not os.path.isfile(source):
                raise RuntimeError("Nao achei esse arquivo.")
            duration = 0.0
            try:
                duration = float(audio_duration_seconds(source) or 0.0)
            except Exception:
                pass
            result = chat_export(source, STATE.library.base_dir / "chat_cache", duration)
            return {"ok": True, "name": os.path.splitext(os.path.basename(source))[0], **result}
        if path == "/api/sounds/export-mfsound":
            sound_id = str(data["id"])
            export_path = str(data["exportPath"])
            result_path = STATE.library.export_mfsound(sound_id, export_path)
            with STATE.lock:
                STATE.status = f"Som exportado: {Path(result_path).name}"
            return {"ok": True, "path": result_path}
        if path == "/api/sounds/import-mfsound":
            archive_path = str(data["path"])
            item = STATE.library.import_mfsound(archive_path)
            if data.get("tabs"):
                item.tabs = STATE.resolve_import_tabs(data.get("tabs"), "local")
                STATE.library.update(item)
            with STATE.lock:
                STATE.status = f"Som importado: {item.name}"
            return {"ok": True, "soundId": item.id}
            
        if path == "/api/sounds/waveform":
            item_id = str(data["id"])
            item = STATE.library.by_id(item_id)
            if not item:
                raise RuntimeError("Som não encontrado.")
            
            import soundfile as sf
            import numpy as np
            
            audio_path = item.path
            original_backup = STATE.library.sounds_dir / f"{item.id}.original.wav"
            if original_backup.exists():
                audio_path = str(original_backup)
            
            try:
                data_audio, sr = sf.read(audio_path, dtype="float32", always_2d=True)
                if data_audio.size == 0:
                    return {"peaks": []}
                mono = data_audio.mean(axis=1)
                
                num_peaks = 300
                chunk_size = max(1, len(mono) // num_peaks)
                peaks = []
                for i in range(num_peaks):
                    chunk = mono[i * chunk_size : (i+1) * chunk_size]
                    if len(chunk) > 0:
                        peaks.append(float(np.max(np.abs(chunk))))
                    else:
                        peaks.append(0.0)
                
                max_peak = max(peaks) if peaks else 1.0
                if max_peak > 0:
                    peaks = [p / max_peak for p in peaks]
                    
                return {"peaks": peaks, "duration": len(mono) / sr}
            except Exception as e:
                raise RuntimeError(f"Erro ao extrair waveform: {e}")

        if path == "/api/sounds/share-cloud":
            sound_id = str(data["id"])
            import tempfile
            from pathlib import Path
            import urllib.request
            import urllib.error
            import uuid
            
            with tempfile.TemporaryDirectory() as tmp:
                export_path = str(Path(tmp) / f"export_{uuid.uuid4().hex}.mfsound")
                result_path = STATE.library.export_mfsound(sound_id, export_path)
                
                boundary = "----WebKitFormBoundary7MA4YWxkTrZu0gW"
                body = []
                body.append(f"--{boundary}")
                body.append('Content-Disposition: form-data; name="reqtype"')
                body.append('')
                body.append('fileupload')
                body.append(f"--{boundary}")
                body.append('Content-Disposition: form-data; name="fileToUpload"; filename="sound.mfsound"')
                body.append('Content-Type: application/octet-stream')
                body.append('')
                
                body_bytes = b"\r\n".join([s.encode("utf-8") for s in body]) + b"\r\n"
                with open(result_path, "rb") as f:
                    body_bytes += f.read() + b"\r\n"
                body_bytes += f"--{boundary}--\r\n".encode("utf-8")
                
                req = urllib.request.Request("https://catbox.moe/user/api.php", data=body_bytes)
                req.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
                req.add_header("User-Agent", "Mozilla/5.0")
                
                try:
                    with urllib.request.urlopen(req, timeout=30) as response:
                        link = response.read().decode("utf-8").strip()
                        return {"ok": True, "link": link}
                except urllib.error.URLError as e:
                    raise RuntimeError(f"Falha ao enviar para nuvem: {e}")

        if path == "/api/sounds/import-cloud":
            url = str(data["url"]).strip()
            
            def bg_cloud_import():
                import tempfile
                import urllib.request
                from pathlib import Path
                
                STATE.youtube_status = "Iniciando download da nuvem..."
                with tempfile.TemporaryDirectory() as tmp:
                    temp_path = Path(tmp) / "download.mfsound"
                    headers = {"User-Agent": "Mozilla/5.0"}
                    req = urllib.request.Request(url, headers=headers)
                    try:
                        STATE.youtube_status = "Baixando pacote da nuvem..."
                        STATE.youtube_cancel = False
                        with urllib.request.urlopen(req, timeout=60) as response, open(temp_path, "wb") as out_file:
                            while True:
                                if getattr(STATE, "youtube_cancel", False):
                                    STATE.youtube_status = "Importacao cancelada."
                                    return
                                chunk = response.read(65536)
                                if not chunk:
                                    break
                                out_file.write(chunk)
                        
                        item = STATE.library.import_mfsound(str(temp_path))
                        STATE.register_hotkeys()
                        with STATE.lock:
                            STATE.status = f"Som importado da nuvem: {item.name}"
                        STATE.youtube_status = f"Concluido: '{item.name}' importado!"
                    except Exception as e:
                        STATE.youtube_status = f"Erro: Falha ao baixar pacote ({e})"
            
            threading.Thread(target=bg_cloud_import, daemon=True).start()
            return {"ok": True, "message": "Importação em andamento"}
            
        if path == "/api/sounds/add":
            paths = data.get("paths", [])
            tabs = STATE.resolve_import_tabs(data.get("tabs"), "local")
            def bg_add():
                added = 0
                for file_path in paths:
                    try:
                        STATE.library.add_file(file_path, tabs=tabs, source_kind="local")
                        added += 1
                    except Exception as e:
                        print("Error adding file:", e)
                with STATE.lock:
                    STATE.status = f"{added} som(ns) importado(s)" if added else STATE.status
                    STATE.register_hotkeys()
            threading.Thread(target=bg_add, daemon=True).start()
            STATE.status = "Importando sons..."
            return None

        if path == "/api/tts/voices":
            return {"voices": list_tts_voices()}

        if path == "/api/tts/speak":
            text = data.get("text", "").strip()
            voice = data.get("voice", "pt-BR-FranciscaNeural")
            rate = str(data.get("rate", "+0%"))
            pitch = format_tts_offset(data.get("pitch", 0), "Hz", 100)
            if not text:
                raise RuntimeError("Texto vazio.")
            import asyncio
            sr = STATE.engine.sample_rate or 48000
            try:
                audio = asyncio.run(synthesize_tts_text_to_audio(text, voice, rate, sr, STATE.online_cache_dir, pitch))
            except Exception as e:
                raise RuntimeError(f"Erro na sintese de voz: {e}")
            route = str(STATE.settings.get("onlinePlaybackRoute", "both")).strip().lower()
            tts_volume = float(STATE.settings.get("ttsVolume", 100)) / 100.0
            rendered = render_sound_for_playback(
                audio,
                volume=tts_volume,
                pitch_semitones=0.0,
                repeats=1,
                sample_rate=sr
            )
            with STATE.lock:
                for p in list(STATE.engine._playbacks):
                    if p.sound_id == "tts_preview":
                        STATE.engine.stop_sound(playback_id=p.playback_id)
            STATE.engine.play_sound(
                rendered,
                block_voice=False,
                mute_others=False,
                sound_id="tts_preview",
                name="TTS Preview",
                replace=True,
                loop=False,
                output_route=route
            )
            return {"ok": True}

        if path == "/api/tts/save":
            text = data.get("text", "").strip()
            voice = data.get("voice", "pt-BR-FranciscaNeural")
            rate = str(data.get("rate", "+0%"))
            pitch = format_tts_offset(data.get("pitch", 0), "Hz", 100)
            name = data.get("name", "").strip()
            if not text:
                raise RuntimeError("Texto vazio.")
            if not name:
                name = text[:20] + "..." if len(text) > 20 else text
            import asyncio
            import uuid
            filename = f"tts_{uuid.uuid4().hex}.wav"
            dest_path = STATE.library.sounds_dir / filename
            try:
                audio = asyncio.run(synthesize_tts_text_to_audio(text, voice, rate, 48000, STATE.online_cache_dir, pitch))
            except Exception as e:
                raise RuntimeError(f"Erro na sintese de voz: {e}")
            import soundfile as sf
            try:
                sr = 48000
                tts_volume = float(STATE.settings.get("ttsVolume", 100)) / 100.0
                if abs(tts_volume - 1.0) > 0.01:
                    audio = audio * tts_volume
                sf.write(str(dest_path), audio, sr, format="WAV", subtype="PCM_16")
            except Exception as e:
                raise RuntimeError(f"Erro ao salvar audio gerado: {e}")
            with STATE.lock:
                tabs = STATE.resolve_import_tabs(data.get("tabs"), "tts")
                item = STATE.library.add_file(str(dest_path), name=name, category="TTS", tabs=tabs, source_kind="tts")
                STATE.save_profile()
                STATE.register_hotkeys()
            return {"ok": True, "sound": asdict(item)}

        if path == "/api/sounds/import-youtube":
            STATE.start_youtube_import(data.get("url"), data.get("tabs"))
            return {"status": "started"}

        if path == "/api/sounds/import-youtube/cancel":
            STATE.cancel_youtube_import()
            return {"status": "cancelled"}

        if path == "/api/sounds/download":
            url = data.get("url")
            name = data.get("name")
            category = data.get("category", "Online")
            color = data.get("color")
            tabs = STATE.resolve_import_tabs(data.get("tabs"), "online")
            if not url:
                raise RuntimeError("URL de download ausente.")
            
            sound_id = data.get("id") or f"online_{name.replace(' ', '_')}"
            suffix = ".mp3"
            if ".wav" in url.lower():
                suffix = ".wav"
            elif ".ogg" in url.lower():
                suffix = ".ogg"
            elif ".m4a" in url.lower():
                suffix = ".m4a"
                
            cached_file = STATE.online_cache_dir / f"{sound_id}{suffix}"
            if cached_file.exists():
                item = STATE.library.add_file(str(cached_file), category=category, name=name, color=color, tabs=tabs, source_kind="online", source_url=str(url))
                STATE.status = f"Som '{item.name}' importado do cache!"
            else:
                import urllib.request
                import tempfile
                from pathlib import Path
                sanitized_name = "".join(c for c in name if c.isalnum() or c in "._- ").strip() if name else "online_sound"
                if not sanitized_name:
                    sanitized_name = "online_sound"
                temp_dir = tempfile.gettempdir()
                temp_path = Path(temp_dir) / f"{sanitized_name}_{random.randint(1000,9999)}{suffix}"
                headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}
                req = urllib.request.Request(url, headers=headers)
                with urllib.request.urlopen(req) as response, open(temp_path, "wb") as out_file:
                    out_file.write(response.read())
                item = STATE.library.add_file(str(temp_path), category=category, name=name, color=color, tabs=tabs, source_kind="online", source_url=str(url))
                try:
                    temp_path.unlink(missing_ok=True)
                except OSError:
                    pass
                STATE.status = f"Som '{item.name}' baixado com sucesso!"
            STATE.register_hotkeys()
            return {"soundId": item.id, **STATE.snapshot()}
            
        if path == "/api/windows/set-default-mic":
            device_id = data.get("device_id")
            if device_id:
                set_default_capture_id(device_id)
                STATE.status = f"Microfone padrao alterado para: {device_id}"
                return {"ok": True}
            raise RuntimeError("ID do dispositivo ausente.")

        if path == "/api/sounds/play-online":
            def run_play_online() -> None:
                with com_initialized():
                    try:
                        STATE.play_online_sound(
                            str(data["id"]),
                            str(data["url"]),
                            str(data["name"])
                        )
                    except Exception as exc:
                        with STATE.lock:
                            STATE.status = f"Erro ao tocar online: {exc}"

            STATE.playback_executor.submit(run_play_online)
            return {"queued": True, "status": STATE.status, "running": STATE.engine.running}
        if path == "/api/sounds/trending":
            from urllib.parse import parse_qs, urlparse
            query_params = parse_qs(urlparse(self.path).query)
            page = int(data.get("page") or query_params.get("page", [1])[0])
            results = fetch_myinstants_trending(page)
            return {"sounds": results}

        if path == "/api/sounds/search":
            from urllib.parse import parse_qs, urlparse
            query_params = parse_qs(urlparse(self.path).query)
            q = str(data.get("q") or query_params.get("q", [""])[0]).strip()
            page = int(data.get("page") or query_params.get("page", [1])[0])
            results = fetch_myinstants_search(q, page)
            return {"sounds": results}

        if path == "/api/sounds/online-search":
            query = data.get("query", "").strip()
            category = data.get("category", "Todos")
            provider = data.get("provider", "myinstants")
            
            LOCAL_STATIC_CATALOG = [
                { "id": "myinst_bruh", "name": "Bruh Effect", "category": "Memes", "url": "https://www.myinstants.com/media/sounds/bruh.mp3", "duration": "1.2s", "plays": "9.9M" },
                { "id": "myinst_airhorn", "name": "Airhorn MLG", "category": "Memes", "url": "https://www.myinstants.com/media/sounds/mlg-airhorn.mp3", "duration": "2.1s", "plays": "7.5M" },
                { "id": "myinst_emotional", "name": "Emotional Damage", "category": "Memes", "url": "https://www.myinstants.com/media/sounds/emotional-damage.mp3", "duration": "1.8s", "plays": "6.2M" },
                { "id": "myinst_fbi", "name": "FBI Open Up!", "category": "Memes", "url": "https://www.myinstants.com/media/sounds/fbi-open-up-sfx.mp3", "duration": "3.5s", "plays": "4.8M" },
                { "id": "myinst_sad_violin", "name": "Sad Violin", "category": "Memes", "url": "https://www.myinstants.com/media/sounds/sad-violin.mp3", "duration": "8.5s", "plays": "2.1M" },
                { "id": "myinst_mgs_alert", "name": "Metal Gear Alert", "category": "Jogos", "url": "https://www.myinstants.com/media/sounds/metal-gear-solid-alert.mp3", "duration": "1.5s", "plays": "5.5M" },
                { "id": "myinst_zelda_secret", "name": "Zelda Secret Sound", "category": "Jogos", "url": "https://www.myinstants.com/media/sounds/zelda-secret-sound.mp3", "duration": "2.2s", "plays": "4.1M" },
                { "id": "myinst_nani", "name": "NANI?!", "category": "Anime", "url": "https://www.myinstants.com/media/sounds/omae-wa-mou-shindeiru.mp3", "duration": "3.2s", "plays": "3.8M" },
                { "id": "myinst_tuturu", "name": "Tuturu - Mayuri", "category": "Anime", "url": "https://www.myinstants.com/media/sounds/tuturu_1.mp3", "duration": "1.0s", "plays": "2.5M" },
                { "id": "myinst_drumroll", "name": "Drum Roll", "category": "Sonoplastia", "url": "https://www.myinstants.com/media/sounds/drum-roll.mp3", "duration": "3.0s", "plays": "1.9M" },
                { "id": "myinst_fart", "name": "Fart Meme", "category": "Memes", "url": "https://www.myinstants.com/media/sounds/fart-meme-sound-effect.mp3", "duration": "1.2s", "plays": "8.2M" },
                { "id": "myinst_tada", "name": "Tadaa Sound", "category": "Sonoplastia", "url": "https://www.myinstants.com/media/sounds/tada.mp3", "duration": "1.5s", "plays": "3.0M" },
                { "id": "myinst_yeet", "name": "Yeet Effect", "category": "Memes", "url": "https://www.myinstants.com/media/sounds/yeet.mp3", "duration": "0.8s", "plays": "5.2M" },
                { "id": "myinst_wow", "name": "Wow - Anime", "category": "Anime", "url": "https://www.myinstants.com/media/sounds/anime-wow.mp3", "duration": "1.1s", "plays": "4.5M" },
                { "id": "myinst_coffin", "name": "Coffin Dance", "category": "Memes", "url": "https://www.myinstants.com/media/sounds/coffin-dance-meme.mp3", "duration": "10.0s", "plays": "6.8M" },
                { "id": "myinst_windows", "name": "Windows Error", "category": "Memes", "url": "https://www.myinstants.com/media/sounds/windows-xp-error-sound.mp3", "duration": "1.0s", "plays": "3.2M" },
                { "id": "myinst_headshot", "name": "Boom Headshot", "category": "Jogos", "url": "https://www.myinstants.com/media/sounds/boom-headshot_1.mp3", "duration": "1.8s", "plays": "2.8M" }
            ]
            
            FREESOUND_STATIC_CATALOG = [
                { "id": "free_laser", "name": "Laser Blast", "category": "Sci-Fi", "url": "https://actions.google.com/sounds/v1/science_fiction/alien_creature_glitch.ogg", "duration": "2.0s", "plays": "Freesound" },
                { "id": "free_retro", "name": "Retro Game Jump", "category": "Jogos", "url": "https://actions.google.com/sounds/v1/science_fiction/retro_game_jump.ogg", "duration": "1.2s", "plays": "Freesound" },
                { "id": "free_explosion", "name": "Crash Impact SFX", "category": "Jogos", "url": "https://actions.google.com/sounds/v1/impacts/crash_and_smash.ogg", "duration": "3.5s", "plays": "Freesound" },
                { "id": "free_synth", "name": "Ambient Synth Pad", "category": "Sonoplastia", "url": "https://actions.google.com/sounds/v1/ambiences/morning_birds.ogg", "duration": "10.0s", "plays": "Freesound" },
                { "id": "free_glitch", "name": "Cyber Glitch Beep", "category": "Sci-Fi", "url": "https://actions.google.com/sounds/v1/science_fiction/alien_signal.ogg", "duration": "2.5s", "plays": "Freesound" },
                { "id": "free_sweep", "name": "Swoosh Sweep", "category": "Sonoplastia", "url": "https://actions.google.com/sounds/v1/cartoon/cartoon_swoosh.ogg", "duration": "1.5s", "plays": "Freesound" },
                { "id": "free_powerup", "name": "Power Up Retro", "category": "Jogos", "url": "https://actions.google.com/sounds/v1/cartoon/slide_whistle_up.ogg", "duration": "2.0s", "plays": "Freesound" }
            ]
            
            combined = []
            seen_urls = set()
            
            if provider == "freesound":
                q_clean = query.lower().strip()
                for item in FREESOUND_STATIC_CATALOG:
                    cat_match = (category == "Todos" or item["category"] == category)
                    name_match = (not q_clean or q_clean in item["name"].lower())
                    if cat_match and name_match:
                        if item["url"] not in seen_urls:
                            seen_urls.add(item["url"])
                            combined.append(item)
            else:
                results = []
                if query:
                    try:
                        import urllib.request
                        import urllib.parse
                        import re
                        
                        search_url = f"https://www.myinstants.com/search/?name={urllib.parse.quote(query)}"
                        headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}
                        req = urllib.request.Request(search_url, headers=headers)
                        
                        with urllib.request.urlopen(req, timeout=4) as response:
                            html = response.read().decode("utf-8")
                            
                        instants = re.findall(r'onclick="play\(\'([^\']+)\'\)"[^>]*>.*?class="instant-link"[^>]*>([^<]+)</a>', html, re.DOTALL)
                        for sound_path, name in instants:
                            sound_path = sound_path.strip()
                            name = name.strip()
                            if not sound_path.startswith("http"):
                                sound_url = f"https://www.myinstants.com{sound_path}"
                            else:
                                sound_url = sound_path
                            sound_id = f"online_{hash(sound_url) & 0xffffffff}"
                            results.append({
                                "id": sound_id,
                                "name": name,
                                "category": "Online",
                                "url": sound_url,
                                "duration": "N/A",
                                "plays": "Meme Web"
                            })
                    except Exception as e:
                        print("MyInstants search failed, fallback active:", e)
                        
                local_filtered = []
                q_clean = query.lower().strip()
                for item in LOCAL_STATIC_CATALOG:
                    cat_match = (category == "Todos" or item["category"] == category)
                    name_match = (not q_clean or q_clean in item["name"].lower())
                    if cat_match and name_match:
                        local_filtered.append(item)
                        
                for item in local_filtered:
                    if item["url"] not in seen_urls:
                        seen_urls.add(item["url"])
                        combined.append(item)
                for item in results:
                    if item["url"] not in seen_urls:
                        seen_urls.add(item["url"])
                        combined.append(item)
                        
            return {"sounds": combined}
            
        if path == "/api/sounds/add-folder":
            paths = data.get("paths", [])
            tabs = STATE.resolve_import_tabs(data.get("tabs"), "local")
            def bg_add_folder():
                added = 0
                for folder_path in paths:
                    try:
                        new_items = STATE.library.add_folder(folder_path)
                        for item in new_items:
                            item.tabs = tabs
                            STATE.library.update(item)
                        added += len(new_items)
                    except Exception as e:
                        print("Error adding folder:", e)
                with STATE.lock:
                    STATE.status = f"{added} som(ns) importado(s) da pasta" if added else "Nenhum som encontrado na pasta"
            threading.Thread(target=bg_add_folder, daemon=True).start()
            STATE.status = "Importando pasta..."
            return None
        if path == "/api/sounds/play":
            def run_play() -> None:
                with com_initialized():
                    try:
                        STATE.play_sound(str(data["id"]), start_seconds=float(data.get("seconds") or 0.0))
                    except Exception as exc:
                        with STATE.lock:
                            STATE.status = f"Erro ao tocar som: {exc}"

            wait_for_playback(STATE.playback_executor.submit(run_play))
            return playback_response()
        if path == "/api/sounds/random":
            category = str(data.get("category") or "").strip()
            items = [
                item
                for item in STATE.library.items
                if not category or category == "Todos" or (item.category or "Geral") == category
            ]
            if not items:
                raise RuntimeError("Nenhum som encontrado para sortear.")
            item_id = random.choice(items).id

            def run_random() -> None:
                with com_initialized():
                    try:
                        STATE.play_sound(item_id)
                    except Exception as exc:
                        with STATE.lock:
                            STATE.status = f"Erro ao sortear som: {exc}"

            wait_for_playback(STATE.playback_executor.submit(run_random))
            return playback_response()
        if path == "/api/pc-audio":
            # {"active": true/false} ou {"toggle": true}
            if data.get("toggle"):
                STATE.set_pc_audio(not STATE.pc_audio.active)
            else:
                STATE.set_pc_audio(bool(data.get("active", False)))
            return None
        if path == "/api/sounds/stop":
            playback_id = str(data.get("playbackId") or "")
            if playback_id:
                STATE.engine.stop_sound(playback_id=playback_id)
            else:
                STATE.engine.stop_sounds()
            STATE.status = "Sons parados" if STATE.engine.running else "Soundboard em espera"
            return None
        if path == "/api/player/playback-update":
            playback_id = str(data.get("playbackId") or "")
            patch = data.get("patch", {})
            STATE.engine.update_playback(playback_id, patch)
            return None
        if path == "/api/player/pause":
            STATE.engine.pause_sounds()
            STATE.status = "Soundboard pausado"
            return None
        if path == "/api/player/resume":
            STATE.engine.resume_sounds()
            STATE.status = "Soundboard tocando"
            return None
        if path == "/api/player/toggle":
            player = STATE.engine.player_state()
            if player.get("state") == "paused":
                STATE.engine.resume_sounds()
                STATE.status = "Soundboard tocando"
            elif player.get("state") == "playing":
                STATE.engine.pause_sounds()
                STATE.status = "Soundboard pausado"
            elif data.get("id"):
                STATE.play_sound(str(data["id"]))
            return None
        if path == "/api/player/seek":
            seconds = float(data.get("seconds") or data.get("position") or 0.0)
            STATE.engine.seek_sound(seconds, str(data.get("playbackId") or ""))
            return None
        if path == "/api/player/stop":
            STATE.engine.stop_sound(str(data.get("soundId") or ""), str(data.get("playbackId") or ""))
            return None
        if path == "/api/sounds/delete-category":
            category_to_delete = data.get("category")
            if not category_to_delete:
                raise RuntimeError("Categoria ausente.")
            modified = 0
            for item in STATE.library.items:
                if item.category == category_to_delete:
                    item.category = "Geral"
                    STATE.library.update(item)
                    modified += 1
            if modified > 0:
                STATE.library.save()
            STATE.status = f"Categoria '{category_to_delete}' excluída, {modified} som(ns) movidos para Geral."
            return STATE.snapshot()

        if path == "/api/sounds/delete":
            removed = STATE.library.detach(str(data["id"]))
            if removed:
                STATE.engine.stop_sound(sound_id=str(data["id"]))
                STATE.trash_bin.append(removed)
                STATE.save_trash_bin()
                STATE.status = "Som movido para a Lixeira"
                STATE.register_hotkeys()
            return {"removed": [removed] if removed else [], **STATE.snapshot()}
        if path == "/api/sounds/delete-batch":
            ids = [str(value) for value in data.get("ids", [])]
            removed = STATE.library.detach_many(ids)
            for item_id in ids:
                STATE.engine.stop_sound(sound_id=item_id)
            if removed:
                STATE.trash_bin.extend(removed)
                STATE.save_trash_bin()
                STATE.status = f"{len(removed)} som(ns) movido(s) para a Lixeira"
                STATE.register_hotkeys()
            return {"removed": removed, **STATE.snapshot()}
        if path == "/api/sounds/restore":
            items_to_restore = data.get("items", [])
            restored = STATE.library.restore_items(items_to_restore)
            restored_ids = {item.id for item in restored}
            STATE.trash_bin = [t for t in STATE.trash_bin if t.get("id") not in restored_ids]
            STATE.save_trash_bin()
            STATE.status = f"{len(restored)} som(ns) restaurado(s)"
            STATE.register_hotkeys()
            return {"restoredIds": [item.id for item in restored], **STATE.snapshot()}
        if path == "/api/sounds/cover":
            STATE.library.set_cover(str(data["id"]), str(data["path"]))
            STATE.status = "Capa do som atualizada"
            return None
        if path == "/api/sounds/trim":
            start = float(data.get("start", 0.0))
            end_raw = data.get("end")
            end = None if end_raw in (None, "") else float(end_raw)
            item = STATE.library.trimmed_copy(str(data["id"]), start, end)
            STATE.status = f"Corte criado: {item.name}"
            return None
        if path == "/api/sounds/preview":
            def run_preview() -> None:
                with com_initialized():
                    try:
                        STATE.preview_sound_edit(data)
                    except Exception as exc:
                        with STATE.lock:
                            STATE.status = f"Erro na previa: {exc}"

            STATE.playback_executor.submit(run_preview)
            return {"queued": True, "status": STATE.status, "running": STATE.engine.running}
        if path == "/api/sounds/save-edited":
            item = STATE.save_sound_edit(data, replace=bool(data.get("replace", False)))
            handle_clip_remix_payload(item, data)
            STATE.register_hotkeys()
            return {"soundId": item.id, **STATE.snapshot()}
        if path == "/api/sounds/restore-original":
            item_id = str(data["id"])
            item = STATE.library.restore_original(item_id)
            STATE.status = f"Som restaurado para o original: {item.name}"
            return STATE.snapshot()
        if path == "/api/sounds/update":
            item = STATE.library.by_id(str(data["id"]))
            if item is None:
                raise RuntimeError("Som nao encontrado.")
            handle_clip_remix_payload(item, data)
            for key in (
                "name",
                "category",
                "tabs",
                "source",
                "source_url",
                "color",
                "volume",
                "pitch_semitones",
                "pitch_mode",
                "speed",
                "normalize",
                "fade_in_ms",
                "fade_out_ms",
                "repeats",
                "loop",
                "playback_mode",
                "stop_other_sounds",
                "mute_other_sounds",
                "output_route",
                "shortcut",
                "block_voice",
                "level_mode",
            ):
                if key in data:
                    setattr(item, key, data[key])
            from .soundboard import sanitize_sound_name
            item.name = sanitize_sound_name(str(item.name or "Som"))
            if not item.name:
                item.name = "som"
            item.category = str(item.category or "Geral").strip() or "Geral"
            if "tabs" in data:
                item.tabs = STATE.resolve_import_tabs(data.get("tabs"), str(getattr(item, "source", "local") or "local"))
            item.color = _sanitize_color(item.color)
            item.volume = max(0.0, float(item.volume))
            item.speed = max(0.25, min(4.0, float(item.speed)))
            item.fade_in_ms = max(0.0, min(5000.0, float(item.fade_in_ms)))
            item.fade_out_ms = max(0.0, min(5000.0, float(item.fade_out_ms)))
            item.repeats = max(1, min(20, int(round(float(item.repeats)))))
            item.loop = bool(item.loop)
            if "loop" in data or "volume" in data or "speed" in data:
                with STATE.engine._playback_lock:
                    for pb in STATE.engine._playbacks:
                        if pb.sound_id == item.id:
                            if "loop" in data:
                                pb.loop = bool(data["loop"])
                            if "volume" in data:
                                max_vol = float(STATE.settings.get("maxSoundVolume", "1.0"))
                                target_volume = min(float(data["volume"]), max_vol)
                                init_vol = getattr(pb, "initial_volume", 1.0) or 1.0
                                if abs(init_vol) < 1e-4:
                                    init_vol = 1.0
                                pb.volume_override = target_volume / init_vol
                            if "speed" in data:
                                init_speed = getattr(pb, "initial_speed", 1.0) or 1.0
                                if abs(init_speed) < 1e-4:
                                    init_speed = 1.0
                                pb.speed_override = float(data["speed"]) / init_speed
            item.normalize = bool(item.normalize)
            item.block_voice = bool(item.block_voice)
            item.stop_other_sounds = bool(item.stop_other_sounds)
            item.mute_other_sounds = bool(item.mute_other_sounds)
            item.output_route = str(item.output_route or "both")
            STATE.library._sanitize_item(item)
            STATE.library.update(item)
            STATE.register_hotkeys()
            return STATE.snapshot()
        if path == "/api/sounds/remove-from-tab":
            item = STATE.library.remove_from_tab(str(data["id"]), str(data.get("tab") or ""))
            if item:
                STATE.status = f"Som removido da aba {data.get('tab')}"
            return STATE.snapshot()
        if path == "/api/sounds/set-tabs":
            item = STATE.library.set_tabs(str(data["id"]), data.get("tabs", []))
            STATE.status = f"Abas atualizadas: {item.name}"
            return STATE.snapshot()
        if path == "/api/sounds/defaults":
            STATE.library.defaults = SoundDefaults(
                volume=max(0.0, float(data.get("volume", STATE.library.defaults.volume))),
                pitch_semitones=float(data.get("pitch_semitones", STATE.library.defaults.pitch_semitones)),
                pitch_mode=str(data.get("pitch_mode", STATE.library.defaults.pitch_mode)),
                speed=max(0.25, min(4.0, float(data.get("speed", STATE.library.defaults.speed)))),
                normalize=bool(data.get("normalize", STATE.library.defaults.normalize)),
                fade_in_ms=max(0.0, min(5000.0, float(data.get("fade_in_ms", STATE.library.defaults.fade_in_ms)))),
                fade_out_ms=max(0.0, min(5000.0, float(data.get("fade_out_ms", STATE.library.defaults.fade_out_ms)))),
                repeats=max(1, min(20, int(round(float(data.get("repeats", STATE.library.defaults.repeats)))))),
                category=str(data.get("category", STATE.library.defaults.category) or "Geral").strip() or "Geral",
                color=_sanitize_color(data.get("color", STATE.library.defaults.color)),
            playback_mode=str(data.get("playback_mode", STATE.library.defaults.playback_mode)),
            stop_other_sounds=bool(data.get("stop_other_sounds", STATE.library.defaults.stop_other_sounds)),
            mute_other_sounds=bool(data.get("mute_other_sounds", STATE.library.defaults.mute_other_sounds)),
            output_route=str(data.get("output_route", STATE.library.defaults.output_route)),
        )
            STATE.library._sanitize_defaults()
            STATE.library.save_settings()
            return None
        if path == "/api/record/voice/start":
            if STATE.combo_recording:
                raise RuntimeError("Pare a gravacao voz + PC antes de gravar so a voz.")
            if not STATE.engine.running:
                STATE.start()
            STATE.engine.start_recording()
            return None
        if path == "/api/record/voice/stop":
            if STATE.combo_recording:
                raise RuntimeError("Use Parar voz + PC para finalizar a gravacao combinada.")
            out = STATE.library.base_dir / "recordings" / f"voz_processada_{time.strftime('%Y%m%d_%H%M%S')}.wav"
            out.parent.mkdir(parents=True, exist_ok=True)
            frames = STATE.engine.stop_recording(str(out))
            item = STATE.add_recording_to_soundboard(out, name=f"Voz {time.strftime('%H%M%S')}")
            STATE.status = f"Gravacao salva no soundboard: {item.name}"
            return {"path": str(out), "frames": frames, "soundId": item.id, **STATE.snapshot()}
        if path == "/api/record/selection":
            STATE.record_selected_indexes = {int(value) for value in data.get("indexes", [])}
            STATE.save_profile()
            return None
        if path == "/api/record/pc/start":
            if STATE.combo_recording:
                raise RuntimeError("Pare a gravacao voz + PC antes de gravar so o PC.")
            indexes = {int(value) for value in data.get("indexes", STATE.record_selected_indexes)}
            STATE.record_selected_indexes = indexes
            STATE.save_profile()
            devices = [] if isinstance(STATE.pc_recorder, AppAudioRecorder) else STATE.resolve_pc_record_devices(indexes)
            STATE.status = f"Gravando {STATE.start_pc_recorder(devices)}"
            return None
        if path == "/api/record/pc/stop":
            if STATE.combo_recording:
                raise RuntimeError("Use Parar voz + PC para finalizar a gravacao combinada.")
            paths = STATE.pc_recorder.stop()
            # Um som so no soundboard: a mistura de todas as saidas (ou a unica gravacao).
            keep = [path_item for path_item in paths if path_item.name.startswith("mix_pc_")] or paths[:1]
            sound_ids = []
            for path_item in keep:
                item = STATE.add_recording_to_soundboard(path_item, name=f"PC {time.strftime('%H%M%S')}")
                sound_ids.append(item.id)
            STATE.status = "Gravacao do PC adicionada ao soundboard" if sound_ids else "A gravacao do PC ficou vazia"
            return {"paths": [str(path_item) for path_item in paths], "soundIds": sound_ids, **STATE.snapshot()}
        if path == "/api/record/combo/start":
            indexes = {int(value) for value in data.get("indexes", STATE.record_selected_indexes)}
            STATE.record_selected_indexes = indexes
            STATE.save_profile()
            STATE.start_combo_recording(indexes)
            return None
        if path == "/api/record/combo/stop":
            result = STATE.stop_combo_recording()
            return {**result, **STATE.snapshot()}
        if path == "/api/record/clip":
            duration = int(data.get("duration", 30))
            res = STATE.clipping_manager.save_clip(duration)
            if not res:
                raise RuntimeError("Não foi possível gerar o clipe (o buffer de áudio está vazio ou o clipping está desativado).")
            return {**res, **STATE.snapshot()}
        if path == "/api/custom-voices/save":
            voice = data.get("voice")
            if not voice or not isinstance(voice, dict):
                raise RuntimeError("Dados de voz inválidos.")
            voice_id = voice.get("id")
            if not voice_id:
                voice_id = f"custom_{int(time.time() * 1000)}"
                voice["id"] = voice_id
            
            idx = -1
            for i, v in enumerate(STATE.custom_voices):
                if v.get("id") == voice_id:
                    idx = i
                    break
            if idx != -1:
                STATE.custom_voices[idx] = voice
            else:
                STATE.custom_voices.append(voice)
            STATE.save_custom_voices()
            STATE.status = f"Voz '{voice.get('label')}' salva com sucesso."
            return STATE.snapshot()

        if path == "/api/custom-voices/delete":
            voice_id = data.get("id")
            if not voice_id:
                raise RuntimeError("ID da voz ausente.")
            initial_len = len(STATE.custom_voices)
            STATE.custom_voices = [v for v in STATE.custom_voices if v.get("id") != voice_id]
            if len(STATE.custom_voices) < initial_len:
                STATE.voice_favorites = [f for f in STATE.voice_favorites if f != voice_id]
                STATE.voice_recents = [r for r in STATE.voice_recents if r != voice_id]
                if STATE.active_voice_id == voice_id:
                    STATE.active_voice_id = "clean"
                STATE.save_custom_voices()
                STATE.save_profile()
                STATE.status = "Voz customizada removida."
            else:
                STATE.status = "Voz não encontrada."
            return STATE.snapshot()

        if path == "/api/custom-categories/save":
            cat_type = data.get("type")
            categories = data.get("categories")
            if cat_type not in ("voices", "soundboard") or not isinstance(categories, list):
                raise RuntimeError("Dados inválidos.")
            clean_categories = []
            seen_categories = set()
            for category_name in categories:
                clean_category = str(category_name).strip()
                category_key = clean_category.casefold()
                if clean_category and category_key not in seen_categories and category_key not in {"todos", "favoritos"}:
                    clean_categories.append(clean_category)
                    seen_categories.add(category_key)
            STATE.custom_categories[cat_type] = clean_categories
            STATE.save_custom_categories()
            STATE.status = "Categorias atualizadas."
            return STATE.snapshot()

        if path == "/api/custom-categories/delete":
            cat_type = data.get("type")
            category = data.get("category")
            destination = data.get("destination", "Geral")
            if cat_type not in ("voices", "soundboard") or not category:
                raise RuntimeError("Dados inválidos.")
            
            if category in STATE.custom_categories.get(cat_type, []):
                STATE.custom_categories[cat_type].remove(category)
                STATE.save_custom_categories()
            
            if cat_type == "soundboard":
                modified = 0
                for item in STATE.library.items:
                    changed = False
                    if item.category == category:
                        item.category = destination
                        changed = True
                    if category in item.tabs:
                        item.tabs = [tab for tab in item.tabs if tab != category]
                        changed = True
                    if changed:
                        modified += 1
                if modified:
                    STATE.library.save()
                STATE.status = f"Aba '{category}' removida de {modified} som(ns)."
            else:
                modified = 0
                for voice in STATE.custom_voices:
                    if voice.get("category") == category:
                        voice["category"] = "Customizadas"
                        modified += 1
                if modified:
                    STATE.save_custom_voices()
                STATE.status = f"Categoria de voz '{category}' removida. {modified} voz(es) movida(s) para 'Customizadas'."
            return STATE.snapshot()

        if path == "/api/theme-settings/save":
            settings = data.get("settings")
            if not isinstance(settings, dict):
                raise RuntimeError("Configurações inválidas.")
            STATE.theme_settings.update(settings)
            STATE.save_theme_settings()
            STATE.status = "Tema visual atualizado."
            return STATE.snapshot()

        if path == "/api/migration/import":
            custom_v = data.get("customVoices")
            voice_fav = data.get("voiceFavorites")
            sound_fav = data.get("soundboardFavorites")
            custom_cats = data.get("customCategories")
            custom_v_cats = data.get("customVoiceCategories")
            theme_s = data.get("themeSettings")
            
            if isinstance(custom_v, list):
                existing_ids = {v.get("id") for v in STATE.custom_voices}
                for cv in custom_v:
                    if isinstance(cv, dict) and cv.get("id") and cv.get("id") not in existing_ids:
                        STATE.custom_voices.append(cv)
                STATE.save_custom_voices()
                
            if isinstance(custom_cats, list):
                for c in custom_cats:
                    if c not in STATE.custom_categories["soundboard"]:
                        STATE.custom_categories["soundboard"].append(c)
            if isinstance(custom_v_cats, list):
                for c in custom_v_cats:
                    if c not in STATE.custom_categories["voices"]:
                        STATE.custom_categories["voices"].append(c)
            STATE.save_custom_categories()
            
            if isinstance(theme_s, dict):
                STATE.theme_settings.update(theme_s)
                STATE.save_theme_settings()
                
            if isinstance(voice_fav, list):
                STATE.voice_favorites = list(set(STATE.voice_favorites + voice_fav))
            if isinstance(sound_fav, list):
                STATE.soundboard_favorites = list(set(STATE.soundboard_favorites + sound_fav))
            STATE.save_profile()
            
            STATE.status = "Migração de dados concluída!"
            return STATE.snapshot()

        if path == "/api/sounds/move-batch":
            ids = data.get("ids", [])
            category = data.get("category", "Geral")
            if not isinstance(ids, list):
                raise RuntimeError("IDs inválidos.")
            modified = 0
            for item_id in ids:
                item = STATE.library.by_id(item_id)
                if item:
                    item.category = category
                    STATE.library.update(item)
                    modified += 1
            if modified:
                STATE.library.save()
            STATE.status = f"{modified} som(ns) movidos para '{category}'."
            return STATE.snapshot()

        if path == "/api/sounds/deduplicate":
            seen_paths = {}
            to_remove = []
            for item in STATE.library.items:
                path_str = str(item.path)
                if path_str in seen_paths:
                    to_remove.append(item.id)
                else:
                    seen_paths[path_str] = item.id
            if to_remove:
                removed = STATE.library.detach_many(to_remove)
                STATE.status = f"Removidos {len(removed)} sons duplicados."
            else:
                STATE.status = "Nenhum som duplicado encontrado."
            return STATE.snapshot()

        if path == "/api/sounds/empty-trash":
            purged = 0
            for item in STATE.trash_bin:
                try:
                    Path(item.get("path")).unlink(missing_ok=True)
                    purged += 1
                except Exception:
                    pass
                try:
                    Path(item.get("cover_path")).unlink(missing_ok=True)
                except Exception:
                    pass
            STATE.trash_bin = []
            STATE.save_trash_bin()
            STATE.status = f"Lixeira esvaziada! {purged} arquivo(s) físicos apagados."
            return STATE.snapshot()

        if path == "/api/backup/export":
            import zipfile
            import tempfile
            temp_zip = Path(tempfile.gettempdir()) / f"micfudiddo_backup_{int(time.time())}.zip"
            files_to_zip = [
                "profile.json", "app_settings.json", "soundboard.json", 
                "settings.json", "custom_voices.json", "custom_categories.json", 
                "theme_settings.json", "trash.json"
            ]
            with zipfile.ZipFile(temp_zip, 'w', zipfile.ZIP_DEFLATED) as zipf:
                for filename in files_to_zip:
                    file_path = STATE.library.base_dir / filename
                    if file_path.exists():
                        zipf.write(file_path, arcname=filename)
            STATE.status = f"Backup gerado em {temp_zip}."
            return {"backupPath": str(temp_zip)}

        if path == "/api/backup/import":
            backup_path = data.get("backupPath")
            if not backup_path or not Path(backup_path).exists():
                raise RuntimeError("Caminho do backup inválido.")
            import zipfile
            STATE.stop()
            with zipfile.ZipFile(backup_path, 'r') as zipf:
                zipf.extractall(STATE.library.base_dir)
            STATE.settings = STATE.load_app_settings()
            STATE.profile = STATE.load_profile()
            STATE.custom_voices = STATE.load_custom_voices()
            STATE.custom_categories = STATE.load_custom_categories()
            STATE.theme_settings = STATE.load_theme_settings()
            STATE.trash_bin = STATE.load_trash_bin()
            STATE.library.load_settings()
            STATE.library.load()
            STATE.apply_profile()
            STATE.status = "Configurações restauradas com sucesso do backup!"
            return STATE.snapshot()

        if path == "/api/shutdown":
            restored = STATE.restore_microphone_safety()
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return {"ok": restored}
        if path == "/api/microphone/restore":
            return {"ok": STATE.restore_microphone_safety()}
        raise RuntimeError("Endpoint desconhecido.")

    def _read_json(self) -> dict:
        length = int(self.headers.get("content-length") or "0")
        if length <= 0:
            return {}
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def _json(self, payload: dict, status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def _empty(self, status: int) -> None:
        self.send_response(status)
        self._cors()
        self.end_headers()

    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "content-type")

    def log_message(self, _format: str, *_args) -> None:
        return


def remix_clip(clip_path_str: str) -> None:
    clip_path = Path(clip_path_str)
    base_dir = clip_path.parent
    stem = clip_path.stem
    
    voice_path = base_dir / f"{stem}.voice.wav"
    pc_path = base_dir / f"{stem}.pc.wav"
    
    voice_disabled = (base_dir / f"{stem}.voice.disabled").exists()
    pc_disabled = (base_dir / f"{stem}.pc.disabled").exists()
    
    import soundfile as sf
    import numpy as np
    
    voice_audio = np.zeros(0, dtype=np.float32)
    if voice_path.exists() and not voice_disabled:
        try:
            voice_audio, _ = sf.read(str(voice_path), dtype="float32")
        except Exception:
            pass
            
    pc_audio = np.zeros(0, dtype=np.float32)
    if pc_path.exists() and not pc_disabled:
        try:
            pc_audio, _ = sf.read(str(pc_path), dtype="float32")
        except Exception:
            pass
            
    max_len = max(voice_audio.size, pc_audio.size)
    if max_len == 0:
        sf.write(str(clip_path), np.zeros(1024, dtype=np.float32), 48000)
        return
        
    mixed = np.zeros(max_len, dtype=np.float32)
    if voice_audio.size > 0:
        mixed[:voice_audio.size] += voice_audio
    if pc_audio.size > 0:
        mixed[:pc_audio.size] += pc_audio
        
    if voice_audio.size > 0 and pc_audio.size > 0:
        mixed /= 2.0
        
    sf.write(str(clip_path), mixed, 48000)


def handle_clip_remix_payload(item, data):
    if not item or not item.path:
        return
    clip_path = Path(item.path)
    if not clip_path.name.startswith("clip_"):
        return
    
    stem = clip_path.stem
    base_dir = clip_path.parent
    changed = False
    
    if "clipVoiceEnabled" in data:
        enabled = bool(data["clipVoiceEnabled"])
        sentinel = base_dir / f"{stem}.voice.disabled"
        if enabled:
            if sentinel.exists():
                sentinel.unlink(missing_ok=True)
                changed = True
        else:
            if not sentinel.exists():
                sentinel.write_text("disabled")
                changed = True
                
    if "clipPcEnabled" in data:
        enabled = bool(data["clipPcEnabled"])
        sentinel = base_dir / f"{stem}.pc.disabled"
        if enabled:
            if sentinel.exists():
                sentinel.unlink(missing_ok=True)
                changed = True
        else:
            if not sentinel.exists():
                sentinel.write_text("disabled")
                changed = True
                
    if changed:
        remix_clip(item.path)


def watch_parent_process(parent_pid: int) -> None:
    import os
    import time
    import ctypes

    if parent_pid <= 1:
        return

    PROCESS_QUERY_INFORMATION = 0x0400
    SYNCHRONIZE = 0x00100000
    INFINITE = 0xFFFFFFFF
    WAIT_OBJECT_0 = 0
    STILL_ACTIVE = 259
    kernel32 = ctypes.windll.kernel32

    # Espera o Windows avisar que o app fechou, sem acordar a cada 250 ms (custo zero enquanto o app esta aberto).
    # Se o Windows nao der esse acesso, volta a conferir de tempos em tempos.
    wait_handle = kernel32.OpenProcess(SYNCHRONIZE, False, parent_pid)
    waited = False
    if wait_handle:
        try:
            waited = kernel32.WaitForSingleObject(wait_handle, INFINITE) == WAIT_OBJECT_0
        finally:
            kernel32.CloseHandle(wait_handle)

    while not waited:
        time.sleep(1.0)
        handle = kernel32.OpenProcess(PROCESS_QUERY_INFORMATION, False, parent_pid)
        if not handle:
            break
        exit_code = ctypes.c_ulong()
        try:
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)) or exit_code.value != STILL_ACTIVE:
                break
        finally:
            kernel32.CloseHandle(handle)

    print("Parent process exited, shutting down backend...", flush=True)
    try:
        STATE.shutdown_resources()
    except Exception:
        pass
    os._exit(0)


def main() -> None:
    global STATE
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=38717)
    parser.add_argument("--youtube-worker", default="")
    parser.add_argument("--parent-pid", type=int, default=0)
    args = parser.parse_args()

    if args.youtube_worker:
        raise SystemExit(run_youtube_download_worker(args.youtube_worker))

    watched_parent_pid = args.parent_pid or os.getppid()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.daemon_threads = True
    server_thread = threading.Thread(target=server.serve_forever, daemon=True, name="micfudiddo-http")
    server_thread.start()
    print(f"MicFudiddo backend listening on http://{args.host}:{args.port}", flush=True)
    exit_code = 0
    try:
        # Keep health available while Windows audio/device enumeration finishes.
        threading.Thread(target=watch_parent_process, args=(watched_parent_pid,), daemon=True).start()
        install_microphone_safety_handlers()
        STATE = AppState()
        STATE.api_port = args.port
        threading.Thread(target=STATE.voice_watchdog_loop, daemon=True, name="micfudiddo-voice-watchdog").start()
        threading.Thread(target=STATE.profile_watch_loop, daemon=True, name="micfudiddo-profile-watch").start()
        while server_thread.is_alive():
            server_thread.join(timeout=0.5)
    except Exception:
        import traceback
        traceback.print_exc()
        exit_code = 1
    finally:
        try:
            server.shutdown()
            server.server_close()
            if STATE is not None:
                STATE.shutdown_resources()
        except Exception:
            import traceback
            traceback.print_exc()
            exit_code = 1
        finally:
            sys.stdout.flush()
            sys.stderr.flush()
            os._exit(exit_code)


if __name__ == "__main__":
    main()
