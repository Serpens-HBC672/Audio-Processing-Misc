"""Deterministic, offline MIDI-note movie. Browser stereo mix or legacy synthetic track."""
from contextlib import contextmanager
import errno
import json
import math
from pathlib import Path
import subprocess
import threading
import wave

import numpy as np

if __package__:
    from .studio_process import _stop_tree, child
else:
    from studio_process import _stop_tree, child

RATE = 44100
FALL, INTRO, RELEASE, END = 1.6, 0.24, 0.45, 0.68
RESOLUTIONS = {540: 960, 720: 1280, 1080: 1920}
FPS = (24, 30, 60)
ENCODE_TIMEOUT = 1800  # seconds, including blocked writes to FFmpeg stdin
# Geometry and palette match src/keyboard-layout.js and src/piano-impact.js.
# LumenoteApp (2026), MIT; see docs/licenses/Lumenote-MIT.txt.
BLACK = {1: -.1, 3: .1, 6: -.12, 8: 0., 10: .12}


def checked(data):
    if not isinstance(data, dict):
        raise ValueError("需要音符序列和视频设置")
    fps, h = data.get("fps"), data.get("height")
    if type(fps) is not int or type(h) is not int or fps not in FPS or h not in RESOLUTIONS:
        raise ValueError("不支持的帧率或清晰度")
    card = data.get("card")
    if card is not None:
        if not isinstance(card, dict) or card.get("style") not in ("none", "corner", "banner"):
            raise ValueError("无效的歌曲信息样式")
        for field, limit in (("title", 100), ("artist", 80)):
            value = card.get(field, "")
            if not isinstance(value, str) or len(value) > limit or any(ord(c)<32 for c in value):
                raise ValueError("歌曲名或歌手名无效")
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


def _strike(t, hz, key, vel):
    """A stretched string spectrum, with more upper partials on the bass."""
    # Use the original frequency for the fundamental. Additional harmonics
    # decay faster and drop out before Nyquist, even at the top of the piano.
    phase = math.tau * hz * t
    line = np.sin(phase)
    brightness = (.45 + .55*vel) * (1.12 - .54*key)
    stiffness = .00006 + .00035*key**3
    for n, level in enumerate((.58, .43, .37, .29, .22, .14, .10, .065), 2):
        ratio = n * math.sqrt(1 + stiffness*(n*n-1))
        if ratio*hz >= .48*RATE:
            break
        line += (level * brightness * np.sin(ratio*phase)
                 * np.exp(-(.35 + .46*key)*(n-1)*t))
    # Small deterministic hammer transient, not a substitute for a note.
    if t[0] == 0:
        size = min(len(t), round(.035*RATE))
        hammer = np.random.default_rng(round(hz*100)).standard_normal(size)
        line[:size] += (.012 + .034*vel)*hammer*np.exp(-180*t[:size])
    return line


def synth(events, samples, output, *, cancelled=None):
    """Offline stereo grand approximation; one note clock shared with the roll."""
    mix = np.zeros((samples, 2), np.float32)
    for start, end, pitch, vel, _ in events:
        key = (pitch - 21) / 87
        release = RELEASE - .27*key
        begin, stop = round(start*RATE), min(samples, round((end+release)*RATE))
        hz = 440 * 2**((pitch-69)/12)
        # Equal-power player perspective; never hard-pan either end.
        angle = math.pi/4 + (key-.5)*.74
        left, right = math.cos(angle), math.sin(angle)
        # Chunk long pedal holds instead of materializing a 10-minute envelope.
        for i in range(begin, stop, RATE*2):
            if cancelled and cancelled():
                raise ConnectionAbortedError
            t = np.arange(i-begin, min(i + RATE*2, stop)-begin) / RATE
            line = _strike(t, hz, key, vel)
            # A quick initial decay plus a slower soundboard tail. Higher keys
            # lose energy and damp sooner. Nothing restarts within a held key.
            attack = np.minimum(1., t/(.006 - .003*vel))
            env = .72*np.exp(-(1.0 + 2.3*key)*t) + .28*np.exp(-(.28 + .95*key)*t)
            off = np.maximum(0., t-(end-start)) / release
            line *= attack * env * np.exp(-4*off) * np.maximum(0., 1-off) * vel**1.35
            mix[i:i+t.size, 0] += line * left
            mix[i:i+t.size, 1] += line * right
    # Joint headroom preserves the stereo balance and the original dynamics.
    # Avoid another full-song scratch array at the ten-minute limit.
    peak = max(float(mix.max()), -float(mix.min()))
    if not math.isfinite(peak) or peak <= 1e-8:
        raise ValueError("渲染音频为空")
    gain = min(1., 1.5/peak)
    with wave.open(output if hasattr(output, 'write') else str(output), 'wb') as f:
        f.setparams((2, 2, RATE, 0, 'NONE', 'not compressed'))
        for i in range(0, samples, RATE):
            if cancelled and cancelled():
                raise ConnectionAbortedError
            block = np.tanh(mix[i:i+RATE] * gain)
            f.writeframesraw((block * 31000).astype("<i2").tobytes())


