import unittest

from micfudiddo.profiles import GameProfileSwitcher

VALORANT = {"id": "val", "processes": ["valorant.exe"]}
MINE = {"id": "mine", "processes": ["minecraft.exe"]}
PROFILES = [VALORANT, MINE]
BEFORE = {"profileId": "", "voiceId": "clean"}


class GameProfileSwitcherTests(unittest.TestCase):
    def setUp(self):
        self.s = GameProfileSwitcher(restore_delay=8)
        self.active = ""

    def tick(self, exe, now, restore=True):
        action, value = self.s.step(exe, now, PROFILES, self.active, restore_enabled=restore)
        if action == "apply":
            if self.s.saved is None:
                self.s.saved = dict(BEFORE)
            self.active = value
        elif action == "restore":
            self.active = value["profileId"]
        return action, value

    def test_enters_game_then_returns_after_leaving(self):
        self.assertEqual(self.tick("Valorant.exe", 0), ("apply", "val"))
        self.assertEqual(self.tick("valorant.exe", 2)[0], "none")
        self.assertEqual(self.tick("discord.exe", 4)[0], "none")  # comecou a contar
        self.assertEqual(self.tick("discord.exe", 10)[0], "none")  # 6 s fora: ainda nao
        self.assertEqual(self.tick("discord.exe", 12), ("restore", BEFORE))
        self.assertEqual(self.active, "")
        self.assertEqual(self.tick("discord.exe", 30)[0], "none")  # nao volta de novo

    def test_quick_alt_tab_does_not_switch(self):
        self.tick("valorant.exe", 0)
        self.tick("chrome.exe", 2)
        self.tick("chrome.exe", 6)
        self.assertEqual(self.tick("valorant.exe", 8)[0], "none")  # voltou para o jogo: zera a conta
        self.assertEqual(self.tick("chrome.exe", 10)[0], "none")
        self.assertEqual(self.tick("chrome.exe", 16)[0], "none")
        self.assertEqual(self.tick("chrome.exe", 18)[0], "restore")

    def test_opening_vozlab_mid_game_does_not_count_as_leaving(self):
        self.tick("valorant.exe", 0)
        for now in range(2, 40, 2):
            self.assertEqual(self.tick("VozLab.exe", now)[0], "none")
        self.assertEqual(self.active, "val")

    def test_game_to_game_keeps_the_original_voice_to_return_to(self):
        self.tick("valorant.exe", 0)
        self.assertEqual(self.tick("minecraft.exe", 2), ("apply", "mine"))
        self.tick("explorer.exe", 4)
        self.assertEqual(self.tick("explorer.exe", 12), ("restore", BEFORE))

    def test_manual_profile_change_mid_game_is_respected(self):
        self.tick("valorant.exe", 0)
        self.active = "stream"  # a pessoa aplicou outro perfil na mao
        self.tick("discord.exe", 2)
        self.assertEqual(self.tick("discord.exe", 20)[0], "none")
        self.assertEqual(self.active, "stream")

    def test_restore_off_keeps_the_game_voice(self):
        self.tick("valorant.exe", 0)
        self.tick("discord.exe", 2, restore=False)
        self.assertEqual(self.tick("discord.exe", 30, restore=False)[0], "none")
        self.assertEqual(self.active, "val")


if __name__ == "__main__":
    unittest.main()
