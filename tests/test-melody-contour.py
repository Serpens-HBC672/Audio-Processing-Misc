import importlib.util
import io
import pathlib
import unittest

spec = importlib.util.spec_from_file_location("metric", pathlib.Path(__file__).parents[1] / "tools" / "evaluate-melody-contour.py")
metric = importlib.util.module_from_spec(spec)
spec.loader.exec_module(metric)


class MelodyContourTests(unittest.TestCase):
    def test_strict_octave_and_candidate_distinctions(self):
        notes = metric.candidate_notes([
            dict(start=0.1, dur=0.25, midi=69, vel=0.35),
            dict(start=0.1, dur=0.125, midi=57, vel=0.9),
        ])
        result = metric.evaluate([(0, 0), (0.15, 440), (0.25, 440), (0.4, 440), (0.5, 0)], notes, 0, 0.5)
        self.assertEqual([result[k] for k in ("frames","voiced_reference","strict_hits","chroma_hits","candidate_hits")],
                         [4, 3, 1, 2, 2])
        self.assertEqual(result["overall_accuracy"], 0.5)
        self.assertEqual(result["voicing_false_alarm"], 0)

    def test_no_voiced_metrics_and_note_end_is_excluded(self):
        notes = metric.candidate_notes([dict(start=0, dur=0.25, midi=69, vel=1)])
        result = metric.evaluate([(0, 0), (0.25, 0)], notes, 0, 1)
        self.assertEqual(result["voiced_prediction"], 1)
        self.assertEqual(result["voicing_false_alarm"], 0.5)
        self.assertIsNone(result["raw_pitch_accuracy"])

    def test_bad_reference_rejected(self):
        for value in ("0,440\n0,440", "0,nan", "0,-200", "0,440,1"):
            with self.assertRaises(ValueError):
                metric.read_reference(io.StringIO(value))

    def test_empty_evaluation_and_bad_candidate_rejected(self):
        with self.assertRaises(ValueError):
            metric.evaluate([(0, 0)], [], 1, 2)
        with self.assertRaises(ValueError):
            metric.candidate_notes([dict(start=0, dur=1, midi=128, vel=0.5)])


if __name__ == "__main__":
    unittest.main()
