import unittest
from types import SimpleNamespace

from ba_downloader.domain.models.asset import AssetType
import importlib.util
from pathlib import Path
spec = importlib.util.spec_from_file_location("story_assets", Path(__file__).with_name("extract-story-assets.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
find_media_resource = module.find_media_resource


class MediaResourceTests(unittest.TestCase):
    def test_prologue_background_and_case_insensitive_lookup(self):
        prologue = SimpleNamespace(asset_type=AssetType.media, path="Media/Prologue/UIs/BG_MainOffice.jpg")
        self.assertIs(find_media_resource("/uis/bg_mainoffice.jpg", [prologue]), prologue)

    def test_game_data_wins_and_unrelated_suffixes_are_rejected(self):
        prologue = SimpleNamespace(asset_type=AssetType.media, path="Media/Prologue/UIs/bg.jpg")
        game = SimpleNamespace(asset_type=AssetType.media, path="Media/GameData/UIs/bg.jpg")
        self.assertIs(find_media_resource("UIs/bg.jpg", [prologue, game]), game)
        self.assertIsNone(find_media_resource("bg.jpg", [prologue, game]))
