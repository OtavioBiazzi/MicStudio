"""Perfis de audio: guardam voz, efeitos, volumes e (opcionalmente) dispositivos, e podem
ser aplicados com um clique, por atalho ou automaticamente quando um programa fica em primeiro plano."""

from __future__ import annotations

import ctypes
import os
import time
import uuid
from ctypes import wintypes

MAX_PROFILES = 50
MAX_PROCESSES_PER_PROFILE = 20

NUMERIC_CONTROL_LIMITS = {
    "gain": (0.0, 20.0),
    "pitch": (-24.0, 24.0),
    "masterMicGain": (0.0, 20.0),
    "masterVoiceVolume": (0.0, 20.0),
    "masterPitch": (-24.0, 24.0),
    "monitorVolume": (0.0, 3.0),
    "soundboardMonitorVolume": (0.0, 3.0),
}
BOOL_CONTROL_KEYS = ("masterMute", "monitor", "soundboardMonitor")


def normalize_process_name(value) -> str:
    """'C:\\Games\\Valorant.EXE' -> 'valorant.exe'. Vazio se nao for um nome valido."""
    text = str(value or "").strip().replace("/", "\\")
    name = text.rsplit("\\", 1)[-1].strip().lower()
    if not name or any(ch in name for ch in '<>:"|?*'):
        return ""
    if "." not in name:
        name += ".exe"
    return name[:80]


def _clamp(value, low, high, default):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    if number != number:  # NaN
        return default
    return max(low, min(high, number))


def sanitize_controls(raw: dict | None, fallback: dict | None = None) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    fallback = fallback if isinstance(fallback, dict) else {}
    controls: dict = {}
    for key, (low, high) in NUMERIC_CONTROL_LIMITS.items():
        base = fallback.get(key, 0.0 if "pitch" in key.lower() else 1.0)
        controls[key] = _clamp(raw.get(key, base), low, high, base)
    for key in BOOL_CONTROL_KEYS:
        controls[key] = bool(raw.get(key, fallback.get(key, False)))
    effects = raw.get("effects", fallback.get("effects"))
    controls["effects"] = dict(effects) if isinstance(effects, dict) else {}
    return controls


def _sanitize_device(raw) -> dict | None:
    if not isinstance(raw, dict):
        return None
    name = str(raw.get("name") or "").strip()
    if not name:
        return None
    hostapi = raw.get("hostapi")
    return {"name": name[:200], "hostapi": str(hostapi)[:80] if hostapi else None}


def sanitize_profile(raw, *, keep_id: bool = True) -> dict | None:
    """Valida um perfil vindo do disco ou de um arquivo importado. Devolve None se for invalido."""
    if not isinstance(raw, dict):
        return None
    name = str(raw.get("name") or "").strip()[:40]
    if not name:
        return None
    emoji = str(raw.get("emoji") or "🎙️").strip()[:8] or "🎙️"
    profile_id = str(raw.get("id") or "").strip() if keep_id else ""
    if not profile_id or not all(ch.isalnum() or ch in "-_" for ch in profile_id):
        profile_id = uuid.uuid4().hex[:12]
    processes: list[str] = []
    for item in raw.get("processes") or []:
        normalized = normalize_process_name(item)
        if normalized and normalized not in processes:
            processes.append(normalized)
    devices_raw = raw.get("devices") if isinstance(raw.get("devices"), dict) else {}
    devices = {key: _sanitize_device(devices_raw.get(key)) for key in ("input", "output", "monitor")}
    return {
        "id": profile_id,
        "name": name,
        "emoji": emoji,
        "voiceId": str(raw.get("voiceId") or "clean")[:80],
        "controls": sanitize_controls(raw.get("controls")),
        "devices": devices,
        "applyDevices": bool(raw.get("applyDevices", False)),
        "processes": processes[:MAX_PROCESSES_PER_PROFILE],
        "hotkey": str(raw.get("hotkey") or "").strip()[:40],
        "createdAt": float(raw.get("createdAt") or time.time()),
    }


def sanitize_profile_list(raw) -> list[dict]:
    profiles: list[dict] = []
    seen: set[str] = set()
    for item in raw if isinstance(raw, list) else []:
        profile = sanitize_profile(item)
        if profile is None or profile["id"] in seen:
            continue
        seen.add(profile["id"])
        profiles.append(profile)
        if len(profiles) >= MAX_PROFILES:
            break
    return profiles


