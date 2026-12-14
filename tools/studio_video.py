"""Deterministic, offline MIDI-note movie. No microphone, screen capture or samples."""
import errno
import math
import subprocess
import threading
import wave

import numpy as np
from PIL import Image, ImageDraw, ImageColor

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
SPECTRUM = ("#ffb465", "#ef8a4d", "#fd657b", "#ff849f", "#ec78ce", "#cb81fb",
            "#a097ff", "#818eff", "#629af2", "#6cc5ff", "#7ad7ee", "#f2d06d")
HANDS = {"left": "#ffbc6b", "right": "#b498ff"}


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
        tint = SPECTRUM[p % 12]
        if data.get("palette") == "hands":
            tint = HANDS.get(str(n.get("hand")), "#79b7ff")
        events.append((t, t+d, p, v, tint))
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


def _mix(a, b, weight):
    return tuple(round(x + (y-x)*weight) for x, y in zip(a, b))


def _roll_look(w, h, strike, keyboard):
    """Static paint only. The playback clock, geometry, and note source stay unchanged."""
    image = Image.new("RGB", (w, h), "#152132")
    g = ImageDraw.Draw(image)
    dusk, horizon = (8, 11, 18), (26, 51, 70)
    glow = max(1, round(strike * .06))
    for y in range(strike):
        tint = _mix(dusk, horizon, (y / strike) ** 1.35)
        if y >= strike-glow:
            tint = _mix(tint, (121, 200, 233), .22 * ((y-strike+glow)/glow)**1.6)
        g.line((0, y, w, y), fill=tint)
    for p, (x, _, dark) in keyboard.items():
        if not dark and p % 12 == 0:
            g.line((x, 0, x, strike-1), fill="#465f76" if p == 60 else "#273e52")
    g.line((0, strike-1, w, strike-1), fill="#bbdff3", width=max(1, round(h/620)))
    for black in (False, True):
        for x, right, dark in keyboard.values():
            if dark != black:
                continue
            top = strike + 2
            bottom = round(strike + (h-strike)*(.62 if dark else 1.) - 2)
            hi, lo = ((17,25,37), (39,51,69)) if dark else ((173,190,207), (238,243,248))
            for y in range(top, bottom+1):
                t = (y-top)/max(1,bottom-top)
                shade = _mix(hi, lo, min(1, t*2.4))
                if t > .86:
                    shade = _mix(shade, hi, (t-.86)*3)
                inset = 1 if t == 0 or t == 1 else 0
                g.line((x+inset,y,right-inset,y), fill=shade)
            g.line((right,top+1,right,bottom-1), fill="#111927" if dark else "#95a5b6")
    return image


def _note_tints(color):
    base = ImageColor.getrgb(color)
    white = (255, 255, 255)
    return base, _mix(base, (7, 21, 36), .35), _mix(base, white, .46), _mix(base, white, .73)


