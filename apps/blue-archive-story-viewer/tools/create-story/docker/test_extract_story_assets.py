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


class SoundAssetTests(unittest.TestCase):
    def test_shared_bundle_exports_requested_clips_once_and_leaves_unknown_missing(self):
        import tempfile
        import zipfile
        from unittest.mock import Mock, patch
        wav = b'RIFF' + b'\x04\x00\x00\x00' + b'WAVE'
        def obj(name, samples):
            return SimpleNamespace(type=SimpleNamespace(name='AudioClip'),
                                   read=lambda: SimpleNamespace(m_Name=name, samples=samples))
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            archive = root / 'FullPatch.zip'
            member = 'audio-sfx_scenarioeffect-_mxload-audio.bundle'
            with zipfile.ZipFile(archive, 'w') as z:
                z.writestr(member, b'bundle')
            record = SimpleNamespace(asset_type=AssetType.bundle, path="Bundle/FullPatch.zip", member_paths=[member])
            context = SimpleNamespace(workspace=SimpleNamespace(raw_resource_path=lambda *args: archive))
            downloader = Mock()
            scope = SimpleNamespace(downloader=lambda: downloader)
            clips = [obj('SE_Reload_06', {'SE_Reload_06.wav': wav}),
                     obj('SFX_Common_Emotion_Surprise', {'SFX_Common_Emotion_Surprise.wav': wav}),
                     obj('unrequested', {'bad.ogg': b'not wav'})]
            with patch.object(module, 'AssetCollection', side_effect=lambda records: records), \
                 patch('UnityPy.load', return_value=SimpleNamespace(objects=clips)):
                found = module.extract_sound_assets([
                    'Audio/Sound/SE_Reload_06.wav',
                    'Audio/Sound/SFX_Emoticon_Motion_surprise.wav',
                    'Audio/Sound/unknown.wav',
                ], [record], scope, context, root / 'out')
            self.assertEqual(len(found), 2)
            downloader.verify_and_download.assert_called_once()
            for rel in found:
                self.assertEqual((root / 'out' / rel).read_bytes(), wav)
            self.assertFalse((root / 'out/Audio/Sound/unknown.wav').exists())