def make_profile(name, emoji, voice_id, controls, devices, *, apply_devices=False, processes=None, hotkey="") -> dict:
    profile = sanitize_profile(
        {
            "name": name,
            "emoji": emoji,
            "voiceId": voice_id,
            "controls": controls,
            "devices": devices,
            "applyDevices": apply_devices,
            "processes": processes or [],
            "hotkey": hotkey,
        },
        keep_id=False,
    )
    if profile is None:
        raise ValueError("Dê um nome para o perfil.")
    return profile


def match_profile_for_process(profiles: list[dict], exe_name: str) -> dict | None:
    exe = normalize_process_name(exe_name)
    if not exe:
        return None
    for profile in profiles:
        if exe in profile.get("processes", []):
            return profile
    return None


# Programas que nunca fazem sentido na lista "escolher jogo" (o proprio VozLab e pecas do Windows).
IGNORED_PROCESSES = {
    "vozlab.exe", "micfudiddobackend.exe", "applicationframehost.exe", "textinputhost.exe", "shellexperiencehost.exe",
    "searchhost.exe", "startmenuexperiencehost.exe", "systemsettings.exe", "lockapp.exe",
}


def visible_window_processes(limit: int = 40) -> list[dict]:
    """Programas com janela aberta agora: [{"process": "valorant.exe", "title": "VALORANT"}], sem repetir."""
    if os.name != "nt":
        return []
    found: dict[str, str] = {}
    try:
        user32 = ctypes.windll.user32
        WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        user32.GetWindow.restype = wintypes.HWND
        user32.GetWindowLongW.restype = ctypes.c_long

        def visit(hwnd, _lparam):
            try:
                if not user32.IsWindowVisible(hwnd) or user32.GetWindow(hwnd, 4):  # GW_OWNER: janelas filhas
                    return True
                if user32.GetWindowLongW(hwnd, -20) & 0x80:  # WS_EX_TOOLWINDOW
                    return True
                length = user32.GetWindowTextLengthW(hwnd)
                if length <= 0:
                    return True
                buffer = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buffer, length + 1)
                exe = _process_name_for_window(hwnd)
                if exe and exe not in IGNORED_PROCESSES and exe not in found:
                    found[exe] = buffer.value.strip()[:80]
            except Exception:
                pass
            return len(found) < limit

        user32.EnumWindows(WNDENUMPROC(visit), 0)
    except Exception:
        return []
    return [{"process": exe, "title": title} for exe, title in sorted(found.items(), key=lambda item: item[1].lower() or item[0])]


def _process_name_for_window(hwnd) -> str:
    try:
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if not pid.value:
            return ""
        kernel32.OpenProcess.restype = wintypes.HANDLE
        handle = kernel32.OpenProcess(0x1000, False, pid.value)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return ""
        try:
            size = wintypes.DWORD(1024)
            buffer = ctypes.create_unicode_buffer(size.value)
            if not kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
                return ""
            return normalize_process_name(buffer.value)
        finally:
            kernel32.CloseHandle(handle)
    except Exception:
        return ""


# Janelas que nao contam como "sair do jogo": o proprio VozLab (para ajustar a voz no meio da partida) e o nada.
NEUTRAL_PROCESSES = {"", "vozlab.exe", "micfudiddobackend.exe"}
RESTORE_DELAY_SECONDS = 8.0


class GameProfileSwitcher:
    """Decide, a cada olhada na janela da frente, se aplica o perfil de um jogo ou se volta para a voz de antes.

    - Entrou num jogo com perfil: aplica o perfil (quem chama guarda a voz de antes em `saved`).
    - Saiu do jogo para outro programa: espera RESTORE_DELAY_SECONDS (um Alt+Tab rapido nao troca nada) e
      devolve a voz de antes.
    - Trocou de perfil na mao no meio do jogo: o app sai do caminho e nao volta nada sozinho."""

    def __init__(self, restore_delay: float = RESTORE_DELAY_SECONDS):
        self.restore_delay = float(restore_delay)
        self.reset()

    def reset(self) -> None:
        self.auto_profile_id = ""
        self.saved = None
        self.away_since = None

    def step(self, exe: str, now: float, profiles: list[dict], active_profile_id: str, *, restore_enabled: bool = True):
        """Devolve ("apply", id_do_perfil), ("restore", estado_de_antes) ou ("none", None)."""
        exe = normalize_process_name(exe) if exe else ""
        if self.auto_profile_id and active_profile_id != self.auto_profile_id:
            self.reset()  # a pessoa escolheu outro perfil na mao
        if exe in NEUTRAL_PROCESSES:
            self.away_since = None
            return "none", None
        match = match_profile_for_process(profiles, exe)
        if match:
            self.away_since = None
            if match["id"] == active_profile_id:
                return "none", None
            self.auto_profile_id = match["id"]
            return "apply", match["id"]
        if not self.auto_profile_id:
            return "none", None
        if not restore_enabled:
            # Sem voltar: o perfil do jogo fica, e o app nao guarda mais nada.
            self.reset()
            return "none", None
        if self.away_since is None:
            self.away_since = now
            return "none", None
        if now - self.away_since < self.restore_delay:
            return "none", None
        saved = self.saved
        self.reset()
        return ("restore", saved) if saved else ("none", None)


