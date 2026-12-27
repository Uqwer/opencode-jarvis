import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

root = Path(__file__).resolve().parent
sys.path.insert(0, str(root / "voice"))
import jarvis_phrases as phrases
import press_enter


class Tests(unittest.TestCase):
    def test_keywords(self):
        self.assertTrue(phrases.is_start("Okay Jarvis!"))
        self.assertTrue(phrases.is_stop("Jarvis over."))
        self.assertFalse(phrases.is_start("What time is it?"))
        self.assertFalse(phrases.is_stop("Jarvis please."))

    def test_no_enter_if_ambiguous(self):
        with patch.object(press_enter, "Keyboard") as kb, \
             patch.object(press_enter, "focused", return_value={}), \
             patch.object(press_enter, "niri", return_value="[]"):
            with self.assertRaises(SystemExit):
                press_enter.main()
            kb.return_value.tap.assert_not_called()

    def test_desktop(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, HOME=tmp), \
             patch.object(subprocess, "run") as run, patch.object(Path, "is_file", return_value=True):
            dms = Path(tmp) / ".config/dms"
            dms.mkdir(parents=True)
            settings = dms / "settings.json"
            settings.write_text('{"barConfigs":[{"rightWidgets":["clock"]}]}')
            runpy.run_path(str(root / "desktop.py"))
            self.assertEqual(json.loads(settings.read_text())["barConfigs"][0]["rightWidgets"],
                             [{"id":"okayJarvis","enabled":True}, "clock"])
            self.assertTrue((dms / "plugins/okayJarvis/Jarvis.qml").exists())
            self.assertEqual(run.call_count, 3)


if __name__ == "__main__":
    unittest.main()
