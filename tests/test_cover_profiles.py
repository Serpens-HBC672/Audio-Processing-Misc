import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from tools import choose, cover_profiles as cp


class Profiles(unittest.TestCase):
    def test_style_precedence(self):
        self.assertEqual(cp.profiles({})["legacy"]["dynamics"], 1.)
        styles = cp.profiles(dict(compare_styles=["legacy","studio"], fill=0, above=-1.))
        self.assertEqual(styles["studio"]["fill"], 0)
        self.assertEqual(styles["studio"]["above"], -1.)
        for bad in ({"compare_styles":["studio","studio"]},{"temperature":0},{"seed":-1},
                    {"density":float("nan")},{"style":"../take"},{"top_p":1.01}):
            with self.assertRaises(ValueError):
                cp.profiles(bad)

    def test_no_score_dependency(self):
        with patch.object(choose.setup, "acquire") as fetch, patch.object(choose.setup, "runtimes", return_value=("python",{})):
            for preset in ["full","full-vocal","full-lead"]:
                choose.main(["--preset",preset,"--export","wav","--fetch"])
                self.assertNotIn("perf2score",fetch.call_args.args[0])
            choose.main(["--preset","full-lead","--melody-mode","off","--fetch","--export","wav"])
            self.assertEqual(fetch.call_args.args[0],("tsumugi-vocal",))

    def test_reuse_rejects_drift(self):
        with TemporaryDirectory() as tmp:
            root=Path(tmp)
            (root/"source.mid").write_bytes(b"fixture")
            key={"model":"full"}
            hashes={"source.mid":cp.digest(root/"source.mid")}
            cp.write_json(root/"analysis.json", dict(key=key, files=hashes))
            with self.assertRaises(ValueError):
                cp.reuse(root,root/"out",{"model":"full-vocal"},hashes)
            (root/"source.mid").write_bytes(b"changed")
            with self.assertRaises(ValueError):
                cp.reuse(root,root/"out",key,hashes)