def window_rect(hwnd) -> dict:
    """Onde a janela esta na tela, em pixels reais (sem a borda invisivel do Windows 10/11).
    {"ok": True, "left", "top", "right", "bottom", "minimized"} ou {"ok": False, "reason": "..."}."""
    if os.name != "nt":
        return {"ok": False, "reason": "not-windows"}
    try:
        handle = int(hwnd)
    except (TypeError, ValueError):
        return {"ok": False, "reason": "bad-hwnd"}
    if handle <= 0:
        return {"ok": False, "reason": "bad-hwnd"}
    try:
        user32 = ctypes.windll.user32
        if not user32.IsWindow(wintypes.HWND(handle)):
            return {"ok": False, "reason": "window-gone"}
        rect = wintypes.RECT()
        # DWMWA_EXTENDED_FRAME_BOUNDS (9): ja vem em pixels reais, mesmo se o processo nao for DPI-aware.
        got = False
        try:
            got = ctypes.windll.dwmapi.DwmGetWindowAttribute(wintypes.HWND(handle), 9, ctypes.byref(rect), ctypes.sizeof(rect)) == 0
        except Exception:
            got = False
        if not got and not user32.GetWindowRect(wintypes.HWND(handle), ctypes.byref(rect)):
            return {"ok": False, "reason": "window-gone"}
        return {
            "ok": True,
            "left": int(rect.left), "top": int(rect.top), "right": int(rect.right), "bottom": int(rect.bottom),
            "minimized": bool(user32.IsIconic(wintypes.HWND(handle))),
        }
    except Exception:
        return {"ok": False, "reason": "error"}


# SHQueryUserNotificationState: 3 = QUNS_RUNNING_D3D_FULL_SCREEN (jogo em tela cheia exclusiva).
_QUNS_RUNNING_D3D_FULL_SCREEN = 3


def exclusive_fullscreen() -> dict:
    """Um jogo esta em tela cheia exclusiva? Nesse modo o Windows nao desenha nenhuma janela por cima do jogo
    (nem a camada das marcacoes). {"ok": True, "exclusive": bool} ou {"ok": False, "reason": "..."}."""
    if os.name != "nt":
        return {"ok": False, "reason": "not-windows"}
    try:
        state = ctypes.c_int(0)
        if ctypes.windll.shell32.SHQueryUserNotificationState(ctypes.byref(state)) != 0:
            return {"ok": False, "reason": "error"}
        return {"ok": True, "exclusive": state.value == _QUNS_RUNNING_D3D_FULL_SCREEN}
    except Exception:
        return {"ok": False, "reason": "error"}


def foreground_process_name() -> str:
    """Nome do programa da janela em primeiro plano (ex.: 'discord.exe'), ou '' se nao der para saber."""
    if os.name != "nt":
        return ""
    try:
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        user32.GetForegroundWindow.restype = wintypes.HWND
        hwnd = user32.GetForegroundWindow()
        if not hwnd:
            return ""
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if not pid.value:
            return ""
        kernel32.OpenProcess.restype = wintypes.HANDLE
        handle = kernel32.OpenProcess(0x1000, False, pid.value)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return ""
        try:
            size = wintypes.DWORD(1024)
            buffer = ctypes.create_unicode_buffer(size.value)
            if not kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
                return ""
            return normalize_process_name(buffer.value)
        finally:
            kernel32.CloseHandle(handle)
    except Exception:
        return ""
