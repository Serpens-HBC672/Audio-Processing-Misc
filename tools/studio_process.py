"""Run one local Studio job, including its decoder children, until its owner goes away."""
from contextlib import contextmanager
import os
from pathlib import Path
import signal
import subprocess
import threading
import time


def _stop_tree(proc):
    if proc.poll() is not None:
        return
    # The transcription CLI can in turn be waiting for FFmpeg or Demucs.
    if os.name == "nt":
        try:
            subprocess.run([str(Path(os.environ["SystemRoot"])/"System32"/"taskkill.exe"),
                            "/T", "/F", "/PID", str(proc.pid)], timeout=5,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except (OSError, KeyError, subprocess.TimeoutExpired):
            pass
    else:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            return
    if proc.poll() is None:
        proc.kill()


@contextmanager
def child(args, *, cancelled=None, timeout=None, **options):
    """Keep cancellation responsive even inside blocking pipe writes."""
    done = threading.Event()
    deadline = time.monotonic() + timeout if timeout is not None else None
    reason = None

    def watch():
        nonlocal reason
        while not done.wait(.2):
            if cancelled and cancelled():
                reason = ConnectionAbortedError()
            elif deadline is not None and time.monotonic() >= deadline:
                reason = subprocess.TimeoutExpired(args, timeout)
            else:
                continue
            _stop_tree(proc)
            return

    with subprocess.Popen(args, start_new_session=os.name != "nt", **options) as proc:
        watcher = threading.Thread(target=watch, daemon=True)
        watcher.start()
        try:
            yield proc
        finally:
            done.set()
            watcher.join()
            _stop_tree(proc)
            if reason is not None:
                raise reason
