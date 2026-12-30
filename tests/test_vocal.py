from pathlib import Path
import tempfile
import unittest
from tools import cover_worker, model_presets, vocal_review, vocal_worker


class VocalTests(unittest.TestCase):
    def test_review_is_opt_in(self):
        routes = model_presets.PRESETS
        self.assertEqual(model_presets.stages(routes["vocal-check"], "kernel"), ("game", "rosvot"))
        self.assertEqual(routes["full"].model, "tsumugi-cover")
        self.assertEqual(routes["full-vocal"].model, "tsumugi-vocal")

    def test_report(self):
        a = [dict(start=0., dur=1., midi=69), dict(start=3., dur=1., midi=69)]
        b = [dict(start=0., dur=.5, midi=57), dict(start=.5, dur=.5, midi=69)]
        self.assertFalse(vocal_review.compare(a, a)["flags"])
        report = vocal_review.compare(a, b)
        self.assertEqual(report["counts"]["octave"], 1)
        self.assertEqual(report["counts"]["more_rosvot_attacks"], 1)
        self.assertEqual(report["counts"]["game_only"], 1)
        self.assertEqual(a[0]["midi"], 69)

    def test_ast_rests_clipping_and_offset(self):
        parsed = dict(bpm=120, words=["SP", "a", "·", "AP"], pitches=[60, 69, 69, 70],
                      notes=["e", "q", "q", "q"])
        result = list(vocal_worker.ast_notes(parsed, {"q": 1, "e": .5}, 17, 1))
        self.assertEqual(result, [(17.25, 17.75, 69), (17.75, 18, 69)])

    def test_fusion_requires_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with self.assertRaises(RuntimeError):
                cover_worker.keep_fusion(dict(vocal_melody_source="tsumugi"), root)
            (root / "input_vocals.wav").write_bytes(b"stem")
            (root / "input_vocals.mid").write_bytes(b"before")
            (root / "input_vocals_fused.mid").write_bytes(b"after")
            cover_worker.keep_fusion(dict(stem_dir=tmp, stem_midi_dir=tmp, vocal_melody_source="sheetsage2",
                                          vocal_melody_fusion={"count": 4}), root)
            self.assertEqual((root / "vocals.wav").read_bytes(), b"stem")
            self.assertEqual((root/"stems/input_vocals.mid").read_bytes(), b"before")
            self.assertEqual((root/"stems/input_vocals_fused.mid").read_bytes(), b"after")
            self.assertIn("count", (root / "vocal-fusion.json").read_text())
