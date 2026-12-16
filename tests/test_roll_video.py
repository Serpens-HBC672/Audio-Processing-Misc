import io
import math
import sys
import wave

import numpy as np
import unittest
from itertools import islice
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"tools"))
from studio_video import RATE, synth, FALL, keys, movie


class TestMoviePiano(unittest.TestCase):
    def sound(self, events, seconds):
        buffer = io.BytesIO()
        synth(events, round(RATE*seconds), buffer)
        buffer.seek(0)
        with wave.open(buffer) as wav:
            self.assertEqual((wav.getnchannels(), wav.getframerate()), (2, RATE))
            return np.frombuffer(wav.readframes(wav.getnframes()), "<i2").reshape(-1, 2).astype(float)

    def test_keyboard_tuning_and_stereo(self):
        for p in range(21, 109):
            with self.subTest(key=p):
                x = self.sound([(0, .5, p, .8, "")], .5)
                spectrum = np.abs(np.fft.rfft(x.mean(axis=1)*np.hanning(len(x))))
                peak_hz = np.argmax(spectrum)*RATE/len(x)
                self.assertAlmostEqual(peak_hz, 440*2**((p-69)/12), delta=1.1)
                if p < 60:
                    self.assertGreater(np.linalg.norm(x[:, 0]), np.linalg.norm(x[:, 1]))
                elif p > 69:
                    self.assertGreater(np.linalg.norm(x[:, 1]), np.linalg.norm(x[:, 0]))

    def test_bass_audibility_and_tail(self):
        def rms(x):
            return math.sqrt(np.mean(x*x))
        decay, release = [], []
        for key in (21, 36, 69, 108):
            x = self.sound([(0, 1., key, 1, "")], 1.5).mean(axis=1)
            if key <= 36:
                clip = x[:RATE//3]
                power = np.abs(np.fft.rfft(clip*np.hanning(len(clip))))**2
                freq = np.fft.rfftfreq(len(clip), 1/RATE)
                self.assertGreater(power[freq>100].sum()/power.sum(), .06)
            decay.append(rms(x[3*RATE//4:RATE])/rms(x[:RATE//4]))
            release.append(rms(x[RATE+RATE//10:RATE+RATE//5])/rms(x[RATE-RATE//10:RATE]))
            self.assertEqual(rms(x[-RATE//25:]), 0)
        self.assertGreater(decay[0], 2*decay[-1])
        self.assertGreater(release[0], 2*release[-1])

    def test_dense_deterministic_output_and_silence(self):
        chord = [(.05, .13, p, 1, "") for p in range(21, 109)] * 3
        x = self.sound(chord, .70)
        self.assertEqual(np.count_nonzero(x[:round(.05*RATE)]), 0)
        self.assertGreater(np.max(np.abs(x)), 10000)
        self.assertLess(np.max(np.abs(x)), 30000)
        self.assertTrue(np.array_equal(x, self.sound(chord, .70)))


class TestMovieRoll(unittest.TestCase):
    w, h, strike = 960, 540, 587*540/720
    keyboard = dict(keys(w))

    def frame(self, events, particles=False, index=0):
        data = next(islice(movie(events, index+1, 30, self.h, particles), index, None))
        return Image.frombytes("RGB", (self.w, self.h), data)

    def test_adjacent_black_key_stays_on_top(self):
        ebony = (.3, .9, 61, .8, "")
        ivory = (.31, .9, 60, .8, "")
        # Compare the shared columns, not the non-overlapping centers.
        left = self.keyboard[61][0] + 1
        right = self.keyboard[60][1]
        self.assertLess(left, right)
        overlap = (left, 210, right, 330)
        top = self.frame([ebony]).crop(overlap)
        self.assertNotEqual(top.tobytes(), self.frame([ivory]).crop(overlap).tobytes())
        self.assertEqual(top.tobytes(), self.frame([ebony, ivory]).crop(overlap).tobytes())

    def test_repeated_attack_has_two_rows_of_clearance(self):
        notes = [(.20, .50, 60, .8, ""), (.50, .80, 60, .8, "")]
        x1, x2, _ = self.keyboard[60]
        x = (x1+x2)//2
        y = round(self.strike*(1-.50/FALL))
        idle, roll = self.frame([]), self.frame(notes)
        self.assertEqual([idle.getpixel((x, j)) == roll.getpixel((x, j))
                          for j in range(y-3, y+1)], [False, True, True, False])
        at_attack = self.frame(notes, index=15)
        self.assertNotEqual(at_attack.getpixel((x, round(self.strike)+8)),
                            idle.getpixel((x, round(self.strike)+8)))

    def test_particles_have_a_fading_halo_and_expire(self):
        notes = [(0, .04, 60, 1, "")]
        plain = self.frame(notes, index=6)
        lit = self.frame(notes, particles=True, index=6)
        x1, x2, _ = self.keyboard[60]
        x = round((x1+x2)/2)
        # The shared scene uses a time-seeded plume + asymmetric sparks, not
        # the old PIL center sprite. Measure transient energy over the plume.
        def energy(frame):
            diff = np.asarray(frame, float) - np.asarray(plain, float)
            return np.maximum(0, diff[:round(self.strike)-3, x-65:x+65, 0])
        halo = energy(lit)
        self.assertGreater(halo.sum(), energy(self.frame(notes, True, 12)).sum())
        self.assertGreater(halo[:, 55:75].mean(), halo[:, :20].mean())
        self.assertGreater(np.count_nonzero((halo > 0) & (halo < 100)), 100)
        self.assertLess(lit.getpixel((x, round(self.strike)-16))[0], 255)
        self.assertEqual(self.frame(notes, True, 21).tobytes(), self.frame([]).tobytes())


if __name__ == "__main__":
    unittest.main()
