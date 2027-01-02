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
        self.assertGreater(worst, 100000000)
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