def keys(width):
    idx, unit = 0, width/52
    for p in range(21, 109):
        dark = p % 12 in BLACK
        x = (idx + BLACK.get(p % 12, .5))*unit
        w = (.60 if dark else 1.)*unit
        yield p, (round(x-w/2), round(x+w/2)-1, dark)
        idx += not dark


WRITER = Path(__file__).resolve().parents[1]/"desktop"/"roll-frames.cjs"


def frame_job(events, frames, fps, h, particles, labels=False, card=None):
    return json.dumps(dict(events=events, frames=frames, fps=fps, height=h,
                           effects=particles, labels=labels, card=card)).encode()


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


def _read_tail(pipe, tail):
    # Drain continuously so a failing encoder cannot block on a full pipe.
    while chunk := pipe.read(4096):
        tail.extend(chunk)
        del tail[:-4096]


@contextmanager
def _stage(args, tail, *, stdout, cancelled):
    """Supervise both pipeline stages, including a writer blocked on a full pipe."""
    with child(args, timeout=ENCODE_TIMEOUT, cancelled=cancelled, stdin=subprocess.PIPE,
               stdout=stdout, stderr=subprocess.PIPE) as proc:
        reader = threading.Thread(target=_read_tail, args=(proc.stderr, tail), daemon=True)
        reader.start()
        try:
            yield proc
        except BaseException:
            _stop_tree(proc)
            proc.wait()
            raise
        finally:
            reader.join()


def _feed_encoder(pipe, frames):
    """Only translate write/flush errors, not exceptions producing the input."""
    error = None
    try:
        for frame in frames:
            try:
                pipe.write(frame)
            except OSError as exc:
                if not isinstance(exc, BrokenPipeError) and exc.errno != errno.EINVAL:
                    raise
                error = exc
                break
    finally:
        # On Windows, writing to *or flushing* a closed pipe can raise EINVAL.
        try:
            pipe.close()
        except OSError as exc:
            if not isinstance(exc, BrokenPipeError) and exc.errno != errno.EINVAL:
                raise
            error = error or exc
    return error


def render(data, directory, *, cancelled=None, piano_audio=None):
    events, frames, fps, h = checked(data)
    audio, output = directory/"keys.wav", directory/"performance.mp4"
    if piano_audio is not None:
        audio = piano_audio
    elif data.get("instrument") == "sample":
        raise ValueError("采样模式需要浏览器提供音轨")
    else:
        synth(events, round(frames*RATE/fps), audio, cancelled=cancelled)
    args = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-n",
            "-f", "rawvideo", "-pixel_format", "rgba", "-video_size",
            f"{RESOLUTIONS[h]}x{h}", "-framerate", str(fps), "-i", "pipe:0",
            "-i", str(audio), "-map", "0:v:0", "-map", "1:a:0",
            "-c:v", "libx264", "-threads", "4", "-crf", "18", "-preset", "veryfast",
            "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(output)]
    if data.get("instrument") == "sample":
        args[-1:-1] = ["-metadata", "comment=Salamander Grand Piano by Alexander Holm, "
                       "CC BY 3.0 https://creativecommons.org/licenses/by/3.0/ "
                       "https://sfzinstruments.github.io/pianos/salamander/ "
                       "(Tone.js samples, trimmed, pitched, filtered and mixed)"]
    job = frame_job(events, frames, fps, h, data.get("particles") is True,
                    data.get("labels") is True, data.get("card"))
    tail, writer_tail = bytearray(), bytearray()
    try:
        with _stage(args, tail, stdout=subprocess.DEVNULL, cancelled=cancelled) as encoder:
            # The OS pipes raw RGBA directly from the shared scene into FFmpeg.
            # Python writes only one bounded JSON job. Close our copy of the
            # frame pipe immediately, so even an early Node exit delivers EOF.
            with _stage(["node", str(WRITER)], writer_tail, stdout=encoder.stdin,
                        cancelled=cancelled) as writer:
                encoder.stdin.close()
                pipe_error = _feed_encoder(writer.stdin, (job,))
                writer_code = writer.wait(timeout=ENCODE_TIMEOUT + 1)
            code = encoder.wait(timeout=60)
    except subprocess.TimeoutExpired as exc:
        exc.stderr = bytes(tail or writer_tail)
        raise
    if code:
        detail = tail.decode("utf-8", errors="replace").strip()
        raise RuntimeError("FFmpeg 视频编码失败：" + detail) from pipe_error
    if writer_code or pipe_error:
        detail = writer_tail.decode("utf-8", errors="replace").strip()
        raise RuntimeError("钢琴卷帘渲染失败：" + detail) from pipe_error
    return output
