#!/usr/bin/env python3
"""Evaluate on local GuitarSet 1.1 mic WAVs and the original annotation.zip (no audio bundled)."""
import argparse
import json
import pathlib
import re
import subprocess
import tempfile
import time
import zipfile

REPO = pathlib.Path(__file__).resolve().parent.parent
PITCH = dict(zip("CDEFGAB", [0, 2, 4, 5, 7, 9, 11]))
SUFFIX = {"maj": "", "min": "m", "maj7": "maj7", "min7": "m7", "7": "7", "dim": "dim", "aug": "aug"}

def root(symbol):
    if not symbol:
        return None
    match = re.match(r"^([A-G])([#b]?)", symbol)
    return ((PITCH[match[1]] + {"": 0, "#": 1, "b": -1}[match[2]]) % 12
            if match else None)

def simple(label):
    match = re.fullmatch(r"([A-G][#b]?):(maj|min|maj7|min7|7|dim|aug)(?:/1)?", label)
    return (root(match[1]), SUFFIX[match[2]]) if match else None

def guess(label):
    low = root(label)
    return (low, re.sub(r"^[A-G][#b]?", "", label)) if low is not None else None

def evaluate(archive, wav, out, engine="fft"):
    name = wav.name.removesuffix("_mic.wav")
    jam = json.loads(archive.read(name + ".jams"))
    tracks = jam["annotations"]
    beats = next(x["data"] for x in tracks if x["namespace"] == "beat_position")
    (tempo,) = next(x["data"] for x in tracks if x["namespace"] == "tempo")
    (lead, performed) = [x["data"] for x in tracks if x["namespace"] == "chord"]
    bpm = tempo["value"]
    meter = beats[0]["value"]["num_beats"]
    downs = [b["time"] for b in beats if b["value"]["position"] == 1]
    width = meter*60/bpm
    if (beats[0]["value"]["beat_units"] != 4 or
            any(abs(x-downs[0]-i*width) > .05 for i, x in enumerate(downs))):
        raise ValueError(f"{name}: not a constant quarter-note grid")
    start = time.perf_counter()
    grid_args = ["--bpm", str(bpm), "--bars", str(len(downs)), "--meter", str(meter),
                 "--audio-offset", str(downs[0])]
    if engine == "bp":
        note_prefix = out.with_suffix(".notes")
        subprocess.run(["node", str(REPO/"tools/transcribe.mjs"), str(wav), str(note_prefix),
                        "--max-seconds", str(min(600, max(1, downs[0]+len(downs)*width)))],
                       check=True, stdout=subprocess.DEVNULL)
        split = time.perf_counter()
        cmd = [str(REPO/"tools/draft-chords-from-notes.mjs"), str(note_prefix)+".json"]
    else:
        split = start
        cmd = [str(REPO/"tools/draft-chords.mjs"), str(wav)]
    subprocess.run(["node", *cmd, str(out), *grid_args], check=True, stdout=subprocess.DEVNULL)
    draft = json.loads(out.read_text())
    result = dict(name=name, seconds=round(width*len(downs), 3),
                  runtimeMs=round((time.perf_counter()-start)*1000), bars=len(downs),
                  suggested=0, flagged=0, rootHit=0, rootTop3=0,
                  exactEligible=0, exactHit=0, unflagged=0, unflaggedRootHit=0)
    if engine == "bp":
        result["transcribeMs"] = round((split-start)*1000)
    def label_during_bar(labels, begin):
        overlaps = [(min(begin+width, x["time"]+x["duration"])-max(begin, x["time"]), x["value"])
                    for x in labels]
        overlap, label = max(overlaps)
        # No one-symbol judgement if the label changes inside the supplied bar.
        return label if overlap >= width-.05 else None
    result["rootEligible"] = 0
    for row, begin in zip(draft["review"], downs, strict=True):
        expected_root = root(label_during_bar(lead, begin))
        label = label_during_bar(performed, begin)
        exact = simple(label) if label else None
        proposed = row["suggested"]
        result["suggested"] += bool(proposed)
        result["flagged"] += bool(row["flags"])
        eligible = expected_root is not None
        root_hit = eligible and root(proposed) == expected_root
        result["rootEligible"] += eligible
        result["rootHit"] += root_hit
        result["rootTop3"] += eligible and bool(proposed) and expected_root in map(root,row["alternatives"])
        result["exactEligible"] += exact is not None
        result["exactHit"] += exact is not None and guess(proposed) == exact
        result["unflagged"] += eligible and not row["flags"]
        result["unflaggedRootHit"] += root_hit and not row["flags"]
    return result

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("annotation_zip", type=pathlib.Path)
    parser.add_argument("mic_wav", type=pathlib.Path, nargs="+")
    parser.add_argument("--engine", choices=["fft","bp"], default="fft")
    args = parser.parse_args()
    rows = []
    with zipfile.ZipFile(args.annotation_zip) as archive, tempfile.TemporaryDirectory() as tmp:
        for i, wav in enumerate(args.mic_wav):
            if not wav.name.endswith("_mic.wav"):
                parser.error(f"Expected GuitarSet *_mic.wav: {wav}")
            rows.append(evaluate(archive, wav, pathlib.Path(tmp)/f"{i}.json", args.engine))
    totals = {k: round(sum(row[k] for row in rows), 3) for k in rows[0] if k != "name"}
    print(json.dumps({"totals":totals, "recordings":rows}, indent=2))

if __name__ == "__main__":
    main()
