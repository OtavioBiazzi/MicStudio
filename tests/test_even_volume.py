import unittest

import numpy as np

from micfudiddo.soundboard import loudness_gain, render_sound_for_playback, sanitize_level_mode, should_level

SR = 48000


def tone(amplitude: float, seconds: float = 1.0) -> np.ndarray:
    t = np.arange(int(SR * seconds), dtype=np.float32) / SR
    return (amplitude * np.sin(2 * np.pi * 440 * t)).astype(np.float32)


def rms_db(samples: np.ndarray) -> float:
    return 20 * np.log10(np.sqrt(np.mean(np.square(samples.astype(np.float64)))))


class EvenVolumeTests(unittest.TestCase):
    def test_loud_and_quiet_sounds_end_up_close(self):
        loud = tone(0.9)
        quiet = tone(0.05)
        a = loud * loudness_gain(loud, SR)
        b = quiet * loudness_gain(quiet, SR)
        self.assertLess(abs(rms_db(a) - rms_db(b)), 3.0)

    def test_quiet_sound_never_clips(self):
        quiet = tone(0.2)
        quiet[1000] = 0.9  # um pico isolado
        gain = loudness_gain(quiet, SR)
        self.assertLessEqual(float(np.max(np.abs(quiet * gain))), 0.951)

    def test_silence_in_the_middle_does_not_inflate_the_gain(self):
        talk = tone(0.3, 0.5)
        with_silence = np.concatenate([talk, np.zeros(SR * 3, dtype=np.float32), talk])
        self.assertAlmostEqual(loudness_gain(talk, SR), loudness_gain(with_silence, SR), places=2)

    def test_empty_or_silent_sound_keeps_volume(self):
        self.assertEqual(loudness_gain(np.zeros(10, dtype=np.float32), SR), 1.0)
        self.assertEqual(loudness_gain(np.zeros(SR, dtype=np.float32), SR), 1.0)

    def test_render_applies_the_level_gain(self):
        sound = tone(0.1)
        plain = render_sound_for_playback(sound, 1.0, 0.0, 1, sample_rate=SR)
        louder = render_sound_for_playback(sound, 1.0, 0.0, 1, sample_rate=SR, level_gain=2.0)
        self.assertAlmostEqual(rms_db(louder) - rms_db(plain), 6.0, delta=0.5)

    def test_who_plays_leveled(self):
        # chave geral desligada: nada e nivelado, nem quem pediu "sempre"
        self.assertFalse(should_level("even", enabled=False, even_default=True))
        # "auto" segue o botao Nivelado
        self.assertTrue(should_level("auto", enabled=True, even_default=True))
        self.assertFalse(should_level("auto", enabled=True, even_default=False))
        # escolha do som vale mais que o botao
        self.assertTrue(should_level("even", enabled=True, even_default=False))
        self.assertFalse(should_level("original", enabled=True, even_default=True))
        self.assertEqual(sanitize_level_mode("LIXO"), "auto")
        self.assertEqual(sanitize_level_mode(None), "auto")


if __name__ == "__main__":
    unittest.main()
