import sys
import unittest
from itertools import islice
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"tools"))
from studio_video import FALL, SPECTRUM, keys, movie


class TestMovieRoll(unittest.TestCase):
    w, h, strike = 960, 540, round(540*.815)
    keyboard = dict(keys(w))

    def frame(self, events, particles=False, index=0):
        data = next(islice(movie(events, index+1, 30, self.h, particles), index, None))
        return Image.frombytes("RGB", (self.w, self.h), data)

    def test_adjacent_black_key_stays_on_top(self):
        ebony = (.3, .9, 61, .8, SPECTRUM[1])
        ivory = (.31, .9, 60, .8, SPECTRUM[0])
        # Compare the shared columns, not the non-overlapping centers.
        left = self.keyboard[61][0] + 1
        right = self.keyboard[60][1]
        self.assertLess(left, right)
        overlap = (left, 210, right, 330)
        top = self.frame([ebony]).crop(overlap)
        self.assertNotEqual(top.tobytes(), self.frame([ivory]).crop(overlap).tobytes())
        self.assertEqual(top.tobytes(), self.frame([ebony, ivory]).crop(overlap).tobytes())

    def test_repeated_attack_has_two_rows_of_clearance(self):
        notes = [(.20, .50, 60, .8, SPECTRUM[0]), (.50, .80, 60, .8, SPECTRUM[0])]
        x1, x2, _ = self.keyboard[60]
        x = (x1+x2)//2
        y = round(self.strike*(1-.50/FALL))
        idle, roll = self.frame([]), self.frame(notes)
        self.assertEqual([idle.getpixel((x, j)) == roll.getpixel((x, j))
                          for j in range(y-3, y+1)], [False, True, True, False])
        at_attack = self.frame(notes, index=15)
        self.assertNotEqual(at_attack.getpixel((x, self.strike+8)),
                            idle.getpixel((x, self.strike+8)))

    def test_particles_have_a_fading_halo_and_expire(self):
        notes = [(0, .04, 60, 1, SPECTRUM[0])]
        plain = self.frame(notes, index=6)
        lit = self.frame(notes, particles=True, index=6)
        x1, x2, _ = self.keyboard[60]
        x = round((x1+x2)/2)
        age = .2/.48
        y = round(self.strike-4-self.h*.098*age*(1.6-age))
        def lift(dx):
            return lit.getpixel((x+dx, y))[0] - plain.getpixel((x+dx, y))[0]
        self.assertGreater(lift(0), lift(3))
        self.assertGreater(lift(3), 0)
        self.assertLess(lit.getpixel((x, y))[0], 255)
        self.assertEqual(self.frame(notes, True, 15).tobytes(), self.frame([]).tobytes())


if __name__ == "__main__":
    unittest.main()
