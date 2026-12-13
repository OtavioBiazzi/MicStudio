import os
import sys
import tempfile
import unittest
from unittest import mock

from micfudiddo import youtube_worker


class YoutubeWorkerTests(unittest.TestCase):
    def test_usa_electron_como_node_quando_disponivel(self):
        with tempfile.NamedTemporaryFile(delete=False) as fake_exe:
            path = fake_exe.name
        try:
            with mock.patch.dict(os.environ, {"VOZLAB_NODE_PATH": path}, clear=False):
                os.environ.pop("ELECTRON_RUN_AS_NODE", None)
                runtimes = youtube_worker._js_runtimes()
                self.assertEqual(os.environ.get("ELECTRON_RUN_AS_NODE"), "1")
            self.assertEqual(list(runtimes), ["deno", "node"])
            self.assertEqual(runtimes["node"], {"path": path})
        finally:
            os.unlink(path)

    def test_sem_electron_procura_node_do_sistema(self):
        with mock.patch.dict(os.environ, {"VOZLAB_NODE_PATH": ""}, clear=False):
            self.assertEqual(youtube_worker._js_runtimes(), {"deno": {}, "node": {}})

    def test_mensagens_de_erro_amigaveis(self):
        bot = Exception("ERROR: [youtube] abc: Sign in to confirm you're not a bot")
        self.assertIn("robo", youtube_worker._friendly_error(bot, False))
        fmt = Exception("ERROR: [youtube] abc: Requested format is not available")
        self.assertIn("Atualize", youtube_worker._friendly_error(fmt, False))
        self.assertEqual(youtube_worker._friendly_error(Exception("ERROR: algo"), False), "algo")


if __name__ == "__main__":
    unittest.main()
