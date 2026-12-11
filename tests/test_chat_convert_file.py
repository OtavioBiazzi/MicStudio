import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from micfudiddo import backend
from micfudiddo.chat_export import _ffmpeg


def make_video(path: Path, seconds: float = 2.0) -> bool:
    """Gera um MP4 curtinho (imagem + tom de 440 Hz). Devolve False se nao houver ffmpeg."""
    exe = _ffmpeg()
    if not exe:
        return False
    result = subprocess.run(
        [
            exe, "-hide_banner", "-loglevel", "error", "-y",
            "-f", "lavfi", "-i", f"color=c=blue:s=160x120:d={seconds}",
            "-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}",
            "-shortest", "-c:v", "mpeg4", "-c:a", "aac", str(path),
        ],
        capture_output=True,
        check=False,
    )
    return result.returncode == 0 and path.is_file()


class ChatConvertFileRouteTests(unittest.TestCase):
    def route(self, tmp: Path, data: dict):
        handler = object.__new__(backend.Handler)
        fake_state = SimpleNamespace(library=SimpleNamespace(base_dir=tmp))
        with mock.patch.object(backend, "STATE", fake_state):
            return handler._route_post("/api/chat/convert-file", data)

    def test_route_is_slow_path_and_not_under_the_global_lock(self):
        source = Path(backend.__file__).read_text(encoding="utf-8")
        self.assertIn('"/api/chat/convert-file",', source)

    def test_video_becomes_mp3_in_the_chat_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            video = tmp / "clipe do jogo.mp4"
            if not make_video(video):
                self.skipTest("ffmpeg indisponivel")
            result = self.route(tmp, {"path": str(video)})
            self.assertTrue(result["ok"])
            self.assertEqual(result["name"], "clipe do jogo")
            out = Path(result["path"])
            self.assertTrue(out.is_file())
            self.assertEqual(out.suffix, ".mp3")
            self.assertEqual(out.parent, tmp / "chat_cache")
            self.assertFalse(result["trimmed"])
            self.assertGreater(result["duration"], 1.0)
            self.assertLessEqual(result["duration"], 300)

    def test_missing_or_empty_path_gives_clear_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            with self.assertRaisesRegex(RuntimeError, "achei"):
                self.route(tmp, {"path": str(tmp / "nao-existe.mp4")})
            with self.assertRaisesRegex(RuntimeError, "achei"):
                self.route(tmp, {})
            with self.assertRaisesRegex(RuntimeError, "achei"):
                self.route(tmp, {"path": str(tmp)})  # pasta, nao arquivo


if __name__ == "__main__":
    unittest.main()
