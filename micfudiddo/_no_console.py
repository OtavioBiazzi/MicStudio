"""Nenhum programa auxiliar (ffmpeg, yt-dlp, PowerShell...) abre janela preta de terminal no Windows.

O servidor de audio roda sem console; sem isso, cada ffmpeg que ele (ou o yt-dlp) chama abre um terminal
piscando na tela. Aqui todo subprocess ganha CREATE_NO_WINDOW, a nao ser que o codigo peca um console de proposito.
"""
from __future__ import annotations

import subprocess
import sys

CREATE_NO_WINDOW = 0x08000000
_WANTS_CONSOLE = 0x00000010 | 0x00000008  # CREATE_NEW_CONSOLE | DETACHED_PROCESS


def install() -> None:
    if sys.platform != "win32" or getattr(subprocess.Popen, "_vozlab_no_console", False):
        return
    original_init = subprocess.Popen.__init__

    def __init__(self, *args, **kwargs):
        flags = int(kwargs.get("creationflags") or 0)
        if not flags & _WANTS_CONSOLE:
            kwargs["creationflags"] = flags | CREATE_NO_WINDOW
        original_init(self, *args, **kwargs)

    subprocess.Popen.__init__ = __init__
    subprocess.Popen._vozlab_no_console = True
