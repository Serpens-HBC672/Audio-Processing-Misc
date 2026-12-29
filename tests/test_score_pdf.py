"""Offline contracts for the PDF path. No ML packages or engraver needed."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

from tools import engraving, musescore, score_pdf

SAMPLE = Path("tests/assets/XML/ChoQMay-Anata-no-Koibito-ni-Naritai-Full.musicxml")


class ScoreTests(unittest.TestCase):
    def test_sample_semantics(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "test.musicxml"
            original = ET.parse(SAMPLE)
            engraving.prepare(SAMPLE, target)
            score = ET.parse(target)
            self.assertEqual(len(score.findall(".//harmony")), 221)
            self.assertEqual(len(score.findall(".//note/pitch")), 2294)
            self.assertEqual(len(score.findall(".//degree")), 31)
            self.assertEqual(len(score.findall(".//octave-shift[@type='stop']")), 2)
            for old, new in zip(original.findall(".//measure"), score.findall(".//measure"), strict=True):
                self.assertEqual(engraving.events(old), engraving.events(new))
            seventh = score.findall(".//measure")[6]
            self.assertFalse(seventh.findall("note/voice[.='6']"))
            self.assertEqual(len(seventh.findall("note/chord")), 4)
            engraving.prepare(SAMPLE, target, studio=False)
            self.assertFalse(ET.parse(target).findall(".//degree"))
            self.assertEqual(score.findall(".//credit-words")[-1].text, "チョーキューメイ\u200b")
            self.assertEqual(ET.parse(target).findall(".//credit-words")[-1].text, "チョーキューメイ")
            engraving.prepare(SAMPLE, target, literal=True)
            self.assertEqual(len(ET.parse(target).findall(".//note/rest")), 609)

    def test_do_not_merge_independent_rhythm_or_articulations(self):
        for change in ("accent", "length"):
            m = ET.parse(SAMPLE).findall(".//measure")[6]
            n = next(n for n in m.findall("note") if n.findtext("voice") == "6" and n.find("pitch") is not None)
            if change == "accent":
                ET.SubElement(n, "notations")
            else:
                n.find("duration").text = "1"
            raw = ET.tostring(m)
            self.assertFalse(engraving.simplify_lower_staff(m))
            self.assertEqual(raw, ET.tostring(m))

    def test_existing_degrees_unchanged(self):
        root = ET.fromstring('<harmony><kind text="m7(11)">minor-seventh</kind><degree/></harmony>')
        self.assertEqual(engraving.degrees(root), 0)

    def test_atomic_print_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as folder:
            pdf = Path(folder) / "hello world.pdf"
            cmd = [str(SAMPLE), "-o", str(pdf)]
            with patch.object(musescore, "locate", return_value="fake"), patch.object(musescore, "export") as run:
                with self.assertRaises(ValueError):
                    score_pdf.main(cmd)
                self.assertFalse(pdf.exists())
                pdf.write_bytes(b"unchanged")
                with self.assertRaises(ValueError):
                    score_pdf.main(cmd)
                self.assertEqual(pdf.read_bytes(), b"unchanged")
                self.assertEqual(run.call_count, 1)

    def test_bad_executable_and_digest_are_fatal(self):
        with self.assertRaises(ValueError):
            musescore.locate("relative/path")
        with self.assertRaises(ValueError):
            musescore.verify(SAMPLE, "0" * 64)
