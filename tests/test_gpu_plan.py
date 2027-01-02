"""No GPU required. Exercise the scheduler against real child processes."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from tools import gpu_plan as gpu, model_setup, choose

CARD = dict(index=0,uuid="GPU-test",free=3255,total=4096,driver="581.80",capability=8.6)
NAMES = ("tsumugi-vocal","game","rosvot","yourmt3","transkun","perf2score")


class Scheduler(unittest.TestCase):
    def setUp(self):
        for ctx in (patch.dict(os.environ,{},clear=True),patch.object(gpu,"inventory",return_value=[CARD]),
                    patch.object(gpu,"wheel",side_effect=lambda c:"cu126" if c else None)):
            ctx.start()
            self.addCleanup(ctx.stop)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def test_laptop(self):
        p = gpu.plan(NAMES,"auto","")
        self.assertEqual({s for s,t in p["targets"].items() if t=="cpu"},{"sheetsage2","cover","transkun"})
        self.assertEqual(gpu.plan(NAMES,"cuda","")["targets"]["transkun"],"cpu")
        self.assertEqual(gpu.plan(NAMES,"auto","tsumugi=cpu")["targets"]["tsumugi"],"cpu")
        for bad in ("game=cpu,game=cuda","unknown=cuda","transkun=cuda","cover=no"):
            with self.assertRaises(ValueError):
                gpu.plan(NAMES,"auto",bad)
        os.environ["CUDA_VISIBLE_DEVICES"] = ""
        self.assertIsNone(gpu.plan(NAMES,"auto",""))
        with self.assertRaises(ValueError):
            gpu.plan(NAMES,"cuda","")

    def test_manual_cpu_map(self):
        plan = gpu.plan(NAMES,"cpu","sheetsage2=cpu")
        self.assertEqual(set(plan["targets"].values()),{"cpu"})
        self.assertIsNone(gpu.plan(NAMES,"cpu",""))
        with self.assertRaises(ValueError):
            choose.main(["--preset","full-lead","--device-map","game=cpu"])

    def test_worker_retry(self):
        plan = gpu.plan(NAMES,"auto","")
        def command(device):
            return [sys.executable,"-c", "import os,sys; print('CUDA out of memory',file=sys.stderr);sys.exit(1)"
                    if device=="cuda" else "import os; assert os.environ['CUDA_VISIBLE_DEVICES']=='-1' and os.environ['PIANO_STAGE_DEVICE']=='cpu'"]
        seen = []
        self.assertEqual(gpu.launch("game",self.root,plan,dict(os.environ),command,None,
                                    cleanup=lambda:seen.append(True)),"cpu")
        self.assertEqual(seen,[True])
        events = [json.loads(row) for row in (self.root/"device-events.jsonl").read_text().splitlines()]
        self.assertEqual([e["device"] for e in events],["cuda","cpu"])
        self.assertTrue(events[0]["retry_cpu"])
        with self.assertRaises(subprocess.CalledProcessError):
            gpu.launch("game",self.root,plan,dict(os.environ),
                       lambda d:[sys.executable,"-c","raise ValueError('bad input')"],None)
        plan["strict"] = ["game"]
        with self.assertRaises(subprocess.CalledProcessError):
            gpu.launch("game",self.root,plan,dict(os.environ),command,None)

    def test_memory_pressure_before_launch(self):
        plan = gpu.plan(NAMES,"auto","")
        with patch.object(gpu,"inventory",return_value=[dict(CARD,free=320)]):
            result = gpu.launch("tsumugi",self.root,plan,dict(os.environ),
                                lambda d:[sys.executable,"-c","pass"],None)
        self.assertEqual(result,"cpu")

    def test_runtime_selection(self):
        plan = gpu.plan(NAMES,"auto","")
        with patch.object(model_setup,"HOME",self.root), patch.object(model_setup,"install_runtime") as install, patch.object(gpu,"probe"):
            model_setup.scheduled_runtimes(NAMES,plan,True,False)
        builds = {c.args[0]:c.kwargs["build"] for c in install.call_args_list}
        self.assertEqual(builds["transkun"],"cpu")
        self.assertEqual(builds["cover"],"cu126")
        self.assertEqual(builds["game"],"cu126")
        self.assertEqual(len(builds),install.call_count)

    def test_checkpoint(self):
        prior = self.root / "prior"
        prior.mkdir()
        cache = gpu.stage_cache
        cache.begin(prior, {"pcm":"abcd"}, None)
        (prior/"sheet-vocal.json").write_text("[1,2]")
        cache.complete(prior,"vocal-sheet","cpu")
        with self.assertRaises(ValueError):
            cache.begin(self.root,{"pcm":"changed"},prior)
        cache.begin(self.root,{"pcm":"abcd"},prior)
        self.assertEqual(cache.restore(self.root,"vocal-sheet",prior),"cpu")
        self.assertEqual((self.root/"sheet-vocal.json").read_text(),"[1,2]")
        (prior/"sheet-vocal.json").write_text("corrupt")
        with self.assertRaisesRegex(ValueError,"Corrupt"):
            cache.restore(self.root,"vocal-sheet",prior)

    def test_legacy_override(self):
        plan = gpu.plan(NAMES,"auto","")
        with patch.dict(os.environ,{"PIANO_TSUMUGI_PYTHON":sys.executable}), \
                patch.object(model_setup,"HOME",self.root), patch.object(gpu,"probe"):
            _, env = model_setup.scheduled_runtimes(NAMES,plan,False,False)
        self.assertEqual(env["PIANO_SHEETSAGE2_PYTHON"],sys.executable)


class Drivers(unittest.TestCase):
    def test_supported_wheels(self):
        with patch.object(gpu.sys,"platform","win32"), patch.object(gpu.platform,"machine",return_value="AMD64"):
            self.assertEqual(gpu.wheel(CARD),"cu126")
            self.assertEqual(gpu.wheel(dict(CARD,capability=12.0)),"cu128")
            self.assertIsNone(gpu.wheel(dict(CARD,driver="516.01")))
            self.assertIsNone(gpu.wheel(None))

    def test_inventory(self):
        output = "0, GPU-test, RTX 3050, 4096, 3255, 581.80, 8.6\n"
        with patch.object(subprocess,"check_output",return_value=output):
            self.assertEqual(gpu.inventory(),[dict(CARD,name="RTX 3050")])
        with patch.object(subprocess,"check_output",side_effect=FileNotFoundError):
            self.assertEqual(gpu.inventory(),[])
