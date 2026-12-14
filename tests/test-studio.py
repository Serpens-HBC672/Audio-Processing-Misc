from contextlib import closing
import http.client
from pathlib import Path
import sys
import threading
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"tools"))
from studio import Studio, ThreadingHTTPServer
from studio_video import checked, keys, movie


class TestStudio(unittest.TestCase):
    def setUp(self):
        self.input = dict(fps=30, height=540, notes=[dict(start=9, dur=.5, midi=60, vel=.7)])

    def test_clock(self):
        events, count, fps, height = checked(self.input)
        self.assertAlmostEqual(events[0][0], 1.84)
        self.assertEqual(count, 91)
        self.assertEqual(len(dict(keys(960))), 88)
        frames = list(movie(events, 2, fps, height, False))
        self.assertEqual(frames[0], frames[1], "first frames must precede falling note")
        self.assertEqual(len(frames[0]), 960*540*3)

    def test_invalid_input(self):
        for change in (dict(fps=29), dict(height=2000), dict(notes=[]),
                       dict(notes=[dict(start=0, dur=2, midi=18, vel=.9)]),
                       dict(notes=[dict(start=0, dur=float('nan'), midi=60, vel=.4)])):
            with self.assertRaises(ValueError):
                checked({**self.input, **change})

    def test_local_only(self):
        with ThreadingHTTPServer(("127.0.0.1",0),Studio) as srv:
            srv.host = "127.0.0.1:"+str(srv.server_port)
            srv.job, srv.vocals, srv.assets = threading.Lock(), None, {}
            run = threading.Thread(target=srv.serve_forever)
            run.start()
            try:
                def call(verb, path, headers=None):
                    with closing(http.client.HTTPConnection("127.0.0.1", srv.server_port)) as con:
                        con.request(verb, path, body=b"{}", headers=headers or {})
                        return con.getresponse().status
                headers = {"Origin":"http://"+srv.host, "X-Piano-Studio":"1", "Content-Type":"application/json"}
                self.assertEqual(call("GET","/api/studio"), 200)
                self.assertEqual(call("GET","/api/studio",{"Host":"example.com"}), 403)
                self.assertEqual(call("GET","/../.git/config"), 404)
                self.assertEqual(call("POST","/api/movie"), 403)
                self.assertEqual(call("POST","/api/movie",{**headers,"Origin":"https://example.com"}),403)
                self.assertEqual(call("POST","/api/movie",headers),400)
                self.assertEqual(call("POST","/api/lead/instrument/zip/20",headers),404)
                with srv.job:
                    self.assertEqual(call("POST","/api/movie",headers),409)
            finally:
                srv.shutdown()
                run.join()


if __name__ == "__main__":
    unittest.main()
