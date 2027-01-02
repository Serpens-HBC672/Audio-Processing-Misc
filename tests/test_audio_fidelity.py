"""Controlled events only. No model weights or song recordings required."""
import contextlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from tools import audio_fidelity, choose, model_setup


class Routing(unittest.TestCase):
    def plan(self, *flags):
        with contextlib.redirect_stdout(io.StringIO()) as out, \
             patch.object(model_setup, "acquire") as acquire, \
             patch.object(choose.subprocess, "run") as run:
            choose.main(["sample.wav", "--device", "cpu", "--export", "midi", "--fetch", *flags])
            run.assert_not_called()
            return set(acquire.call_args.args[0]), out.getvalue()

    def test_audio_preset_is_explicit(self):
        names, log = self.plan("--preset", "audio-fidelity", "--language", "ja",
                               "--playable", "--game-steps", "16", "--game-boundary", "0.35")
        self.assertEqual(names, {"tsumugi-vocal", "game", "rosvot", "lyrics"})
        self.assertIn("--style=fidelity", log)
        self.assertIn("--playable", log)
        # Windows list2cmdline escapes the JSON in the printed preview.
        log = log.replace('\\"', '"')
        self.assertIn('"steps":16', log)
        self.assertIn('"boundary":0.35', log)
        self.assertIn('"voicing":0.2', log)
        self.assertIn('"language":"ja"', log)
        self.assertIn('"stars":false', log)
        for preset in ("full-lead", "full-fidelity"):
            names, log = self.plan("--preset", preset)
            self.assertEqual(names, {"tsumugi-vocal", "game", "rosvot"})
            self.assertNotIn("--lyrics-config", log)
            with self.assertRaises(ValueError):
                self.plan("--preset", preset, "--game-steps", "32")

    def test_fail_fast(self):
        for flags in (("--lyrics", "unexpected.lrc"), ("--game-boundary", "nan"),
                      ("--game-voicing", "0"), ("--style", "legacy"),
                      ("--language", "instrumental"), ("--melody-mode", "off")):
            with self.assertRaises(ValueError):
                self.plan("--preset", "audio-fidelity", *flags)


class ReferenceTests(unittest.TestCase):
    def setUp(self):
        try:
            from symusic import Score, Tempo, Track, Note
        except ImportError:
            self.skipTest("install symusic 0.6.0")
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.score = Score(480)
        self.score.tempos.extend([Tempo(0, 120), Tempo(480, 60)])
        self.Score, self.Track, self.Note = Score, Track, Note
        self.path = self.root / "multitrack.mid"

    def lane(self, name, *notes):
        track = self.Track(name=name)
        track.notes.extend([self.Note(*n) for n in notes])
        self.score.tracks.append(track)

    def note(self, start, pitch, agrees=True, dur=.25):
        return dict(start=start, dur=dur, midi=pitch, agrees=agrees,
                    source="game", f0_fraction=.95, conflict=False)

    def apply(self, notes, report_only=False):
        self.score.dump_midi(str(self.path))
        before = self.path.read_bytes()
        (self.root / "vocal-reference.json").write_text(json.dumps(dict(notes=notes)))
        report = self.root / "vocal-review.json"
        report.write_text(json.dumps(dict(report_only=report_only)))
        audio_fidelity.rebuild(self.root)
        self.assertEqual((self.root / "multitrack-original.mid").read_bytes(), before)
        if report_only:
            self.assertEqual(before, self.path.read_bytes())
        result = self.Score(str(self.path))
        self.lanes = {t.name: [(n.time,n.duration,n.pitch,n.velocity) for n in t.notes] for t in result.tracks}
        return json.loads(report.read_text())

    def test_ticks_and_other_tracks(self):
        self.lane("melody", (0,240,57,83))
        self.lane("vocal_harmony", (480,120,69,72), (480,120,57,63))
        self.lane("piano", (80,1200,57,49))
        notes = [self.note(0,69), self.note(.5,69), self.note(1.,69)]
        report = self.apply(notes)
        self.assertEqual(report["counts"], dict(corrected=1,promoted=1,inserted=1))
        self.assertEqual(self.lanes["melody"], [(0,240,69,83),(480,120,69,72),(720,120,69,83)])
        self.assertEqual(self.lanes["vocal_harmony"], [(480,120,57,63)])
        self.assertEqual(self.lanes["piano"], [(80,1200,57,49)])

    def test_ambiguity_and_report_only(self):
        self.lane("melody", (0,240,57,80),(480,120,57,80),(480,120,69,77))
        r = self.apply([self.note(0,69,False), self.note(.5,69)])
        self.assertEqual(r["counts"], dict(pitch_conflict=1,polyphonic=1))
        self.assertEqual(r["applied"], 0)
        r = self.apply([self.note(1.,69)], True)
        self.assertEqual(r["counts"], dict(inserted=1))
        self.assertEqual(r["applied"], 0)

    def test_empty_reference(self):
        self.lane("piano", (0,480,69,80))
        self.assertEqual(self.apply([])["applied"], 0)
        self.assertEqual(set(self.lanes), {"piano"})

    def test_replay_rust_to_midi(self):
        binary = Path("target/debug/piano")
        if not binary.is_file():
            self.skipTest("cargo build first")
        for name, starts in [("game", [0.]), ("rosvot", [0., .5])]:
            folder = self.root / name
            folder.mkdir()
            data = [dict(start=t, end=t+.25, pitch=69.08 if name=="game" else 69) for t in starts]
            (folder / "raw-notes.json").write_text(json.dumps(data))
        (self.root / "lyrics-observations.json").write_text(json.dumps(dict(hop_seconds=.01,f0_hz=[440]*100)))
        result = json.loads(subprocess.check_output([binary,"vocal-consensus",self.root]))
        self.assertEqual([n["source"] for n in result["notes"]], ["game","rosvot"])
        self.lane("piano", (0,480,57,80))
        self.assertEqual(self.apply(result["notes"])["applied"], 2)
        self.assertEqual(self.lanes["melody"], [(0,240,69,76),(480,120,69,76)])


if __name__ == "__main__":
    unittest.main()
