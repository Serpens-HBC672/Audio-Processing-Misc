"""Exercise real Ctrl+C while a detached Studio job and a slow client are live."""
from contextlib import closing
import http.client
import os
import select
import signal
import socket
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SERVER = """
import sys, threading
import studio

def hold(source, *args, cancelled):
    command = [sys.executable, '-c', 'import time; time.sleep(30)']
    with studio.child(command, cancelled=cancelled) as job:
        print(job.pid, flush=True)
        job.wait()

studio.analyze = hold
try:
    with studio.StudioServer(('127.0.0.1', 0), studio.Studio) as server:
        server.host = '127.0.0.1:' + str(server.server_port)
        server.job, server.vocals = threading.Lock(), None
        print(server.server_port, flush=True)
        server.serve_forever()
except KeyboardInterrupt:
    pass
"""


@unittest.skipUnless(os.name == "posix", "POSIX signal and detached process group")
class TestStudioShutdown(unittest.TestCase):
    def test_interrupt_reaps_child_and_cleans_upload_before_exit(self):
        def number():
            self.assertTrue(select.select([server.stdout], [], [], 8)[0], "server stalled")
            return int(server.stdout.readline())

        with tempfile.TemporaryDirectory() as tmp, subprocess.Popen(
                [sys.executable, "-c", SERVER], cwd=Path(__file__).resolve().parents[1]/"tools",
                env=dict(os.environ, TMPDIR=tmp), stdout=subprocess.PIPE) as server:
            job = None
            try:
                port = number()
                # The idle client never even sends headers. The active client
                # stays connected: only server shutdown can cancel its job.
                with socket.create_connection(("127.0.0.1", port), timeout=5), \
                     closing(http.client.HTTPConnection("127.0.0.1", port, timeout=5)) as client:
                    client.request("POST", "/api/lead/direct/wav/15", b"audio", {
                        "Origin": f"http://127.0.0.1:{port}", "X-Piano-Studio": "1",
                        "Content-Type": "application/octet-stream",
                    })
                    job = number()
                    self.assertEqual(len(list(Path(tmp).glob("piano-studio-*/input.wav"))), 1)
                    server.send_signal(signal.SIGINT)
                    self.assertEqual(server.wait(timeout=5), 0)
                    with self.assertRaises(ProcessLookupError):
                        os.kill(job, 0)
                    job = None
                    self.assertFalse(list(Path(tmp).glob("piano-studio-*")))
            finally:
                if server.poll() is None:
                    server.kill()
                if job:
                    try:
                        os.killpg(job, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
