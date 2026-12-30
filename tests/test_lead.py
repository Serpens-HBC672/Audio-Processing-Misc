"""Selector, agreement policy and replay regressions without model dependencies."""
import io
import json
from contextlib import redirect_stdout
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from tools import choose, lead, model_presets as routes, model_setup as setup


def note(key, start=0., dur=.5):
    return {"midi": key, "start": start, "dur": dur, "vel": 0.75}


class LeadTests(unittest.TestCase):
    def test_routing(self):
        names = routes.stages(routes.PRESETS["full-lead"], "perf2score")
        self.assertEqual(names, ("tsumugi-vocal", "game", "rosvot", "perf2score"))
        self.assertEqual(routes.stages(routes.PRESETS["full"], "perf2score"),
                         ("tsumugi-cover", "perf2score"))
        self.assertEqual(routes.stages(routes.PRESETS["full-vocal"], "perf2score"),
                         ("tsumugi-vocal", "perf2score"))
        self.assertEqual(routes.collect(routes.WEIGHTS, names),
                         ("tsumugi", "sheet", "cover", "game", "rosvot", "perf2score"))
        self.assertEqual(len(setup.requests_for(names, False)), 5)
        with patch.object(setup, "acquire") as fetch, patch.object(choose.subprocess, "run") as run:
            out = io.StringIO()
            with redirect_stdout(out):
                choose.main(["song.wav", "--preset", "full-lead", "--export", "xml"])
            self.assertIn("--protect-vocals", out.getvalue())
            self.assertIn("--playability complete", out.getvalue())
            for bad in (["--raw","--melody-mode","enhance"], ["--source", "release"]):
                with self.assertRaises(ValueError):
                    choose.main(["--preset", "full-lead", "--install", *bad])
            fetch.assert_not_called()
            run.assert_not_called()

    def test_export_only_prepares_required_stages(self):
        with patch.object(setup, "acquire") as fetch, patch.object(setup, "runtimes", return_value=("python", {})) as runtimes:
            choose.main(["--preset", "full-lead", "--fetch", "--export", "midi,wav"])
            self.assertEqual(fetch.call_args.args[0], ("tsumugi-vocal", "game", "rosvot"))
            choose.main(["--preset", "full-lead", "--fetch", "--export", "pdf"])
            self.assertIn("perf2score", fetch.call_args.args[0])
            self.assertFalse(runtimes.call_args.args[3])
            choose.main(["--preset", "full-lead", "--fetch", "--export", "pdf", "--pdf-engine", "verovio"])
            self.assertTrue(runtimes.call_args.args[3])

    def test_agreement_is_not_pitch_class_or_split_note(self):
        a = [note(65)]
        for b in ([], [note(77)], [note(66)], [note(65, .21)],
                  [note(65, 0., .25), note(65, .25, .25)], [note(65, 0., 1.)]):
            self.assertFalse(lead.guide(a, b)[0]["notes"])
        self.assertEqual(lead.guide(a, [note(65, .02)])[1]["eligible"], 1)
        self.assertEqual(lead.guide([], [note(65)])[1]["eligible"], 0)
        short = [note(65, dur=.05)]
        self.assertEqual(lead.guide(short, short)[1]["eligible"], 0)

    def test_sustained_pitch_with_timing_disagreement_is_reported(self):
        data, report = lead.guide([note(69, .1, .8)], [note(69, .2, .64)])
        self.assertEqual(len(data["notes"]), 1)
        self.assertEqual(report["timing_only_accepted"], 1)
        self.assertEqual(report["counts"], {"duration": 1, "onset": 1})
        self.assertFalse(lead.guide([note(69, .1, .8)], [note(81, .2, .64)])[0]["notes"])

    def test_one_stem_and_two_independent_workers(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            stem = root / "vocals.wav"
            stem.touch()

            def worker(name, sub, device, *, vocal_stem):
                self.assertEqual(vocal_stem, stem)
                (sub / "piano.json").write_text(json.dumps({"notes": [note(65)]}))

            with patch.object(lead.models, "execute", side_effect=worker) as execute:
                lead.build(root, "cpu")
                self.assertEqual([c.args[0] for c in execute.call_args_list], ["game", "rosvot"])
            self.assertEqual(json.loads((root / "vocal-review.json").read_text())["eligible"], 1)


def replay(binary):
    """Real CLI, native reduction, JS bridge and final MIDI round-trip on an original chord."""
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        src = root / "dense.json"
        src.write_text(json.dumps({"notes": [note(40), note(65), note(88)]}))
        guide_file = root / "guide.json"
        guide_file.write_text(json.dumps(lead.guide([note(65)], [note(65)])[0]))

        def convert(name, source, *args):
            target = root / name
            subprocess.run([binary, "convert", source, "--export", "midi,xml", "-o", target, *args], check=True)
            return [n["midi"] for n in json.loads((target / "piano.json").read_text())["notes"]]

        assert convert("studio", src, "--vocal-guide", guide_file) == [40, 65, 88]
        assert convert("raw", src, "--raw", "--vocal-guide", guide_file) == [40, 65, 88]
        original = json.loads(src.read_text())["notes"]
        assert json.loads((root/"raw/piano.json").read_text())["notes"] == original
        enhanced = json.loads((root/"studio/piano.json").read_text())["notes"]
        assert enhanced[1]["vel"] > original[1]["vel"]
        enhanced[1]["vel"] = original[1]["vel"]
        assert enhanced == original
        assert convert("base", src, "--playable") == [40, 88]
        assert convert("guided", src, "--playable", "--vocal-guide", guide_file) == [40, 65]
        report = json.loads((root / "guided/lead-report.json").read_text())
        assert report["baseline"]["lead"] == 0 and report["final"]["lead"] == 1
        assert convert("readback", root / "guided/piano.mid") == [40, 65]
        print("Dense chord: baseline 0/1, protected 1/1. Bass retained. MIDI round-trip verified.")


if __name__ == "__main__":
    import sys
    replay(sys.argv[1])
