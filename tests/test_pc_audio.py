import io
import struct
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

import numpy as np

from micfudiddo.pc_passthrough import PcAudioPassthrough, pcm_to_mono, resample_linear


class SlowPipe(io.RawIOBase):
    """stdout do ajudante: manda 10 ms de som por vez, como o de verdade."""

    def __init__(self, value=8000, seconds=2.0):
        self.chunk = b"".join(struct.pack("<hh", value, value) for _ in range(480))
        self.left = int(seconds * 100)
        self.closed_by_kill = False

    def readable(self):
        return True

    def read(self, size=-1):
        if self.closed_by_kill or self.left <= 0:
            return b""
        time.sleep(0.01)
        self.left -= 1
        return self.chunk


class FakeProcess:
    def __init__(self):
        self.stdout = SlowPipe()
        self.stderr = io.BytesIO(b'{"type":"sources","names":["chrome","GTA5"]}\n')
        self.killed = False

    def poll(self):
        return None

    def kill(self):
        self.killed = True
        self.stdout.closed_by_kill = True

    def wait(self, timeout=None):
        return 0


def make_passthrough(**kwargs):
    calls = []

    def fake_popen(args, **_kw):
        process = FakeProcess()
        calls.append((args, process))
        return process

    passthrough = PcAudioPassthrough(Path("tap.exe"), exclude_pids=[11, 22], popen=fake_popen, **kwargs)
    return passthrough, calls


class HelpersTests(unittest.TestCase):
    def test_stereo_pcm_becomes_mono_float(self):
        data = struct.pack("<hhhh", 16384, 0, -32768, -32768)
        mono = pcm_to_mono(data)
        np.testing.assert_allclose(mono, [0.25, -1.0])

    def test_resample_keeps_requested_size(self):
        self.assertEqual(resample_linear(np.ones(1103, dtype=np.float32), 1024).size, 1024)
        self.assertEqual(resample_linear(np.zeros(0, dtype=np.float32), 256).size, 256)


class PassthroughTests(unittest.TestCase):
    def test_off_by_default_and_engine_gets_nothing(self):
        passthrough, calls = make_passthrough()
        self.assertFalse(passthrough.active)
        self.assertIsNone(passthrough.read(1024, 48000))
        self.assertEqual(calls, [], "nao abre o ajudante sem a pessoa ligar")

    def test_leaves_discord_and_vozlab_out(self):
        passthrough, calls = make_passthrough()
        passthrough.set_active(True)
        args = calls[0][0]
        self.assertIn("--system", args)
        self.assertNotIn("--allow-discord", args, "a call do Discord nao pode voltar para a call (eco)")
        self.assertIn("11", args)
        self.assertIn("22", args)
        passthrough.close()

    def test_pc_sound_reaches_the_mic_while_on_and_fades_out_when_off(self):
        passthrough, _calls = make_passthrough(ramp_seconds=0.001)
        passthrough.set_active(True)
        time.sleep(0.15)
        block = passthrough.read(480, 48000)
        self.assertIsNotNone(block)
        self.assertGreater(float(np.max(np.abs(block))), 0.2)
        passthrough.set_active(False)
        # Rampa de saida curta e depois nada.
        passthrough.read(480, 48000)
        self.assertIsNone(passthrough.read(480, 48000))
        passthrough.close()

    def test_volume_scales_the_sound(self):
        passthrough, _calls = make_passthrough(ramp_seconds=0.001)
        passthrough.set_volume("0.5")
        passthrough.set_active(True)
        time.sleep(0.15)
        block = passthrough.read(480, 48000)
        self.assertAlmostEqual(float(np.max(np.abs(block))), 0.5 * 8000 / 32768, places=2)
        passthrough.close()

    def test_helper_stays_open_for_a_while_after_turning_off(self):
        passthrough, calls = make_passthrough(idle_seconds=0.2)
        passthrough.set_active(True)
        passthrough.set_active(False)
        passthrough.set_active(True)
        self.assertEqual(len(calls), 1, "segurar de novo logo depois usa o mesmo ajudante")
        passthrough.set_active(False)
        time.sleep(0.4)
        self.assertTrue(calls[0][1].killed, "parado ha um tempo: fecha o ajudante")
        passthrough.close()

    def test_without_helper_turning_on_explains_why(self):
        passthrough = PcAudioPassthrough(None)
        self.assertFalse(passthrough.available)
        with self.assertRaises(RuntimeError):
            passthrough.set_active(True)

    def test_reports_which_apps_are_going_to_the_mic(self):
        passthrough, _calls = make_passthrough()
        passthrough.set_active(True)
        time.sleep(0.1)
        self.assertEqual(passthrough.snapshot()["sources"], ["chrome", "GTA5"])
        passthrough.close()


