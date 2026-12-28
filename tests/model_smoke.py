"""CPU release smoke. The input is repeated, isolated A4, never a song."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET


def check(preset):
    weight_source = "upstream" if preset in ("pop", "band") else "release"
    binary = Path("target/release/piano.exe" if sys.platform == "win32" else "target/release/piano")
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder)
        audio = work / "single pitch.wav"
        subprocess.run(["ffmpeg", "-v", "error", "-i", "samples/salamander/A4.mp3",
                        "-af", "atrim=end=0.45,afade=t=out:st=0.35:d=0.1,apad=whole_dur=0.55,"
                        "aresample=44100,aloop=loop=19:size=24255", "-t", "11",
                        "-ar", "44100", "-ac", "1", audio], check=True)
        out = work / "out"
        choose = [binary, "--python", sys.executable, "choose"]
        subprocess.run([*choose, "--list", "--goal", "band"], check=True)
        args = [*choose, audio, "-o", out, "--device", "cpu", "--preset", preset,
                "--export", "midi,xml", "--seconds", "11", "--run"]
        if preset != "quick":
            args += ["--install", "--source", weight_source]
        subprocess.run(args, check=True)
        notes = json.loads((out / "piano.json").read_text())["notes"]
        assert notes and (out / "piano.mid").read_bytes()[:4] == b"MThd"
        assert ET.parse(out / "piano.musicxml").find(".//note/pitch") is not None
        if preset not in ("quick", "solo"):
            assert (out / "source.mid").read_bytes()[:4] == b"MThd"
        print(f"{preset}: {len(notes)} notes, pitches {sorted(set(n['midi'] for n in notes))}, MIDI + XML OK",
              flush=True)
        if preset == "instrument":
            score = work / "score"
            subprocess.run([*choose, out / "piano.mid", "--preset", "engrave", "-o", score,
                            "--install", "--source", weight_source, "--device", "cpu",
                            "--export", "xml", "--run"], check=True)
            assert ET.parse(score / "piano.musicxml").find(".//note/pitch") is not None
            print("Perf2Score: MusicXML OK", flush=True)
            # Exercise the complete release, including the 4-part backbone. This
            # verifies offline preparation, not inference by upstream stem tools.
            subprocess.run([*choose, "--preset", "full", "--source", "release", "--fetch"], check=True)
            subprocess.run([sys.executable, "tools/model_fetch.py", "--verify-only",
                            "tsumugi", "cover", "sheet", "perf2score"], check=True)
            print("Cover + SheetSage2: all 10 files verified offline")


if __name__ == "__main__":
    check(sys.argv[1])
