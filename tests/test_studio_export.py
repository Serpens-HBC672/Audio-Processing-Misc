import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from tests.studio_compare import measure, credit_text


class StudioExports(unittest.TestCase):
    def test_japanese_credit_extraction(self):
        self.assertEqual(credit_text("貴⽅の恋⼈になりたい"), "貴方の恋人になりたい")
        self.assertNotEqual(credit_text("チョーキューメ"), "チョーキューメイ")

    def test_loudnorm_with_muxer_summary(self):
        log = 'ffmpeg\n{ "input_i": "-18.4", "input_tp": "-2.0" }\nsize=N/A time=00:00:01'
        with patch("subprocess.run", return_value=subprocess.CompletedProcess([], 0, stderr=log)):
            self.assertEqual(measure("mix.wav"), (-18.4, -2.0))

    def test_short_pickup_preserves_timing_and_limits(self):
        def convert(tempos, success):
            with tempfile.TemporaryDirectory() as tmp:
                folder = Path(tmp)
                src = folder / "in.json"
                src.write_text(json.dumps(dict(
                    scoreMeta=dict(ppq=960,tempos=tempos),
                    notes=[dict(midi=60, start=.0362, dur=.5, vel=.75)])))
                def run(path):
                    return subprocess.run(["node","tools/prepare.mjs",path,folder,"false","false"],
                                          capture_output=True,text=True)
                result = run(src)
                if not success:
                    self.assertIn("outside supported range",result.stderr)
                    return
                self.assertEqual(result.returncode,0,result.stderr)
                (folder/"piano.json").unlink()
                midi = (folder/"piano.mid").rename(folder/"in.mid")
                replay = run(midi)
                self.assertEqual(replay.returncode,0,replay.stderr)
                note = json.loads((folder/"piano.json").read_text())["notes"][0]
                self.assertAlmostEqual(note["start"],.0362,places=5)
                self.assertAlmostEqual(note["dur"],.5,places=5)
        pickup = dict(tick=0,bpm=60e6/36200)
        convert([pickup,dict(tick=960,bpm=120)],True)
        convert([pickup],False)
        convert([pickup,dict(tick=1920,bpm=120)],False)
        convert([dict(tick=0,bpm=120),dict(tick=960,bpm=2000)],False)
