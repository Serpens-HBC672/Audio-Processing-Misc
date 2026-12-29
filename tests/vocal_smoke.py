"""Exercise a synthetic sustained vowel. Never download media for this test."""
from array import array
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
import wave
import xml.etree.ElementTree as ET


def vowel(path):
    sr = 44100
    samples = array("h")
    phase = 0.
    for i in range(sr * 4):
        t = i / sr
        phase += math.tau * (440 + 4 * math.sin(math.tau * 5 * t)) / sr
        pulse = t % 1
        amp = max(0., min(1., (pulse - .1) * 25, (.9 - pulse) * 15))
        val = sum(a * math.sin(phase * j) for j, a in enumerate([0, 1, .8, .4, .1, .2, .1]))
        samples.append(round(8500 * amp * val))
    with wave.open(str(path), "wb") as out:
        out.setparams((1, 2, sr, 0, "NONE", "NONE"))
        out.writeframes(samples.tobytes())


def syllables(path):
    """Synthesized counting speech resynthesized on A3. No song or reference notes."""
    import numpy as np
    import pyworld as pw
    import soundfile as sf
    subprocess.run(["espeak-ng", "-v", "cmn", "-s", "105", "-p", "63", "-w", path,
                    "一二三四五六七八"], check=True)
    voice, sr = sf.read(path)
    f0, t = pw.dio(voice, sr)
    f0 = pw.stonemask(voice, f0, t, sr)
    spectrum = pw.cheaptrick(voice, f0, t, sr)
    noise = pw.d4c(voice, f0, t, sr)
    pitched = np.where(f0 > 0, 220 + 2 * np.sin(math.tau * 5 * t), 0.)
    sf.write(path, pw.synthesize(pitched, spectrum, noise, sr), sr)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as d:
        wav, out = Path(d) / "vowel.wav", Path(d) / "result"
        if sys.argv[1] == "vocalparse":
            syllables(wav)
        else:
            vowel(wav)
        subprocess.run(["target/debug/piano", "choose", wav, "--preset", sys.argv[1],
                        "--device", "cpu", "--install", "--run", "--out", out,
                        "--export", "midi,xml"], check=True)
        for mid in ("source.mid", "piano.mid"):
            assert (out / mid).read_bytes().startswith(b"MThd")
        pitches = ET.parse(out / "piano.musicxml").findall(".//pitch")
        assert pitches, "Empty score"
        print("Synthetic test pitches", [(n.findtext("step"), n.findtext("alter"), n.findtext("octave"))
                                          for n in pitches[:20]])
        if sys.argv[1] == "vocal-check":
            result = json.loads((out / "vocal-review.json").read_text())
            assert result["game_notes"] and result["rosvot_notes"]
            print("Cross-check", result["game_notes"], result["rosvot_notes"], result["counts"])
            # Use real model predictions as the guide. The score is a controlled
            # stress case with fixed, known pulses independent of those predictions.
            subprocess.run([sys.executable, "tools/lead.py", out], check=True)
            guide = out / "lead-guide.json"
            print("Guide", guide.read_text(), "Review", result["flags"][:4], flush=True)
            dense = Path(d) / "dense.json"
            notes = [dict(midi=p, start=i + .1, dur=.8, vel=.75)
                     for i in range(4) for p in (40, 69, 91)]
            dense.write_text(json.dumps({"notes": notes}))
            dest = Path(d) / "protected"
            subprocess.run(["target/debug/piano", "convert", dense, "--playable",
                            "--vocal-guide", guide, "--export", "midi,xml", "-o", dest], check=True)
            report = json.loads((dest / "lead-report.json").read_text())
            print("Controlled lead protection", report, flush=True)
            assert report["final"]["lead"] > report["baseline"]["lead"]
            assert report["final"]["low_register"] == 4