def _paint_ribbon(g, box, paints):
    x, top, right, bottom = box
    body, shadow, rim, cap = paints
    r = min(5, (right-x)//4, (bottom-top)//2)
    g.rounded_rectangle(box, radius=r, fill=shadow, outline=rim)
    if right-x >= 5 and bottom-top >= 4:
        g.rounded_rectangle((x+1, top+1, right-2, bottom-1), radius=max(0,r-1), fill=body)
        if right-x >= 9 and bottom-top >= 8:
            g.line((x+2, top+r, x+2, bottom-r), fill=_mix(body, rim, .63))
            g.line((right-2, top+r, right-2, bottom-r), fill=_mix(body, shadow, .62))
        n = max(2, r)
        if x+n < right-n:
            g.line((x+n, bottom-1, right-n, bottom-1), fill=cap)


def _spark_sprite(tint, radius, level):
    """Small white core, tinted halo, transparent edge. Cached per movie."""
    y, x = np.ogrid[-radius:radius+1, -radius:radius+1]
    distance = np.sqrt(x*x + y*y) / radius
    core = np.clip(1 - distance/.3, 0, 1)[..., None]
    rgb = tint + core * (255 - np.asarray(tint))
    alpha = (255 * level/24) * np.clip(1 - distance, 0, 1)**1.6
    return Image.fromarray(np.dstack((rgb, alpha)).round().astype(np.uint8))


def _paint_sparks(img, visible, t, strike, keyboard, paints, cache):
    w, h = img.size
    radius = max(4, round(h * .011))
    # Cap only effects, never the notes. Newest attacks win at high density.
    budget = 20
    for start, _, p, vel, color in reversed(visible):
        if start > t:
            continue
        age = (t-start)/.48
        if age >= 1 or not budget:
            break
        level = round(24 * (1-age)**2 * (.64+.36*vel))
        if not level:
            continue
        budget -= 1
        key = (color, level)
        if key not in cache:
            cache[key] = _spark_sprite(paints[color][0], radius, level)
        sprite = cache[key]
        x, x2, _ = keyboard[p]
        for j in range(7):
            dx = (j-3)*w*.016*age
            dy = (h*.08 + h*.09*(j*7%5)/5) * age * (1.6-age)
            center = round((x+x2)/2+dx), round(strike-4-dy)
            img.paste(sprite, (center[0]-radius, center[1]-radius), sprite)


def movie(events, frames, fps, h, particles):
    w = RESOLUTIONS[h]
    keyboard, strike = dict(keys(w)), round(h*.815)
    base = _roll_look(w, h, strike, keyboard)
    paints = {color: _note_tints(color) for color in {e[4] for e in events}}
    cursor, visible, sparks = 0, [], {}
    for i in range(frames):
        t = i / fps
        while cursor < len(events) and events[cursor][0] - FALL <= t:
            visible.append(events[cursor])
            cursor += 1
        visible = [e for e in visible if max(e[1], e[0]+.48) >= t]
        img = base.copy()
        g = ImageDraw.Draw(img)
        pressed = {}
        # Use the same layering as the keyboard: a later white-key onset
        # must not cover the adjacent black-key ribbon.
        last_top = {}
        for black in (False, True):
            for start, end, p, _, color in visible:
                x, x2, dark = keyboard[p]
                if dark != black:
                    continue
                top = max(0, round(strike*(1-(end-t)/FALL)))
                bottom = min(strike, round(strike*(1-(start-t)/FALL)))
                # Separate touching attacks by two empty rows. Only trim a
                # future ribbon; never move the key-down or note-off clock.
                if (start > t and p in last_top and 0 <= last_top[p]-bottom < 3
                        and bottom-top >= 4):
                    bottom = last_top[p] - 3
                if bottom > top:
                    _paint_ribbon(g, (x+1, top, x2-1, bottom), paints[color])
                    last_top[p] = top
                if start <= t < max(end, start+1/fps):
                    pressed[p] = color
        if particles:
            _paint_sparks(img, visible, t, strike, keyboard, paints, sparks)
        # Only pressed keys get fresh paint. Ivory highlights respect the
        # neighboring ebony silhouette; ebony highlights are painted last.
        for black in (False, True):
            for p, color in pressed.items():
                x, x2, dark = keyboard[p]
                if dark != black:
                    continue
                y = round(strike + (h-strike)*(.62 if dark else 1.)-2)
                neutral = (34,46,63) if dark else (237,243,248)
                tint = _mix(neutral, paints[color][0], .78 if dark else .6)
                if not dark:
                    left, right = x+1, x2-1
                    for neighbor in (p-1, p+1):
                        other = keyboard.get(neighbor)
                        if other and other[2]:
                            if neighbor < p:
                                left = max(left, other[1]+1)
                            else:
                                right = min(right, other[0]-1)
                    lower = round(strike+(h-strike)*.62)-1
                    if left <= right:
                        g.rectangle((left,strike+3,right,lower), fill=tint)
                    g.rounded_rectangle((x+1,lower,x2-1,y-1), radius=2, fill=tint)
                else:
                    g.rounded_rectangle((x+1,strike+3,x2-1,y-1), radius=2, fill=tint)
        yield img.tobytes()


def _read_tail(pipe, tail):
    # Drain continuously so a failing encoder cannot block on a full pipe.
    while chunk := pipe.read(4096):
        tail.extend(chunk)
        del tail[:-4096]


def _feed_encoder(pipe, frames):
    """Only translate errors from FFmpeg stdin, not from the frame generator."""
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


def render(data, directory, *, cancelled=None):
    events, frames, fps, h = checked(data)
    audio, output = directory/"keys.wav", directory/"performance.mp4"
    synth(events, round(frames*RATE/fps), audio, cancelled=cancelled)
    args = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-n",
            "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size",
            f"{RESOLUTIONS[h]}x{h}", "-framerate", str(fps), "-i", "pipe:0",
            "-i", str(audio), "-map", "0:v:0", "-map", "1:a:0",
            "-c:v", "libx264", "-threads", "2", "-crf", "18", "-preset", "veryfast",
            "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(output)]
    tail = bytearray()
    try:
        with child(args, timeout=ENCODE_TIMEOUT, cancelled=cancelled, stdin=subprocess.PIPE,
                   stdout=subprocess.DEVNULL, stderr=subprocess.PIPE) as proc:
            reader = threading.Thread(target=_read_tail, args=(proc.stderr, tail), daemon=True)
            reader.start()
            try:
                pipe_error = _feed_encoder(proc.stdin, movie(events, frames, fps, h,
                                                            data.get("particles") is True))
                code = proc.wait(timeout=60)
            except BaseException:
                # Killing the child first gives the stderr reader an EOF. Join
                # before leaving the Popen context, which closes the pipes.
                _stop_tree(proc)
                proc.wait()
                raise
            finally:
                reader.join()
    except subprocess.TimeoutExpired as exc:
        exc.stderr = bytes(tail)
        raise
    if code or pipe_error:
        detail = tail.decode("utf-8", errors="replace").strip()
        raise RuntimeError("FFmpeg 视频编码失败：" + detail) from pipe_error
    return output
