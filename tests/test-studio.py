from contextlib import closing, contextmanager
import errno
import http.client
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"tools"))
from studio import read_movie, Studio, ThreadingHTTPServer, _decimal
from studio_process import child
from studio_video import _feed_encoder, checked, keys, movie, render
from PIL import Image


@contextmanager
def failed_encoder(*args, **kwargs):
    class ClosedPipe(io.BytesIO):
        def write(self, data):
            raise BrokenPipeError()

    class Encoder:
        stdin = ClosedPipe()
        stderr = io.BytesIO(b"private-path" + b"x"*6000 + b"encoder error")

        def wait(self, timeout):
            return 1

    yield Encoder()


class TestStudio(unittest.TestCase):
    def setUp(self):
        self.input = dict(fps=30, height=540, notes=[dict(start=9, dur=.5, midi=60, vel=.7)])

    def test_movie_pcm(self):
        import wave
        data = dict(self.input, instrument="sample", card=dict(style="corner", title="钢琴曲"))
        header = json.dumps(data).encode()+b"\n"
        pcm = bytes.fromhex("0123abcd")*(91*1470)
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            body = header+pcm
            settings, audio = read_movie(io.BytesIO(body), len(body), directory)
            self.assertEqual(settings, data)
            with wave.open(str(audio)) as reader:
                self.assertEqual(reader.getparams()[:3], (2, 2, 44100))
                self.assertEqual(reader.readframes(reader.getnframes()), pcm)
            for broken in (header, body[:-1], body+b"x"*8000):
                with self.assertRaises(ValueError):
                    read_movie(io.BytesIO(broken), len(broken), directory)
            with self.assertRaises(ValueError):
                render(data, directory)  # never substitute synth for a missing sample mix
            with self.assertRaises(ValueError):
                checked(dict(data, card={"style":"banner", "artist":"x"*81}))

    def test_clock(self):
        events, count, fps, height = checked(self.input)
        self.assertAlmostEqual(events[0][0], 1.84)
        self.assertEqual(count, 91)
        self.assertEqual(len(dict(keys(960))), 88)
        frames = list(movie(events, 2, fps, height, False))
        self.assertEqual(frames[0], frames[1], "first frames must precede falling note")
        self.assertEqual(len(frames[0]), 960*540*3)

    def test_roll_surface_changes_only_when_note_is_visible(self):
        events, _, fps, height = checked(self.input)
        frames = list(movie(events, 58, fps, height, False))
        width = 960
        idle, falling, sounding = (Image.frombytes("RGB", (width, height), frames[i]) for i in [0, 37, 57])
        strike = round(height * .815)
        x0, x1, _ = dict(keys(width))[60]
        mid = (x0+x1)//2
        self.assertNotEqual(idle.getpixel((3, 1)), idle.getpixel((3, strike-2)))
        self.assertEqual(idle.getpixel((3, strike-1)), (187, 223, 243))
        self.assertEqual(idle.getpixel((mid, strike+20)), falling.getpixel((mid, strike+20)))
        self.assertNotEqual(idle.getpixel((mid, strike+20)), sounding.getpixel((mid, strike+20)))
        self.assertNotEqual(idle.crop((x0,0,x1,strike)).tobytes(),
                            falling.crop((x0,0,x1,strike)).tobytes())

    def test_invalid_input(self):
        for change in (dict(fps=29), dict(height=2000), dict(notes=[]),
                       dict(notes=[dict(start=0, dur=2, midi=18, vel=.9)]),
                       dict(notes=[dict(start=0, dur=float('nan'), midi=60, vel=.4)])):
            with self.assertRaises(ValueError):
                checked({**self.input, **change})

    def test_decimal_fields(self):
        self.assertTrue(_decimal("600", 3))
        for field in ("", "-1", "²", "５", "1.5", "1000"):
            self.assertFalse(_decimal(field, 3))

    def test_encoder_pipe_reports_bounded_diagnostic(self):
        with tempfile.TemporaryDirectory() as tmp, patch("studio_video.child", failed_encoder):
            with self.assertRaises(RuntimeError) as error:
                render(self.input, Path(tmp))
        self.assertIsInstance(error.exception.__cause__, BrokenPipeError)
        self.assertTrue(str(error.exception).endswith("encoder error"))
        self.assertNotIn("private-path", str(error.exception))
        self.assertLess(len(str(error.exception)), 4200)

    def test_windows_encoder_pipe_einval_at_write_or_close(self):
        for phase in ('write', 'close'):
            class WinPipe(io.BytesIO):
                def write(self, data):
                    if phase == 'write':
                        raise OSError(errno.EINVAL, "closed")
                    return super().write(data)

                def close(self):
                    super().close()
                    if phase == 'close':
                        raise OSError(errno.EINVAL, "closed")

            @contextmanager
            def encoder(args, **kwargs):
                with failed_encoder() as proc:
                    if args[0] == 'node':
                        proc.stdin = WinPipe()
                    yield proc
                    self.assertTrue(proc.stdin.closed)

            with self.subTest(phase=phase), tempfile.TemporaryDirectory() as tmp, \
                 patch("studio_video.child", encoder):
                with self.assertRaisesRegex(RuntimeError, "encoder error$") as error:
                    render(self.input, Path(tmp))
                self.assertEqual(error.exception.__cause__.errno, errno.EINVAL)
                self.assertNotIn("private-path", str(error.exception))

    def test_generator_einval_is_not_a_broken_pipe(self):
        def frames():
            yield b"frame"
            raise OSError(errno.EINVAL, "generator")
        pipe = io.BytesIO()
        with self.assertRaisesRegex(OSError, "generator"):
            _feed_encoder(pipe, frames())
        self.assertTrue(pipe.closed)

    def test_encoder_timeout_or_cancel_during_blocked_write(self):
        # Use a real child that never consumes stdin; the first frame exceeds
        # pipe capacity. The watchdog must work before proc.wait() is reached.
        stalled = [sys.executable, "-c",
                   "import sys,time;print('stalled',file=sys.stderr,flush=True);time.sleep(15)"]
        for cancel in (False, True):
            started = threading.Event()
            children = []

            @contextmanager
            def encoder(args, **kwargs):
                self.assertEqual(kwargs['timeout'], .8)
                with child(stalled if args[0] == "ffmpeg" else args, **kwargs) as proc:
                    children.append(proc)
                    started.set()
                    yield proc

            failure = ConnectionAbortedError if cancel else subprocess.TimeoutExpired
            with self.subTest(cancel=cancel), tempfile.TemporaryDirectory() as tmp, \
                 patch("studio_video.child", encoder), patch("studio_video.ENCODE_TIMEOUT", .8):
                with self.assertRaises(failure) as result:
                    render(self.input, Path(tmp), cancelled=started.is_set if cancel else None)
                if not cancel:
                    self.assertIn(b"stalled", result.exception.stderr)
                self.assertEqual(len(children), 2)
                for proc in children:
                    self.assertIsNotNone(proc.poll())
                    self.assertTrue(proc.stdin.closed)
                    self.assertTrue(proc.stderr.closed)

    def test_cancel_reaps_child(self):
        with self.assertRaises(ConnectionAbortedError):
            with child([sys.executable, "-c", "import time;time.sleep(8)"],
                       cancelled=lambda: True) as proc:
                proc.wait(timeout=4)
        self.assertIsNotNone(proc.poll())

    def test_cancel_synthesis(self):
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(ConnectionAbortedError):
            render(self.input, Path(tmp), cancelled=lambda: True)

    def test_local_only(self):
        with ThreadingHTTPServer(("127.0.0.1",0),Studio) as srv:
            srv.host = "127.0.0.1:"+str(srv.server_port)
            srv.job, srv.vocals, srv.assets = threading.Lock(), None, {}
            run = threading.Thread(target=srv.serve_forever)
            run.start()
            try:
                def call(verb, path, headers=None, body=b"{}"):
                    with closing(http.client.HTTPConnection("127.0.0.1", srv.server_port)) as con:
                        con.request(verb, path, body=body, headers=headers or {})
                        response = con.getresponse()
                        self.assertIn("default-src 'none'", response.getheader("Content-Security-Policy", ""))
                        return response.status
                headers = {"Origin":"http://"+srv.host, "X-Piano-Studio":"1", "Content-Type":"application/json"}
                self.assertEqual(call("GET","/api/studio"), 200)
                self.assertEqual(call("GET","/api/studio",{"Host":"example.com"}), 403)
                self.assertEqual(call("GET","/../.git/config"), 404)
                self.assertEqual(call("POST","/api/movie"), 403)
                self.assertEqual(call("POST","/api/movie",{**headers,"Origin":"https://example.com"}),403)
                self.assertEqual(call("POST","/api/movie",headers),400)
                self.assertEqual(call("POST","/api/lead/instrument/zip/20",headers),404)
                with patch("studio_video.child", failed_encoder):
                    self.assertEqual(call("POST", "/api/movie", headers, json.dumps(self.input).encode()), 500)
                self.assertEqual(call("POST", "/api/movie", headers), 400, "job lock released after failure")
                with srv.job:
                    self.assertEqual(call("POST","/api/movie",headers),409)
            finally:
                srv.shutdown()
                run.join()


if __name__ == "__main__":
    unittest.main()
