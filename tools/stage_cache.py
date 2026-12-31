"""Verified checkpoints for expensive Full-Fidelity workers. Only copy known output paths."""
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
    complete(out,stage,entry["device"])
    return entry["device"]
