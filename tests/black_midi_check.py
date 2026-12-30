"""End-to-end checks for the opt-in renderer. Only the final movie is published."""
import array
import os
from pathlib import Path
import re
import subprocess
import sys


def ffmpeg(*args):
    return subprocess.check_output(["ffmpeg", "-nostdin", "-v", "error", *args])


def check_sync(movie, strikes):
    # Decode audio and keyboard pixels independently. Samples and video PTS both start at zero.
    duration = str(strikes[-1] + .4)
    audio = array.array("h", ffmpeg("-i", movie, "-t", duration, "-vn", "-ac", "1",
                                     "-ar", "44100", "-f", "s16le", "-"))
    pixels = ffmpeg("-i", movie, "-t", duration, "-an", "-vf", "crop=1920:2:0:954",
                    "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
    lit = []
    for i in range(0, len(pixels), 1920 * 2 * 3):
        row = pixels[i:i+1920*3]
        lit.append(sum(max(c)-min(c)>95 for c in zip(row[::3], row[1::3], row[2::3])) >= 5)
    for j, t in enumerate(strikes):
        start = t - .5 if j else 0
        lo, hi = round(44100*start), round(44100*(t+.12))
        threshold = max(3, max(map(abs, audio[lo:hi])) * .035)
        sound = next(i for i in range(lo, hi) if abs(audio[i]) >= threshold)/44100
        key = next(i for i in range(round(start*60), len(lit)) if lit[i])/60
        print(f"sync {movie}: expected={t:.6f} key={key:.6f} audio={sound:.6f} diff_ms={(sound-key)*1000:.2f}")
        assert max(abs(sound-key), abs(key-t), abs(sound-t)) <= 1/60 + .0001


def fixture():
    # Three detached notes at 0, 2, 4 seconds, including a black key.
    track = bytearray()
    for i, pitch in enumerate([60, 66, 72]):
        track.extend([130, 104] if i else [0])
        track.extend([144, pitch, 110, 24, 128, pitch, 0])
    track.extend([0, 255, 47, 0])
    Path("probe.mid").write_bytes(bytes.fromhex("4d546864000000060000000100604d54726b")
                                   + len(track).to_bytes(4, "big") + track)
    subprocess.run(["target/release/piano", "black-midi", "probe.mid", "--fall-ms", "500",
                    "--keys", "88", "--no-header", "-o", "probe.mp4"], check=True)
    check_sync("probe.mp4", [.5, 2.5, 4.5])


def compare():
    results = {}
    for name, encoder, preset, crf in (("h264", "libx264", "slow", "21"),
                                        ("hevc", "libx265", "medium", "24")):
        path = name + ".mp4"
        ffmpeg("-i", "dense.mp4", "-an", "-c:v", encoder, "-preset", preset, "-crf", crf,
               "-maxrate", "18M", "-bufsize", "36M", "-pix_fmt", "yuv420p", path)
        log = subprocess.run(["ffmpeg", "-i", path, "-i", "dense.mp4", "-an",
                              "-lavfi", "ssim", "-f", "null", "-"], check=True,
                             stderr=subprocess.PIPE, text=True).stderr
        score = float(re.search(r"All:([0-9.]+)", log)[1])
        results[name] = (os.stat(path).st_size, score)
        print("Dense preview", name, results[name])
    # Favor broad player compatibility unless HEVC has a substantial advantage.
    size, quality = results["h264"]
    hsize, hquality = results["hevc"]
    choice = "hevc" if (hsize < .8*size and hquality >= quality-.003) or hquality > quality+.012 else "h264"
    print("Selected", choice)
    Path("codec").write_text(choice)


if __name__ == "__main__":
    if sys.argv[1] == "fixture":
        fixture()
    elif sys.argv[1] == "compare":
        compare()
    else:
        first = int(re.search(r"first strike (\d+) us", Path("stats").read_text())[1])
        check_sync(os.environ["OUT"], [first / 1000000])
