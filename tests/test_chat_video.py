import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from micfudiddo.chat_export import MAX_BYTES, chat_video


def make_video(path: Path, seconds: int) -> None:
    import imageio_ffmpeg

    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    subprocess.run(
        [ffmpeg, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30",
         "-f", "lavfi", "-i", "sine=frequency=440", "-t", str(seconds), "-shortest", "-c:v", "libx264",
         "-preset", "ultrafast", "-c:a", "aac", str(path)],
        check=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


class ChatVideoTests(unittest.TestCase):
    def test_video_becomes_a_small_mp4_that_fits_the_chat(self):
        folder = Path(tempfile.mkdtemp())
        source = folder / "clipe.mp4"
        make_video(source, 4)
        result = chat_video(str(source), folder / "cache", 4.0)
        self.assertTrue(result["path"].endswith(".mp4"))
        self.assertLessEqual(os.path.getsize(result["path"]), MAX_BYTES)
        self.assertFalse(result["trimmed"])
        # de novo: vem do cache, sem converter outra vez
        self.assertEqual(chat_video(str(source), folder / "cache", 4.0)["path"], result["path"])

    def test_missing_file_gives_a_clear_error(self):
        with self.assertRaises(RuntimeError):
            chat_video("C:/nao/existe.mp4", Path(tempfile.mkdtemp()))


if __name__ == "__main__":
    unittest.main()