class EngineMixTests(unittest.TestCase):
    def test_engine_adds_pc_sound_to_the_mic_but_not_to_the_headphones(self):
        from micfudiddo.engine import AudioEngine

        engine = AudioEngine()
        engine._playbacks = []
        engine.set_pc_feed(SimpleNamespace(read=lambda frames, rate: np.full(frames, 0.3, dtype=np.float32)))
        engine._soundboard_monitor_enabled = True
        processed, monitor = engine._process_audio_block(np.zeros(256, dtype=np.float32), 256)
        self.assertAlmostEqual(float(processed.max()), 0.3, places=3)
        self.assertEqual(float(np.max(np.abs(monitor))), 0.0)


def make_state(mode="hold", set_delay=0.0):
    from micfudiddo import backend
    from micfudiddo.hotkeys import HoldTracker

    state = backend.AppState.__new__(backend.AppState)
    state._hold = HoldTracker()
    state._hotkey_futures = {}
    state.settings = {"shortcutPcAudio": "F8", "pcAudioShortcutMode": mode}
    state.playback_executor = ThreadPoolExecutor(max_workers=2)
    state.events = []
    state.pc_audio = SimpleNamespace(active=False)
    lock = threading.Lock()

    def set_pc_audio(active):
        if active:
            time.sleep(set_delay)
        with lock:
            state.events.append(bool(active))
            state.pc_audio.active = bool(active)

    state.set_pc_audio = set_pc_audio
    return state


def settle(state):
    state.playback_executor.shutdown(wait=True)


class PcAudioHotkeyTests(unittest.TestCase):
    def test_hold_mode_on_while_held_off_when_released(self):
        state = make_state("hold")
        for _ in range(30):  # repeticao do teclado
            state._pc_audio_hotkey_pressed("f8")
        time.sleep(0.05)
        state._hold.key_up("f8")
        state._on_hotkey_released("pcaudio")
        settle(state)
        self.assertEqual(state.events, [True, False])

    def test_quick_tap_in_hold_mode_does_not_stick_on(self):
        state = make_state("hold", set_delay=0.2)
        state._pc_audio_hotkey_pressed("f8")
        state._hold.key_up("f8")
        state._on_hotkey_released("pcaudio")
        settle(state)
        time.sleep(0.05)
        self.assertEqual(state.events, [True, False])
        self.assertFalse(state.pc_audio.active)

    def test_toggle_mode_press_on_press_again_off(self):
        state = make_state("toggle")
        state._pc_audio_hotkey_pressed("f8")
        time.sleep(0.05)
        state._hold.key_up("f8")
        state._on_hotkey_released("pcaudio")
        time.sleep(0.05)
        state._pc_audio_hotkey_pressed("f8")
        state._hold.key_up("f8")
        state._on_hotkey_released("pcaudio")
        settle(state)
        self.assertEqual(state.events, [True, False])

    def test_no_key_by_default(self):
        from micfudiddo import backend

        self.assertEqual(backend.DEFAULT_APP_SETTINGS["shortcutPcAudio"], "")


if __name__ == "__main__":
    unittest.main()
