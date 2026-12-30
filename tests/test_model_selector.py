"""Offline contracts for the model selector and weight distribution."""
from contextlib import redirect_stdout
import hashlib
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch, call
from urllib.error import URLError

from tools import choose, model_fetch, model_presets as routes, model_setup as setup, models


class SelectorTests(unittest.TestCase):
    def test_all_routes_have_runnable_backend_names(self):
        for key, route in routes.PRESETS.items():
            with self.subTest(key=key):
                self.assertIn(route.goal, routes.GOALS)
                for name in routes.stages(route, route.score):
                    self.assertIn(name, models.MODELS)
                self.assertTrue(not route.model or route.model != "perf2score")
        self.assertEqual(set(routes.options(symbolic=True)), {"midi", "engrave"})
        self.assertNotIn("quick", routes.options(device="cuda"))
        self.assertNotIn("solo", routes.options(device="cuda"))

    def test_no_download_on_list_or_preview(self):
        out = io.StringIO()
        with patch.object(setup, "acquire") as acquire, patch.object(choose.subprocess, "run") as run, redirect_stdout(out):
            choose.main(["--list", "--goal", "band"])
            choose.main(["a file.mp4", "--preset", "full", "--export", "xml"])
            acquire.assert_not_called()
            run.assert_not_called()
        self.assertIn("YourMT3+", out.getvalue())
        self.assertIn("--model tsumugi-cover", out.getvalue())
        self.assertIn("--score perf2score", out.getvalue())

    def test_guided_selection_and_cancel(self):
        a = choose.parse(["take.wav", "--goal", "band"])
        with patch("builtins.input", side_effect=["0", "2"]):
            self.assertEqual(choose.select(a, True), "memory")
        with patch("builtins.input", return_value="q"), self.assertRaises(SystemExit) as stopped:
            choose.select(a, True)
        self.assertEqual(stopped.exception.code, 0)

    def test_probe_reuses_selector_runtimes(self):
        with patch.object(models, "check"), patch.object(setup, "runtimes", return_value=(
                sys.executable, {"PIANO_GAME_PYTHON": "/custom/python"})), \
                patch.object(sys, "argv", ["models.py", "list", "voice.wav", "piano", "game"]), \
                patch.object(models.subprocess, "run") as run:
            run.return_value.returncode = 0
            models.inspect_models("voice.wav")
            self.assertEqual(run.call_args.kwargs["env"]["PIANO_GAME_PYTHON"], "/custom/python")

    def test_invalid_language_rejected_before_download(self):
        with patch.dict(os.environ, PIANO_GAME_LANGUAGE="invalid"), patch.object(setup, "acquire") as acquire:
            with self.assertRaisesRegex(ValueError, "PIANO_GAME_LANGUAGE"):
                choose.main(["--preset", "game", "--install"])
            acquire.assert_not_called()

    def test_score_input_bypasses_inference(self):
        a = choose.parse(["notes.mid", "--preset", "engrave", "--export", "xml", "-o", "new"])
        args = choose.command(a, routes.PRESETS["engrave"], "perf2score", sys.executable)
        self.assertNotIn("--model", args)
        self.assertNotIn("--playable", args)
        self.assertEqual(args[args.index("--score")+1], "perf2score")

    def test_bad_combinations_fail_before_install(self):
        with patch.object(setup, "acquire") as acquire:
            for args in (["x.mid", "--preset", "band"], ["x.mp4", "--preset", "engrave"],
                         ["--preset", "quick", "--device", "cuda"],
                         ["--preset", "full", "--export", "wav", "--score", "perf2score"], ["--preset", "voice"]):
                with self.assertRaises(ValueError):
                    choose.main([*args, "--install"])
            acquire.assert_not_called()

    def test_full_route_acquires_source_once_before_weights(self):
        events = []
        with patch.object(setup.model_code, "prepare", side_effect=events.append), \
                patch.object(model_fetch, "fetch", side_effect=lambda n, source: events.append((n, source))):
            choose.main(["--preset", "full", "--source", "release", "--fetch"])
        self.assertEqual(events, ["tsumugi", "tsumugi-piano-cover", ("tsumugi", "release"),
                                  ("sheet", "release"), ("cover", "release"), ("perf2score", "release")])

    def test_explicit_interpreter_wins(self):
        with patch.dict(os.environ, {"PIANO_MR_MT3_PYTHON": sys.executable}), \
                patch.object(setup, "install_runtime") as install:
            _, env = setup.runtimes(["mr-mt3"], "cpu", install=True)
            install.assert_not_called()
            self.assertEqual(env["PIANO_MR_MT3_PYTHON"], sys.executable)

    def test_cuda_install_checks_happen_before_download(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(setup, "acquire") as acquire:
            with self.assertRaisesRegex(ValueError, "CUDA"):
                choose.main(["--preset", "instrument", "--install", "--device", "cuda"])
            acquire.assert_not_called()

    def test_env_reuse_and_pdf_are_independent(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(setup, "install_runtime") as install:
            setup.runtimes(["tsumugi-cover", "perf2score"], "cpu", True, True)
            self.assertEqual(install.call_args_list, [call("cover"), call("inference"), call("pdf")])

    def test_no_user_runtime_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(setup, "HOME", Path(tmp)):
            setup.environment_path("inference").parent.parent.mkdir(parents=True)
            with self.assertRaises(ValueError):
                setup.install_runtime("inference")

    def test_real_command_and_preserve_output(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(choose.subprocess, "run") as run:
            path = Path(tmp) / "a file.wav"
            path.touch()
            argv = [str(path), "--preset", "quick", "--run", "--export", "midi,xml"]
            choose.main(argv)
            args = run.call_args.args[0]
            self.assertIn(str(path.resolve()), args)
            self.assertIn("--playable", args)
            self.assertEqual(args[args.index("--model")+1], "basic-pitch")
            with self.assertRaises(ValueError):
                choose.main([*argv, "-o", tmp, "--install"])
            self.assertEqual(run.call_count, 1)


class DistributionTests(unittest.TestCase):
    def test_manifest_and_blackout(self):
        mirror = model_fetch.mirrors()
        self.assertEqual(len(mirror), 11)
        self.assertEqual(len(set(mirror.values())), len(mirror))
        self.assertTrue(all("/resolve/" in url for url in mirror))
        with patch.object(model_fetch.urllib.request, "urlopen") as get:
            with self.assertRaisesRegex(ValueError, "上游"):
                setup.acquire(["pop2piano"], "release")
            get.assert_not_called()

    def test_split_model_reassembles_in_order(self):
        asset = model_fetch.RELEASE + "sheet-backbone.safetensors"
        with tempfile.TemporaryDirectory() as tmp, patch.object(model_fetch.urllib.request, "urlopen",
                side_effect=[io.BytesIO(bytes([i])) for i in range(4)]) as get:
            path = Path(tmp) / "download"
            model_fetch.download(asset, path, hashlib.sha256(bytes(range(4))).hexdigest())
            self.assertEqual(get.call_args_list, [call(asset + ".part" + str(i), timeout=120) for i in range(4)])

    def test_wrong_digest_never_retries_or_publishes(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(model_fetch, "HOME", Path(tmp)), \
                patch.object(model_fetch.urllib.request, "urlopen", return_value=io.BytesIO(b"bad")) as get:
            with self.assertRaisesRegex(ValueError, "SHA256"):
                model_fetch.fetch("tsumugi")
            self.assertEqual(get.call_count, 1)
            self.assertFalse(any(p.is_file() for p in Path(tmp).rglob("*")))

    def test_network_fallback_is_disabled_for_release_only(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(model_fetch, "HOME", Path(tmp)), \
                patch.object(model_fetch, "download", side_effect=URLError("offline")) as get:
            with self.assertRaises(URLError):
                model_fetch.fetch("mr-mt3", source="release")
            self.assertEqual(get.call_count, 1)
            with self.assertRaises(URLError):
                model_fetch.fetch("mr-mt3")
            self.assertEqual(get.call_count, 3)
            self.assertTrue(get.call_args.args[0].startswith("https://huggingface.co/"))
