#!/usr/bin/env python3
"""Loopback-only studio: no model download, external server, or permanent upload."""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from studio_video import render
from check_vocals import vocals_ready

ROOT = Path(__file__).resolve().parents[1]
STAGE = ROOT / "desktop" / "stage"
TYPES = {".js": "application/javascript", ".css": "text/css", ".html": "text/html"}
FORMATS = {"mp3", "wav", "ogg", "flac", "mp4", "webm"}
METHODS = {"instrument": "path", "direct": "strongest", "vocals": "strongest"}


def analyze(source, route, seconds, python):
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
    result = subprocess.run(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            timeout=1200, check=False)
    if result.returncode:
        raise ValueError("本地解码或推理失败，请检查媒体音轨或分轨环境")
    lead = subprocess.check_output(["node", str(ROOT/"tools/studio-lead.mjs"),
                                    str(prefix.with_suffix(".json")), METHODS[route]],
                                   stderr=subprocess.DEVNULL, timeout=60)
    data = json.loads(lead)
    data["meta"].update(ms=round(1000*(time.monotonic()-start)), algo="bp", studio=route)
    return data


class Studio(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # No filenames or request bodies in logs.

    def send_data(self, status, data, mime="application/json", *, movie=False):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(data.stat().st_size if movie else len(data)))
        self.send_header("Cache-Control", "no-store")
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
            data = data.replace(b"piano://app/vendor/", b"/vendor/")
            data = data.replace(b"<head>", b'<head><meta name="piano-studio" content="local">')
        self.send_data(200, data, TYPES[file.suffix]+"; charset=utf-8")

    def do_POST(self):
        if not self.valid(True):
            return self.send_data(403, b"")
        url = self.path.split('/')
        video = self.path == "/api/movie"
        if not video and not (len(url)==6 and url[1:3]==["api","lead"] and url[3] in METHODS
                              and url[4] in FORMATS and url[5].isdigit() and len(url[5])<=3):
            return self.send_data(404, b"")
        if self.headers.get_content_type() != ("application/json" if video else "application/octet-stream"):
            return self.send_data(415, b"")
        lengths = self.headers.get_all("Content-Length") or []
        if (len(lengths)!=1 or "Transfer-Encoding" in self.headers or not lengths[0].isdigit()
                or len(lengths[0]) > 10 or not 0 < int(lengths[0]) <= (6 if video else 200)*1024*1024):
            return self.send_data(413, b"")
        if not self.server.job.acquire(blocking=False):
            return self.json(409, {"error": "本地工作室正忙，请等待当前任务完成"})
        try:
            self.connection.settimeout(90)
            size = int(lengths[0])
            with tempfile.TemporaryDirectory(prefix="piano-studio-") as tmp:
                directory = Path(tmp)
                if video:
                    data = json.loads(self.rfile.read(size))
                    output = render(data, directory)
                    return self.send_data(200, output, "video/mp4", movie=True)
                source = directory / ("input."+url[4])
                with source.open("xb") as dest:
                    while size > 0:
                        part = self.rfile.read(min(size, 512*1024))
                        if not part:
                            raise ValueError("文件传输不完整")
                        dest.write(part)
                        size -= len(part)
                self.json(200, analyze(source, url[3], int(url[5]), self.server.vocals))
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
            if file.suffix in TYPES and file.is_file() and not file.is_symlink():
                assets["/"+folder+"/"+file.name] = file
    with ThreadingHTTPServer(("127.0.0.1", port), Studio) as server:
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
