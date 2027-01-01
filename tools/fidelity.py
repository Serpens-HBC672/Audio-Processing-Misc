"""Transport independent observations in recording seconds. Rust owns alignment and edits."""
import json
from pathlib import Path
import shutil
import subprocess
import sys


def evidence(out, annotation, score, checks, lyrics=None):
    from symusic import Score
    from piano_cover.source import INSTRUMENTS, track_instrument

    lanes = {k: [] for k in ("game", "rosvot", "voice", "sung", "played", "band", "bass",
                              "yourmt3", "transkun")}
    def add(lane, pitch, start, duration):
        # Staccato keyboard/guitar evidence often lasts only 40–50 ms.
        floor = .055 if lane in {"game","rosvot","voice","sung"} else .020
        if 21 <= pitch <= 108 and 0 <= start < 600 and duration >= floor:
            lanes[lane].append([int(pitch), float(start), float(min(duration, 601-start))])

    def read(name):
        for n in json.loads((out/name/"piano.json").read_text(encoding="utf8"))["notes"]:
            add(name, n["midi"], n["start"], n["dur"])

    read("game")
    if not lyrics or lyrics["rosvot"]:
        read("rosvot")
    if lyrics and lyrics.get("audio"):
        # Audit separately. A derivative of GAME/ROSVOT must not vote again.
        lanes["reference"] = []
        for n in json.loads((out / "vocal-reference.json").read_text(encoding="utf8"))["notes"]:
            add("reference", n["midi"], n["start"], n["dur"])
    if lyrics and lyrics["stars"]:
        lanes["stars"] = []
        report = json.loads((out / "vocal-review.json").read_text(encoding="utf8"))
        for p,t,d in report["stars_verified"]:
            add("stars", p, t, d)
    for n in annotation["melody"]:
        add("sung" if n["track"] == 0 else "played", n["pitch"], n["start"], n["end"]-n["start"])

    def tracks(midi, source):
        for t in midi.tracks:
            kind = INSTRUMENTS[track_instrument(t.name)]
            if t.is_drum or kind in {"drums", "choir", "vocal_harmony", "timpani", "sound_fx", "percussive_fx"}:
                continue
            if source == "voice" and kind != "melody":
                continue
            if source != "voice" and (kind == "melody" or "vocal" in t.name.lower()):
                continue
            lane = "bass" if source == "band" and kind.endswith("_bass") else source
            for n in t.notes:
                add(lane, n.pitch, n.time, n.duration)

    tracks(score, "band")
    # Never count the fused track as a second vote for SheetSage.
    for path in sorted((out/"stems").glob("*_vocals.mid")):
        tracks(Score(str(path)).to("second"), "voice")
    if "yourmt3" in checks:
        tracks(Score(str(out/"yourmt3/source.mid")).to("second"), "yourmt3")
    if "transkun" in checks:
        read("transkun")
    print("Independent observations", {k: len(v) for k,v in lanes.items()}, flush=True)
    return dict(schema=3, **lanes)


def verify(out, device, checks):
    import models
    import gpu_plan
    import os
    for name in checks:
        folder = out/name
        folder.mkdir()
        if name == "yourmt3":
            shutil.copyfile(out/"input.wav", folder/"input.wav")
            try:
                models.execute(name, folder, device)
            finally:
                (folder/"input.wav").unlink()
        elif name == "transkun":
            args = [models.interpreter(name), Path(__file__).with_name("transkun_piano.py"),
                    out/"piano-stem.wav", folder/"piano.json"]
            policy = gpu_plan.scheduled()
            if policy:
                gpu_plan.launch(name,out,policy,os.environ,lambda target:args,None)
            else:
                subprocess.run(args, check=True)
        else:
            raise ValueError("Unknown verifier")


if __name__ == "__main__":
    verify(Path(sys.argv[1]), sys.argv[2], sys.argv[3:])
