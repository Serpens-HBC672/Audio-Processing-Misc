#!/usr/bin/env python3
"""Loopback-only studio: no model download, external server, or permanent upload."""
import argparse
import json
import os
import select
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from studio_process import child
from studio_video import render, checked, RATE
from check_vocals import vocals_ready

ROOT = Path(__file__).resolve().parents[1]
STAGE = ROOT / "desktop" / "stage"
TYPES = {".json": "application/json", ".wasm": "application/wasm", ".bin": "application/octet-stream",
         ".js": "application/javascript", ".css": "text/css", ".html": "text/html"}
FORMATS = {"mp3", "wav", "ogg", "flac", "mp4", "webm"}
METHODS = {"instrument": "path", "direct": "strongest", "vocals": "strongest"}


CSP = "; ".join((
    "default-src 'none'", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
    "media-src 'self' blob: data:", "font-src 'self' data:", "worker-src 'self' blob:",
    "connect-src 'self' blob:", "object-src 'none'", "frame-src 'none'", "base-uri 'none'",
    "frame-ancestors 'none'",
))


def _decimal(value, digits):
    return len(value) <= digits and value.isascii() and value.isdigit()


def analyze(source, route, seconds, python, *, cancelled=None):
    if route not in METHODS or not 1 <= seconds <= 600:
        raise ValueError("请检查主旋律模式与分析时长（1–600 秒）")
    prefix = source.parent / "candidates"
    args = ["node", str(ROOT/"tools/transcribe.mjs"), str(source), str(prefix),
            "--max-seconds", str(seconds)]
    if route == "vocals":
        if not python:
            raise ValueError("未找到已验证的人声分轨环境或权重；请选择快速模式")
        args += ["--mode", "demucs-vocals", "--python", python]
    start = time.monotonic()
    # Include CLI scratch files in the request's cleanup even on cancellation.
    env = dict(os.environ, TMPDIR=str(source.parent), TEMP=str(source.parent), TMP=str(source.parent))
    with child(args, timeout=1200, cancelled=cancelled, env=env,
               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as proc:
        code = proc.wait()
    if code:
        raise ValueError("本地解码或推理失败，请检查媒体音轨或分轨环境")
    args = ["node", str(ROOT/"tools/studio-lead.mjs"), str(prefix.with_suffix(".json")), METHODS[route]]
    with child(args, timeout=60, cancelled=cancelled,
               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        lead, _ = proc.communicate()
    if proc.returncode:
        raise RuntimeError("主旋律选音失败")
    data = json.loads(lead)
    data["meta"].update(ms=round(1000*(time.monotonic()-start)), algo="bp", studio=route)
    return data


def read_movie(stream, size, directory):
    """Only accept raw PCM with a known rate and length. Never accept a file path."""
    header = stream.readline(min(size, 6*1024*1024+1))
    if not header.endswith(b"\n") or len(header) > 6*1024*1024:
        raise ValueError("视频参数过长或缺失")
    data = json.loads(header)
    _, frames, fps, _ = checked(data)
    remaining = size-len(header)
    expected = round(frames*RATE/fps)
    # JS/Python may round an exact frame boundary differently by one frame.
    if remaining % 4 or abs(remaining//4-expected) > RATE//fps + 1:
        raise ValueError("音轨与卷帘时长不一致")
    audio = directory/"preview.wav"
    with wave.open(str(audio), "wb") as out:
        out.setparams((2, 2, RATE, 0, 'NONE', 'not compressed'))
        while remaining:
            chunk = stream.read(min(remaining, 512*1024))
            if not chunk:
                raise ValueError("钢琴音轨传输中断")
            out.writeframesraw(chunk)
            remaining -= len(chunk)
    return data, audio


class StudioServer(ThreadingHTTPServer):
    # server_close() must wait for the child() and TemporaryDirectory contexts.
    daemon_threads = False

    def __init__(self, *args, **kwargs):
        self.stopping = threading.Event()
        self._clients = set()
        self._lock = threading.Lock()
        super().__init__(*args, **kwargs)

    def process_request_thread(self, request, client_address):
        with self._lock:
            if self.stopping.is_set():
                self.shutdown_request(request)
                return
            self._clients.add(request)
        try:
            super().process_request_thread(request, client_address)
        finally:
            with self._lock:
                self._clients.discard(request)

    def server_close(self):
        # Wake idle headers, partial uploads and blocked responses too. A job's
        # watchdog observes stopping even when a client still has buffered data.
        self.stopping.set()
        with self._lock:
            clients = tuple(self._clients)
        for stream in clients:
            try:
                stream.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass  # Handler already closed its connection.
        super().server_close()


class Studio(BaseHTTPRequestHandler):
    timeout = 30  # Applies before the first request line and headers are read.

    def stopping(self):
        return isinstance(self.server, StudioServer) and self.server.stopping.is_set()

    def disconnected(self):
        if self.stopping():
            return True
        # POST bodies have been read in full. Peek without consuming socket data.
        try:
            return bool(select.select([self.connection], [], [], 0)[0]) and not self.connection.recv(1, socket.MSG_PEEK)
        except (OSError, ValueError):
            return True

    def log_message(self, *args):
        pass  # No filenames or request bodies in logs.

    def send_data(self, status, data, mime="application/json", *, movie=False):
        if self.stopping():
            self.close_connection = True
            return
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(data.stat().st_size if movie else len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        if movie:
            self.send_header("Content-Disposition", 'attachment; filename="piano.mp4"')
        self.end_headers()
        if movie:
            with data.open("rb") as f:
                shutil.copyfileobj(f, self.wfile, 256*1024)
        else:
            self.wfile.write(data)

    def json(self, status, data):
        self.send_data(status, json.dumps(data, allow_nan=False).encode())

    def valid(self, post=False):
        if self.headers.get_all("Host") != [self.server.host]:
            return False
        return not post or (self.headers.get_all("Origin") == ["http://"+self.server.host]
                            and self.headers.get_all("X-Piano-Studio") == ["1"])

    def do_GET(self):
        if not self.valid():
            return self.send_data(403, b"")
        url = urlsplit(self.path).path
        if url == "/api/studio":
            return self.json(200, {"vocals": bool(self.server.vocals)})
        file = self.server.assets.get(url)
        if not file:
            return self.send_data(404, b"")
        data = file.read_bytes()
        if file.suffix == ".html":
            data = data.replace(b"<head>", b'<head><meta name="piano-studio" content="local">')
        mime = "audio/mpeg" if file.suffix == ".mp3" else TYPES[file.suffix]
        if file.suffix in {".js", ".css", ".html", ".json"}:
            mime += "; charset=utf-8"
        self.send_data(200, data, mime)

    def do_POST(self):
        if not self.valid(True):
            return self.send_data(403, b"")
        url = self.path.split('/')
        video = self.path == "/api/movie"
        if not video and not (len(url)==6 and url[1:3]==["api","lead"] and url[3] in METHODS
                              and url[4] in FORMATS and _decimal(url[5], 3)):
            return self.send_data(404, b"")
        pcm = video and self.headers.get_content_type() == "application/octet-stream"
        if not pcm and self.headers.get_content_type() != ("application/json" if video else "application/octet-stream"):
            return self.send_data(415, b"")
        lengths = self.headers.get_all("Content-Length") or []
        if (len(lengths)!=1 or "Transfer-Encoding" in self.headers or not _decimal(lengths[0], 10)
                or not 0 < int(lengths[0]) <= (108 if pcm else 6 if video else 200)*1024*1024):
            return self.send_data(413, b"")
        if not self.server.job.acquire(blocking=False):
            return self.json(409, {"error": "本地工作室正忙，请等待当前任务完成"})
        try:
            self.connection.settimeout(90)
            size = int(lengths[0])
            with tempfile.TemporaryDirectory(prefix="piano-studio-") as tmp:
                directory = Path(tmp)
                if pcm:
                    data, audio = read_movie(self.rfile, size, directory)
                    output = render(data, directory, cancelled=self.disconnected, piano_audio=audio)
                    return self.send_data(200, output, "video/mp4", movie=True)
                if video:
                    body = self.rfile.read(size)
                    if len(body) != size:
                        raise ValueError("文件传输不完整")
                    output = render(json.loads(body), directory, cancelled=self.disconnected)
                    return self.send_data(200, output, "video/mp4", movie=True)
                source = directory / ("input."+url[4])
                with source.open("xb") as dest:
                    while size > 0:
                        part = self.rfile.read(min(size, 512*1024))
                        if not part:
                            raise ValueError("文件传输不完整")
                        dest.write(part)
                        size -= len(part)
                self.json(200, analyze(source, url[3], int(url[5]), self.server.vocals,
                                       cancelled=self.disconnected))
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except (ValueError, RecursionError) as e:
            self.json(400, {"error": str(e)[:160]})
        except (RuntimeError, OSError, subprocess.SubprocessError):
            self.json(500, {"error": "本地任务未完成，请检查 FFmpeg、可用空间及运行环境"})
        finally:
            self.server.job.release()


def serve(port, python=None):
    for tool in ("ffmpeg", "node"):
        if not shutil.which(tool):
            raise SystemExit(f"未安装 {tool}")
    if not (STAGE/"index.html").is_file():
        raise SystemExit("先运行 npm --prefix desktop ci --ignore-scripts 和 node desktop/stage.cjs")
    if not (ROOT/"desktop/node_modules/@napi-rs/canvas").is_dir():
        raise SystemExit("请运行 npm --prefix desktop ci --ignore-scripts 安装视频渲染依赖")
    for name in ("piano-roll.js", "piano-impact.js", "keyboard-layout.js", "studio.js"):
        staged = STAGE/"src"/name
        if not staged.is_file() or staged.read_bytes() != (ROOT/"src"/name).read_bytes():
            raise SystemExit("预览资源已过期，请运行 node desktop/stage.cjs 后重启")
    assets = {"/": STAGE/"index.html", "/index.html": STAGE/"index.html"}
    for folder in ("vendor", "src"):
        for file in (STAGE/folder).iterdir():
            if file.suffix in {".js", ".css"} and file.is_file() and not file.is_symlink():
                assets["/"+folder+"/"+file.name] = file
    web = STAGE/"web"
    if not (web/"main.js").is_file():
        raise SystemExit("请重新运行 node desktop/stage.cjs，更新网页模块")
    for file in web.rglob("*"):
        if file.suffix in {".js", ".css"} and file.is_file() and not file.is_symlink():
            assets["/" + file.relative_to(STAGE).as_posix()] = file
    for name in ("graph.json", "weights.bin", "simd.wasm", "scalar.wasm"):
        file = STAGE/"src"/"basic-pitch"/name
        if file.is_file() and not file.is_symlink():
            assets["/src/basic-pitch/" + name] = file
    bank = STAGE/"samples"/"salamander"
    if not bank.is_dir():
        raise SystemExit("请重新运行 node desktop/stage.cjs，安装钢琴采样后再启动工作室")
    for file in bank.glob("*.mp3"):
        if file.is_file() and not file.is_symlink():
            assets["/samples/salamander/"+file.name] = file
    with StudioServer(("127.0.0.1", port), Studio) as server:
        server.host = "127.0.0.1:"+str(server.server_port)
        server.assets = assets
        server.job = threading.Lock()
        server.vocals = python if vocals_ready(python) else None
        if python and not server.vocals:
            print("人声分轨未启用：请检查 Demucs 和本机模型缓存。")
        print("http://"+server.host+"/", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--port", type=int, default=8765)
    cli.add_argument("--demucs-python", help="可选：已有 Demucs 和 htdemucs_6s 缓存的 Python 路径")
    args = cli.parse_args()
    try:
        serve(args.port, args.demucs_python)
    except KeyboardInterrupt:
        sys.exit(0)
