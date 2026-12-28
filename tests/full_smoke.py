"""Full CPU integration test. Only single-key samples and synthetic percussion."""
from array import array
import json
import math
from pathlib import Path
import random
import subprocess
import sys
import wave
import xml.etree.ElementTree as ET

OUT = Path("result")


def record():
    rate = 44100
    signal = [0.] * (rate * 12)
    rng = random.Random(24)
    cache = {}
    # Repeated calibration pattern: piano attacks, a bass oscillator and beat markers.
    def piano(key, at, gain, length):
        if key not in cache:
            raw = subprocess.check_output(["ffmpeg", "-v", "error", "-i",
                f"samples/salamander/{key}.mp3", "-ar", str(rate), "-ac", "1",
                "-t", "1.3", "-f", "f32le", "-"])
            cache[key] = array("f", raw)
        n = min(int(rate * length), len(signal)-at, len(cache[key]))
        for i in range(n):
            signal[at+i] += gain * cache[key][i] * min(1.0, (n-i)/2500)

    for beat in range(24):
        at = rate * beat // 2
        piano(("A4", "C5", "A4", "C4", "C5", "A4")[beat % 6], at, .82, .41)
        if beat % 2 == 0:
            piano("C4", at+230, .5, .75)
            piano("A3", at+450, .6, .8)
        for i in range(rate//2):
            t = i/rate
            bass = math.sin(math.tau * (55 if beat % 4 < 2 else 65.406) * t)
            signal[at+i] += .11*bass*math.exp(-5*t) + .16*math.sin(440*t)*math.exp(-34*t)
            signal[at+i] += rng.uniform(-1, 1)*(.09 if beat % 2 else .04)*math.exp(-60*t)
    scale = 27500 / max(map(abs, signal))
    with wave.open("probe.wav", "wb") as out:
        out.setparams((1, 2, rate, 0, "NONE", ""))
        out.writeframes(array("h", (round(x*scale) for x in signal)).tobytes())


def check_writer():
    # Exercise the compatibility writer even on hosts with working TorchCodec.
    import tempfile
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    import soundfile as sf
    import torch
    from tools.cover_worker import write_stem

    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "stereo.wav"
        signal = torch.tensor([[.1, .4, .8], [-.2, -.3, -.7]])
        write_stem(path, signal, 44100)
        audio, rate = sf.read(path, always_2d=True)
        assert rate == 44100 and audio.shape == (3, 2)
        assert abs(audio - signal.numpy().T).max() < 1/32768


def check():
    report = {}
    for name in ("multitrack.mid", "source.mid", "piano.mid"):
        count = subprocess.check_output(["node", "-e", """
const Midi = require('./src/mini-midi.cjs');
const m = new Midi(require('fs').readFileSync(process.argv[1]));
console.log(m.tracks.reduce((n,t) => n+t.notes.length, 0));
""", OUT / name], text=True)
        report[name] = int(count)
        assert int(count) > 0
    generated, = (OUT / "cover").glob("multitrack_*.mid")
    assert generated.read_bytes() == (OUT / "source.mid").read_bytes()
    grid = json.loads((OUT / "cover/input.sheetsage.json").read_text())
    report["beats"] = len(grid["beats"])
    assert report["beats"] >= 4 and grid["downbeats"]
    assert (OUT / "cover/input.frames.npy").stat().st_size > 128
    assert len(json.loads((OUT / "piano.json").read_text())["notes"]) == report["piano.mid"]
    score = ET.parse(OUT / "piano.musicxml")
    report["score_notes"] = len(score.findall(".//note/pitch"))
    assert report["score_notes"] > 0
    pdf = OUT / "piano.pdf"
    report["pages"] = int(subprocess.check_output(["models/runtimes/pdf-cpu/bin/python",
        "-c", "from pypdf import PdfReader; import sys; print(len(PdfReader(sys.argv[1]).pages))", pdf]))
    assert report["pages"] > 0
    with wave.open(str(OUT / "piano.wav")) as wav:
        assert wav.getsampwidth() == 2
        report["seconds"] = wav.getnframes()/wav.getframerate()
        assert max(map(abs, array("h", wav.readframes(wav.getnframes())))) > 100
    movie = OUT / "piano.mp4"
    info = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-of", "json",
        "-show_entries", "stream=codec_type,width,height:format=duration", movie]))
    assert {s["codec_type"] for s in info["streams"]} == {"audio", "video"}
    assert abs(float(info["format"]["duration"]) - report["seconds"]) < .2
    subprocess.run(["ffmpeg", "-v", "error", "-xerror", "-i", movie, "-f", "null", "-"], check=True)
    frames = subprocess.check_output(["ffmpeg", "-v", "error", "-i", movie, "-vf",
        "fps=2,scale=64:36", "-pix_fmt", "gray", "-f", "rawvideo", "-"])
    assert len(set(frames[i:i+2304] for i in range(0,len(frames),2304))) >= 3
    audio = subprocess.check_output(["ffmpeg", "-v", "error", "-i", movie, "-map", "0:a:0",
                                     "-ac", "1", "-ar", "16000", "-f", "s16le", "-"])
    assert max(map(abs, array("h", audio))) > 100
    report["video_seconds"] = float(info["format"]["duration"])
    report["streams"] = info["streams"]
    (OUT / "report.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report))


if __name__ == "__main__":
    {"input": record, "writer": check_writer, "check": check}[sys.argv[1]]()
