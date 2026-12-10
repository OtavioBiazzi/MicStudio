import unittest

import numpy as np

from micfudiddo.engine import AudioEngine
from micfudiddo.processing import DualDelayPitchShifter, EffectsSettings, VoiceEffectsProcessor

RATE = 8000


class MonitorMirrorTests(unittest.TestCase):
    def engine(self, voice_volume):
        engine = AudioEngine()
        engine._effects_processor = VoiceEffectsProcessor(RATE)
        engine._pitch = DualDelayPitchShifter(RATE)
        engine.set_controls(1, 0, EffectsSettings(), monitor_volume=1.0, master_voice_volume=voice_volume)
        engine._monitor_enabled = True
        engine._soundboard_monitor_enabled = False
        return engine

    def signal(self):
        return (np.sin(np.arange(RATE, dtype=np.float32) * 0.05) * 0.3).astype(np.float32)

    def test_monitor_at_100_percent_is_exactly_what_goes_out(self):
        for voice_volume in (1.0, 6.0):  # normal e alto demais (estoura)
            engine = self.engine(voice_volume)
            out, monitor = engine._process_audio_block(self.signal(), RATE)
            self.assertTrue(np.allclose(out, monitor, atol=1e-6), f"volume {voice_volume}")

    def test_loud_voice_is_flattened_in_the_headphones_too(self):
        engine = self.engine(6.0)
        out, monitor = engine._process_audio_block(self.signal(), RATE)
        self.assertLessEqual(float(np.max(np.abs(out))), 0.98 + 1e-6)
        self.assertLessEqual(float(np.max(np.abs(monitor))), 0.98 + 1e-6)

    def test_monitor_volume_only_changes_how_loud_you_hear_it(self):
        engine = self.engine(1.0)
        engine.set_controls(1, 0, EffectsSettings(), monitor_volume=0.5, master_voice_volume=1.0)
        out, monitor = engine._process_audio_block(self.signal(), RATE)
        self.assertTrue(np.allclose(monitor, out * 0.5, atol=1e-6))


if __name__ == "__main__":
    unittest.main()
