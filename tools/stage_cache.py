"""Verified checkpoints for Full-Fidelity and Audio-Fidelity workers. Only copy known output paths."""
import hashlib
import json
from pathlib import Path
import shutil

FILES = {
    "vocal-sheet": ("sheet-vocal.json",),
    "tsumugi": ("multitrack.mid","vocals.wav","vocal-fusion.json"),
    "game": ("game/piano.json","game/source.mid"),
    "rosvot": ("rosvot/piano.json","rosvot/source.mid"),
    "yourmt3": ("yourmt3/source.mid",),
    "transkun": ("transkun/piano.json",),
    "lyrics": ("lyrics-observations.json",),
    "audio-cover": ("multitrack.mid","source.mid","cover/multitrack_0.mid",
                    "vocal-reference.mid","vocal-review.json","vocal-reference.json",
                    "lead-guide.json","fidelity-guide.json","analysis.json","cover/worker-run.json"),
    "features": ("cover/input.sheetsage.json","cover/input.frames.npy"),
}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream,"sha256").hexdigest()


def save(out, manifest):
    temporary = out/"stages.json.tmp"
    temporary.write_text(json.dumps(manifest, indent=2),encoding="utf8")
    temporary.replace(out/"stages.json")


def begin(out, key, previous):
    if previous:
        prior = json.loads((Path(previous)/"stages.json").read_text(encoding="utf8"))
        if prior["key"] != key:
            raise ValueError("Checkpoint mismatch: recording, models, adapters or route changed")
    save(out,dict(key=key, completed={}))


def names(out, stage, key):
    paths = list(FILES[stage])
    if key.get("lyrics", {}).get("audio"):
        if stage in ("game", "rosvot"):
            paths.append(f"{stage}/raw-notes.json")
        if stage == "tsumugi":
            paths[0] = "multitrack-original.mid"
    if stage=="tsumugi":
        if "transkun" in key.get("checks",()):
            paths.append("piano-stem.wav")
        stems = sorted((out/"stems").glob("*.mid"))
        if not stems:
            raise ValueError("Missing pre-fusion stem MIDI files")
        paths.extend("stems/"+p.name for p in stems)
    return paths


def hashes(out, stage, key):
    files = {}
    for name in names(out,stage,key):
        path = out/name
        if not path.resolve().is_relative_to(out.resolve()) or not path.is_file() or path.stat().st_size==0:
            raise ValueError(f"Invalid stage output: {name}")
        files[name] = digest(path)
    return files


def complete(out, stage, device):
    if stage not in FILES:
        return
    manifest = json.loads((out/"stages.json").read_text(encoding="utf8"))
    if stage == "tsumugi" and manifest["key"].get("lyrics", {}).get("audio"):
        # The Cover worker will edit multitrack.mid in place.
        shutil.copyfile(out/"multitrack.mid", out/"multitrack-original.mid")
    if stage == "audio-cover":
        # Rust updates run.json after the export. Keep the worker's immutable copy.
        shutil.copyfile(out/"run.json", out/"cover/worker-run.json")
    manifest["completed"][stage] = dict(device=device,files=hashes(out,stage,manifest["key"]))
    save(out,manifest)


def restore(out, stage, previous):
    if not previous or stage not in FILES:
        return None
    src = Path(previous)
    prior = json.loads((src/"stages.json").read_text(encoding="utf8"))
    entry = prior["completed"].get(stage)
    if not entry:
        return None
    current = json.loads((out/"stages.json").read_text(encoding="utf8"))
    if current["key"] != prior["key"]:
        raise ValueError("Stage cache key changed")
    if hashes(src,stage,current["key"]) != entry["files"]:
        raise ValueError(f"Corrupt {stage} checkpoint")
    for name in entry["files"]:
        target = out/name
        target.parent.mkdir(exist_ok=True)
        shutil.copyfile(src/name,target)
    if stage == "tsumugi" and current["key"].get("lyrics", {}).get("audio"):
        shutil.copyfile(out/"multitrack-original.mid", out/"multitrack.mid")
    if stage == "audio-cover":
        report = json.loads((out/"cover/worker-run.json").read_text(encoding="utf8"))
        report["cache_hit"] = True
        report["restored_cover"] = True
        report.setdefault("original_seconds", report["seconds"])
        report["seconds"] = {}
        (out/"run.json").write_text(json.dumps(report, indent=2), encoding="utf8")
    complete(out,stage,entry["device"])
    return entry["device"]
