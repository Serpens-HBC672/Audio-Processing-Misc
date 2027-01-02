"""Offline reproductions of Windows device selection and Cover pickup failures."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from tools import cover_midi, gpu_plan as gpu, vocal_worker


class DeviceTests(unittest.TestCase):
    def test_cpu_beats_cuda_availability(self):
        cuda = Mock()
        torch = SimpleNamespace(cuda=cuda)
        cuda.is_available.return_value = True
        cuda.device_count.return_value = 0
        self.assertFalse(vocal_worker.cuda_ready(torch, "cpu"))
        self.assertEqual(cover_midi.select_device(torch, "cpu"), "cpu")
        cuda.is_available.assert_not_called()
        self.assertFalse(vocal_worker.cuda_ready(torch, "auto"))
        self.assertEqual(cover_midi.select_device(torch, None), "cpu")
        with self.assertRaisesRegex(RuntimeError, "CUDA unavailable"):
            cover_midi.select_device(torch, "cuda")
        cuda.device_count.return_value = 1
        self.assertEqual(cover_midi.select_device(torch, "cuda"), "cuda")
        with patch.dict(os.environ, PIANO_STAGE_DEVICE="cpu"):
            self.assertFalse(vocal_worker.cuda_ready(torch, "auto"))

    def test_onnx_only(self):
        with patch.object(gpu.subprocess, "run") as run:
            gpu.probe(sys.executable, {"uuid":"GPU-test"}, game=True)
        code = run.call_args.args[0][-1]
        ort = SimpleNamespace(get_available_providers=lambda:["CUDAExecutionProvider"])
        with patch.dict(sys.modules, {"torch":None, "onnxruntime":ort}):
            exec(code, {})
            ort.get_available_providers = lambda:["CPUExecutionProvider"]
            with self.assertRaisesRegex(AssertionError, "onnxruntime-gpu"):
                exec(code, {})

    def test_rmvpe_preflight(self):
        card = dict(uuid="GPU-test", free=2105, total=4096, index=0)
        with patch.object(gpu, "inventory", return_value=[card]), patch.object(gpu,"selected",return_value=card), \
             patch.object(gpu, "wheel", return_value="cu126"), tempfile.TemporaryDirectory() as temp:
            p = gpu.plan(["lyrics"], "auto", "")
            self.assertEqual(p["targets"]["lyrics"],"cuda")
            self.assertEqual(gpu.plan(["lyrics","stars"], "auto", "")["targets"]["lyrics"],"cpu")
            def run():
                return gpu.launch("lyrics", Path(temp), p, os.environ,
                    lambda dev:[sys.executable, "-c", "import os; assert os.environ['PIANO_STAGE_DEVICE']=="+repr(dev)],None)
            self.assertEqual(run(),"cuda")
            card["free"] = 1000
            self.assertEqual(run(),"cpu")


class PickupTests(unittest.TestCase):
    def setUp(self):
        from symusic import Score, Track, Note, ControlChange
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dest = Path(tmp.name) / "source.mid"
        self.score = Score(960, ttype="second")
        self.score.tracks.append(Track(ttype="second"))
        self.track = self.score.tracks[0]
        self.track.notes.append(Note(.1,.2,69,80,ttype="second"))
        self.cc = lambda t,v: ControlChange(t,64,v,ttype="second")

    def test_pickup_round_trip_and_node(self):
        from symusic import Score
        self.track.controls.extend([self.cc(-.005,127),self.cc(1.33,0)])
        broken = self.dest.with_name("repro.mid")
        self.score.dump_midi(str(broken))
        worst = max(c.time for c in Score(str(broken)).tracks[0].controls)
        print("Negative pickup, unpatched maximum tick", worst)
        # symusic 0.6.0 wraps on Windows but may discard the pre-roll on Linux.
        # The portable assertion is the repaired control timeline below.
        stats = cover_midi.export(self.score,self.dest)
        self.assertEqual(stats["early_controls"],1)
        read = Score(str(self.dest)).to("second")
        self.assertEqual([c.value for c in read.tracks[0].controls],[127,0])
        self.assertEqual(read.tracks[0].controls[0].time,0)
        self.assertAlmostEqual(read.tracks[0].controls[1].time,1.33,places=3)
        subprocess.run(["node","tools/prepare.mjs",self.dest,self.dest.parent,"false","false"],check=True)
        data = json.loads((self.dest.parent/"piano.json").read_text())
        self.assertEqual(len(data["notes"]),1)
        self.assertEqual([c["value"] for c in data["controls"]],[127,0])

    def test_crossing_note_and_latest_pedal_state(self):
        from symusic import Note, Score
        self.track.notes.append(Note(-.1,.15,57,70,ttype="second"))
        self.track.controls.extend([self.cc(-.5,127),self.cc(-.4,0),self.cc(0,127),self.cc(.25,0)])
        stats = cover_midi.export(self.score,self.dest)
        self.assertEqual(stats["coalesced"],2)
        read = Score(str(self.dest)).to("second")
        self.assertEqual([c.value for c in read.tracks[0].controls],[127,0])
        self.assertAlmostEqual(read.tracks[0].notes[0].end,.05,places=3)

    def test_invalid_time_does_not_publish(self):
        self.dest.write_bytes(b"prior")
        self.track.controls.append(self.cc(602,127))
        with self.assertRaisesRegex(ValueError, "CC64"):
            cover_midi.export(self.score,self.dest)
        self.assertEqual(self.dest.read_bytes(),b"prior")


class ResumeTests(unittest.TestCase):
    """Exercise the real stage launcher, replacing only the expensive commands."""

    def setUp(self):
        import wave
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        with wave.open(str(self.root/"input.wav"), "wb") as f:
            f.setparams((2, 2, 44100, 0, "NONE", "NONE"))
            f.writeframes(bytes(400))
        self.ran = []
        self.real_launch = gpu.launch
        self.fail = None

    def fake_worker(self, stage, folder, policy, env, command, cwd, **kw):
        def execute(device):
            self.ran.append(stage)
            if stage == self.fail:
                raise RuntimeError("simulated interruption")
            outputs = {
                "vocal-sheet":{"sheet-vocal.json":"{}"},
                "tsumugi":{"multitrack.mid":"original", "vocals.wav":"stem",
                           "stems/a_vocals.mid":"midi", "vocal-fusion.json":"{}"},
                "lyrics":{"lyrics-observations.json":'{"lines":[],"f0_hz":[]}'},
                "features":{"cover/input.sheetsage.json":"{}", "cover/input.frames.npy":"frames"},
                "audio-cover":{"multitrack.mid":"modified", "vocal-reference.mid":"midi",
                               "source.mid":"cover worker output", "cover/multitrack_0.mid":"copy",
                               "analysis.json":"{}", "fidelity-guide.json":"{}",
                               "run.json":'{"seconds":{"load":47}}'},
            }
            if stage in ("game", "rosvot"):
                self.assertIn("PIANO_AUDIO_EXPERIMENT", env)
                self.assertEqual(command(device)[7], device)
                files = {stage+"/piano.json":'{"notes":[]}',stage+"/raw-notes.json":"[]",
                         stage+"/source.mid":"notes"}
            else:
                files = outputs[stage]
            for name, data in files.items():
                path = folder / name
                path.parent.mkdir(exist_ok=True)
                if path.suffix == ".mid" and data in ("notes","cover worker output"):
                    from symusic import Score, Track, Note
                    fixture = Score(480)
                    fixture.tracks.append(Track(name="fixture"))
                    fixture.tracks[0].notes.append(Note(0,240,69,72))
                    fixture.dump_midi(str(path))
                else:
                    path.write_text(data)
            return [sys.executable, "-c", "import os; assert os.environ['CUDA_VISIBLE_DEVICES']=='-1'"]
        return self.real_launch(stage, folder, policy, env, execute, None, **kw)

    def attempt(self, name, previous=None, steps=8):
        from tools import models
        folder = self.root/name
        folder.mkdir()
        (folder/"input.wav").write_bytes((self.root/"input.wav").read_bytes())
        plan = gpu.plan(("game","rosvot","lyrics"), "cpu","cover=cpu")
        if previous:
            plan["resume"] = str(self.root/previous)
        cfg = dict(audio=True, rosvot=True, stars=False, path=None, language="ja",
                   game=dict(steps=steps),report_only=False)
        with patch.dict(os.environ, {gpu.PLAN:json.dumps(plan),"PIANO_CLI":sys.executable}), \
             patch.object(models,"check"), patch.object(models,"fetch"), \
             patch.object(gpu,"launch",side_effect=self.fake_worker), \
             patch.object(subprocess,"check_output",return_value=b'{"notes":[]}'):
            models.execute("tsumugi-vocal", folder, "auto",
                           options=dict(review=True,style="fidelity",lyrics_config=json.dumps(cfg)))
        return folder

    def test_from_rosvot_failure_through_export_retry(self):
        self.fail = "rosvot"
        with self.assertRaisesRegex(RuntimeError, "simulated"):
            self.attempt("first")
        self.assertEqual(self.ran, ["vocal-sheet","tsumugi","lyrics","game","rosvot"])
        self.fail = None
        self.ran.clear()
        done = self.attempt("second","first")
        self.assertEqual(self.ran, ["rosvot","features","audio-cover"])
        self.assertEqual((done/"multitrack-original.mid").read_text(),"original")
        self.assertEqual((done/"multitrack.mid").read_text(),"modified")
        (done/"run.json").write_text("interrupted during export")
        self.ran.clear()
        replay = self.attempt("third","second")
        self.assertEqual(self.ran, [])
        self.assertTrue(json.loads((replay/"run.json").read_text())["restored_cover"])
        self.assertEqual((replay/"source.mid").read_bytes(), (done/"source.mid").read_bytes())
        self.assertEqual((replay/"multitrack-original.mid").read_text(), "original")
        self.assertEqual((replay/"multitrack.mid").read_text(), "modified")
        self.assertEqual((done/"run.json").read_text(),"interrupted during export")
        with self.assertRaisesRegex(ValueError, "mismatch"):
            self.attempt("fourth","third",steps=16)
        (replay/"rosvot/raw-notes.json").write_text("tampered")
        with self.assertRaisesRegex(ValueError, "Corrupt rosvot"):
            self.attempt("fifth","third")

    def test_cpu_selector_enables_checkpoints_without_gpu(self):
        from tools import choose, model_setup
        prev = self.root/"prior"
        prev.mkdir()
        (prev/"stages.json").write_text("{}")
        with patch.object(model_setup,"required_files",return_value=[]), \
             patch.object(subprocess,"run") as worker:
            for args in ([],["--resume-stages",str(prev)]):
                choose.main([str(self.root/"input.wav"), "--device","cpu","--run",
                             "--preset","audio-fidelity","--export","midi",*args])
                plan = json.loads(worker.call_args.kwargs["env"][gpu.PLAN])
                self.assertEqual(set(plan["targets"].values()), {"cpu"})
                self.assertEqual(plan.get("resume"),str(prev.resolve()) if args else None)
