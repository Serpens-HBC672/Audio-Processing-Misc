"""Offline adapter contracts. No ML installation or checkpoints required."""
from contextlib import redirect_stdout
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
import wave
from unittest.mock import patch

from tools import model_fetch, models


class LocalModelTests(unittest.TestCase):
    def test_bad_cached_checkpoint_stops_before_subprocess(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(model_fetch, "HOME", Path(tmp)), \
                patch.object(models.subprocess, "run") as run:
            weight = Path(tmp) / models.MODELS["yourmt3"][0].relative_to(models.HOME)
            weight.parent.mkdir(parents=True)
            weight.write_bytes(b"bad")
            with patch.dict(models.MODELS, {"yourmt3": [weight]}):
                with self.assertRaisesRegex(ValueError, "SHA256 mismatch"):
                    models.execute("yourmt3", Path(tmp), "cpu")
            run.assert_not_called()

    def test_yourmt3_cli_uses_verified_local_weights_and_configured_python(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(models, "check"), \
                patch.object(models, "fetch") as fetch, patch.object(models.subprocess, "run") as run, \
                patch.dict(os.environ, {"PIANO_YOURMT3_PYTHON": "isolated-python"}):
            out = Path(tmp)
            with self.assertRaisesRegex(RuntimeError, "No MIDI"):
                models.execute("yourmt3", out, "cpu")
            fetch.assert_called_once_with("yourmt3", offline=True)
            self.assertEqual(run.call_args.args[0], [
                "isolated-python", "-m", "mt3_infer.cli", "transcribe", out / "input.wav",
                "-m", "yourmt3", "-o", out / "source.mid", "-d", "cpu", "--no-download"])
            self.assertEqual(run.call_args.kwargs["env"]["MT3_CHECKPOINT_DIR"], str(models.HOME))

    def test_all_cover_components_and_score_verified_offline(self):
        for name, expected in (("tsumugi-cover", ["tsumugi", "cover", "sheet"]),
                               ("tsumugi-vocal", ["tsumugi", "cover", "sheet"]),
                               ("perf2score", ["perf2score"])):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as tmp, patch.object(models, "check"), \
                    patch.object(models, "fetch") as fetch, \
                    patch.object(models.subprocess, "run", side_effect=OSError("stop")):
                with wave.open(str(Path(tmp) / "input.wav"), "wb") as pcm:
                    pcm.setparams((2, 2, 44100, 0, "NONE", "not compressed"))
                    pcm.writeframes(bytes(441 * 4))
                with self.assertRaisesRegex(OSError, "stop"):
                    models.execute(name, Path(tmp), "cpu")
                self.assertEqual([c.args[0] for c in fetch.call_args_list], expected)
                self.assertTrue(all(c.kwargs.get("offline") for c in fetch.call_args_list))

    def test_mr_mt3_requires_memory_weights_and_isolated_runtime(self):
        path = models.weights("mr-mt3")[0]
        self.assertIn("prev_context=64_prevaug_frame=3", path.name)
        with patch.object(models, "check"), patch.object(models, "fetch") as fetch, \
                patch.object(models.subprocess, "run") as run, \
                patch.dict(os.environ, {"PIANO_MR_MT3_PYTHON": "mr-python"}), \
                tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            with self.assertRaisesRegex(RuntimeError, "No MIDI"):
                models.execute("mr-mt3", out, "cpu")
            fetch.assert_called_once_with("mr-mt3", offline=True)
            self.assertEqual(run.call_args.args[0], [
                "mr-python", "-I", models.ROOT / "tools/mr_mt3.py", models.HOME / "MR-MT3",
                path, out / "input.wav", out / "source.mid", "cpu"])

    def test_symbolic_input_cannot_pass_as_transcription_probe(self):
        for path in ("a.MID", "a.Midi", "a.json"):
            with self.subTest(path=path), self.assertRaisesRegex(SystemExit, "audio or video"):
                models.inspect_models(path)

    def test_cover_probe_is_opt_in(self):
        for extra in ([], ["tsumugi-cover"]):
            with patch.object(sys, "argv", ["models.py", "list", "test.wav", "piano", *extra]), \
                    redirect_stdout(io.StringIO()), patch.object(models, "check"), \
                    patch.object(models.subprocess, "run") as run:
                run.return_value.returncode = 0
                models.inspect_models("test.wav")
                self.assertEqual(any("tsumugi-cover" in c.args[0] for c in run.call_args_list), bool(extra))


if __name__ == "__main__":
    unittest.main()
