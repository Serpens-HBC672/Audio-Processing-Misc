"""Deterministic, offline MIDI-note movie. No microphone, screen capture or samples."""
import json
import math
from pathlib import Path
import subprocess
import wave

import numpy as np

RATE = 44100
FALL, INTRO, RELEASE, END = 1.6, 0.24, 0.45, 0.68
RESOLUTIONS = {540: 960, 720: 1280, 1080: 1920}
FPS = (24, 30, 60)
# Geometry and palette match src/keyboard-layout.js and src/piano-impact.js.
# LumenoteApp (2026), MIT; see docs/licenses/Lumenote-MIT.txt.
BLACK = {1: -.1, 3: .1, 6: -.12, 8: 0., 10: .12}


def checked(data):
    if not isinstance(data, dict):
        raise ValueError("需要音符序列和视频设置")
    fps, h = data.get("fps"), data.get("height")
    if type(fps) is not int or type(h) is not int or fps not in FPS or h not in RESOLUTIONS:
        raise ValueError("不支持的帧率或清晰度")
    notes = data.get("notes")
    if not isinstance(notes, list) or not 1 <= len(notes) <= 30000:
        raise ValueError("视频需要 1–30000 个有效音符")
    events = []
    for n in notes:
        if not isinstance(n, dict):
            raise ValueError("音符格式有误")
        p, t, d, v = (n.get(k) for k in ("midi", "start", "dur", "vel"))
        if (type(p) is not int or not 21 <= p <= 108
                or not all(type(x) in (float, int) and 0 <= x <= 1e6 for x in (t, d, v))
                or not 0 < v <= 1 or not 0 < d <= 600):
            raise ValueError("音符超出 88 键、时间或力度范围，请先校对")
        # Pass only a validated hand tag. The shared JS palette chooses every color.
        side = n.get("hand")
        tag = (side if side in ("left", "right") else "raw") if data.get("palette") == "hands" else ""
        events.append((t, t+d, p, v, tag))
    shift = INTRO + FALL - min(e[0] for e in events)
    events = sorted((start+shift, end+shift, p, v, c) for start, end, p, v, c in events)
    span = max(e[1] for e in events)
    if span > 600 + INTRO + FALL + 1e-6 or sum(e[1]-e[0] for e in events) > 9000:
        raise ValueError("请将乐曲分段：上限 10 分钟，累计按键 9000 秒")
    return events, math.ceil((span + END) * fps), fps, h


def synth(events, samples, output):
    """Reuse a common note clock; bounded, per-note additive synthesis."""
    mix = np.zeros(samples, np.float32)
    for start, end, pitch, vel, _ in events:
        begin, stop = round(start*RATE), min(samples, round((end+RELEASE)*RATE))
        hz = 440 * 2**((pitch-69)/12)
        # Chunk long pedal holds instead of materializing a 10-minute envelope.
        for i in range(begin, stop, RATE*2):
            t = np.arange(i-begin, min(i + RATE*2, stop)-begin) / RATE
            phase = 2*math.pi*hz*t
            line = np.sin(phase) + (.24+.1*vel)*np.sin(2.001*phase)*np.exp(-2*t)
            line += .135*np.sin(3.004*phase)*np.exp(-4*t)
            env = np.minimum(1., t/.006) * (.85*np.exp(-1.6*t)+.15*np.exp(-.3*t))
            off = np.maximum(0., t-(end-start))
            env *= np.exp(-14*off) * np.maximum(0., 1-off/RELEASE)
            mix[i:i+t.size] += line * vel * env
    peak = float(np.max(np.abs(mix)))
    if not math.isfinite(peak) or peak <= 1e-8:
        raise ValueError("渲染音频为空")
    with wave.open(str(output), 'wb') as f:
        f.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
        for i in range(0, samples, RATE):
            f.writeframesraw((mix[i:i+RATE] * (28000/peak)).astype("<i2").tobytes())


def keys(width):
    idx, unit = 0, width/52
    for p in range(21, 109):
        dark = p % 12 in BLACK
        x = (idx + BLACK.get(p % 12, .5))*unit
        w = (.60 if dark else 1.)*unit
        yield p, (round(x-w/2), round(x+w/2)-1, dark)
        idx += not dark


WRITER = Path(__file__).resolve().parents[1]/"desktop"/"roll-frames.cjs"


def frame_job(events, frames, fps, h, particles, labels=False):
    return json.dumps(dict(events=events, frames=frames, fps=fps, height=h,
                           effects=particles, labels=labels)).encode()


def movie(events, frames, fps, h, particles, labels=False):
    """Read RGB frames for diagnostics. Production pipes RGBA directly to FFmpeg."""
    size = RESOLUTIONS[h]*h*4
    with subprocess.Popen(["node", str(WRITER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        try:
            proc.stdin.write(frame_job(events, frames, fps, h, particles, labels))
            proc.stdin.close()
            for _ in range(frames):
                frame = proc.stdout.read(size)
                if len(frame) != size:
                    raise RuntimeError("钢琴卷帘帧不完整")
                yield np.frombuffer(frame, np.uint8).reshape(-1, 4)[:, :3].tobytes()
            if proc.wait(timeout=30):
                raise RuntimeError("钢琴卷帘渲染失败")
        finally:
            if proc.poll() is None:
                proc.kill()


def render(data, directory):
    events, frames, fps, h = checked(data)
    audio, output = directory/"keys.wav", directory/"performance.mp4"
    synth(events, round(frames*RATE/fps), audio)
    args = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-n",
            "-f", "rawvideo", "-pixel_format", "rgba", "-video_size",
            f"{RESOLUTIONS[h]}x{h}", "-framerate", str(fps), "-i", "pipe:0",
            "-i", str(audio), "-map", "0:v:0", "-map", "1:a:0",
            "-c:v", "libx264", "-threads", "4", "-crf", "18", "-preset", "veryfast",
            "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(output)]
    job = frame_job(events, frames, fps, h, data.get("particles") is True,
                    data.get("labels") is True)
    with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL) as proc:
        try:
            subprocess.run(["node", str(WRITER)], input=job, stdout=proc.stdin, check=True)
            proc.stdin.close()
            if proc.wait(timeout=60):
                raise RuntimeError("FFmpeg 视频编码失败，请检查 libx264 和 AAC")
        finally:
            if proc.poll() is None:
                proc.kill()
    return output
