"""Local fixtures only. No model downloads or reference recordings."""
import contextlib
import io
import hashlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from tools import model_fetch, choose, lyrics_plan, lyrics_review, model_setup


class LyricsTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def file(self, data, ext="lrc"):
        path = self.root / ("words." + ext)
        path.write_text(data, encoding="utf8")
        return path

    def test_reuse_verified_rmvpe(self):
        old = self.root / "ROSVOT/checkpoints/rmvpe/model.pt"
        old.parent.mkdir(parents=True)
        old.write_bytes(b"verified fixture")
        digest = hashlib.sha256(old.read_bytes()).hexdigest()
        sources = {"rmvpe": ("upstream", "lyrics", {"rmvpe/model.pt": digest})}
        with patch.object(model_fetch, "HOME", self.root), patch.dict(model_fetch.SOURCES, sources), \
             patch.object(model_fetch, "download") as download:
            model_fetch.fetch("rmvpe", source="upstream")
            download.assert_not_called()
            dest = self.root / "lyrics/rmvpe/model.pt"
            self.assertEqual(dest.read_bytes(), old.read_bytes())
            dest.unlink()
            old.write_bytes(b"damaged")
            with self.assertRaisesRegex(ValueError, "SHA256"):
                model_fetch.fetch("rmvpe", source="upstream")
            self.assertFalse(dest.exists())

    def test_timing(self):
        path = self.file("\ufeff[offset:100]\n[00:00.2][00:05.20]<00:00.25>Hello\n[00:03.000]\n")
        first, last = lyrics_plan.parse(path)["cues"]
        self.assertAlmostEqual(first["start"], .1)
        self.assertAlmostEqual(first["end"], 2.9)
        self.assertAlmostEqual(last["start"], 5.1)
        self.assertEqual(last["text"], "Hello")
        for ext, text in [
            ("srt", "1\n00:00:01,300 --> 00:00:02,000\n<b>Hello</b>"),
            ("ass", "Dialogue: 0,0:00:01.30,0:00:02.00,Default,,0,0,0,,{\\k20}Hello"),
        ]:
            self.assertEqual(lyrics_plan.parse(self.file(text, ext))["cues"],
                             [dict(start=1.3, end=2., text="Hello")])
        for bad in ("[04:62]one", "[ar:name]", ""):
            with self.assertRaises(ValueError):
                lyrics_plan.parse(self.file(bad))

    def preview(self, *flags, preset="lyrics-fidelity"):
        with patch.object(model_setup, "acquire") as acquire, \
             patch.object(choose.subprocess, "run") as run, contextlib.redirect_stdout(io.StringIO()):
            choose.main(["song.wav", "--export", "midi", "--device", "cpu",
                         "--preset", preset, "--fetch", *flags])
            run.assert_not_called()
            return set(acquire.call_args.args[0])

    def test_minimal_model_inventory(self):
        timed = ["--lyrics", str(self.file("[00:00.00]hello"))]
        base = {"tsumugi-vocal", "game", "lyrics"}
        for lang in ("zh", "en"):
            self.assertEqual(self.preview(*timed, "--language", lang), base | {"stars"})
        self.assertEqual(self.preview(*timed, "--language", "ja"), base)
        self.assertEqual(self.preview("--language", "instrumental"), {"tsumugi-cover"})
        self.assertEqual(self.preview(), base | {"rosvot"})
        self.assertEqual(self.preview("--lyrics", str(self.file("hello", "txt")), "--language", "en"),
                         base | {"rosvot"})
        self.assertEqual(self.preview(*timed, "--language", "en", "--verify-with", "rosvot,yourmt3,transkun"),
                         base | {"stars", "rosvot", "yourmt3", "transkun"})
        for preset in ("full-fidelity", "full-lead"):
            self.assertEqual(self.preview(preset=preset), {"tsumugi-vocal", "game", "rosvot"})
            with self.assertRaises(ValueError):
                self.preview(*timed, preset=preset)
        with self.assertRaises(ValueError):
            self.preview(*timed, "--language", "instrumental")

    def test_f0_and_independent_verification(self):
        n = [69, 0., .3]
        obs = dict(f0_hz=[440]*32, lines=[dict(notes=[[0., .3, 69]], words=[[0., .3, 0]])])
        cues = [dict(start=0., end=1.)]
        def select():
            return lyrics_review.select([n], [], obs, cues, True)[1]
        self.assertEqual(select(), [n])
        obs["f0_hz"] = [220]*32
        self.assertEqual(select(), [])
        obs["f0_hz"] = [440]*32
        obs["lines"] = []
        self.assertEqual(select(), [])
        self.assertEqual(lyrics_review.select([n], [n], obs, [], False)[1], [n])
        self.assertEqual(lyrics_review.select([n], [], obs, [], False)[1], [])

    def test_role_only_no_overlap(self):
        try:
            from symusic import Score, Track, Note
        except ImportError:
            self.skipTest("run in the Cover environment")
        score = Score(480)
        lead, backing = Track(name="melody"), Track(name="vocal_harmony")
        lead.notes.append(Note(0, 480, 60, 80))
        backing.notes.extend([Note(0, 480, 61, 70), Note(480, 480, 62, 75)])
        score.tracks.extend([lead, backing])
        midi = self.root / "multitrack.mid"
        score.dump_midi(str(midi))
        original = midi.read_bytes()
        lyrics_review.write(self.root / "lead-guide.json", dict(notes=[
            dict(midi=61, start=0., dur=.5), dict(midi=62, start=.5, dur=.5)]))
        for report_only in (True, False):
            lyrics_review.write(self.root / "vocal-review.json", dict(report_only=report_only))
            lyrics_review.promote(self.root)
            if report_only:
                self.assertEqual(midi.read_bytes(), original)
        self.assertEqual((self.root / "multitrack-original.mid").read_bytes(), original)
        result = Score(str(midi))
        self.assertEqual([[n.pitch for n in t.notes] for t in result.tracks], [[60, 62], [61]])
        note = result.tracks[0].notes[1]
        self.assertEqual((note.time, note.duration, note.velocity), (480, 480, 75))
        self.assertEqual(lyrics_review.audit(self.root, result)["notes"], 3)


if __name__ == "__main__":
    unittest.main()
