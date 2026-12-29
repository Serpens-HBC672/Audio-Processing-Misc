"""Cross-check one shared stem or reuse an existing vocal-check directory."""
import argparse
import json
from pathlib import Path

if __package__:
    from . import models, vocal_review
else:
    import models, vocal_review


def guide(game, rosvot):
    # compare flags every unmatched or ambiguous note, including many-to-one.
    report = vocal_review.compare(game, rosvot, tolerance=.08)
    flags = {flag["game"]["start"]: flag for flag in report["flags"] if flag["game"] is not None}
    notes = []
    timing_only = 0
    for n in sorted(game, key=lambda n: n["start"]):
        if n["dur"] < .09 or not 21 <= n["midi"] <= 108:
            continue
        flag = flags.get(n["start"])
        if flag:
            # A timing warning stays in the review. It need not veto the pitch of
            # a sustained tone with strong overlap and an unambiguous attack.
            if set(flag["issues"]) - {"onset", "duration"}:
                continue
            other, = flag["rosvot"]
            left, right = n["start"], other["start"]
            overlap = min(left + n["dur"], right + other["dur"]) - max(left, right)
            if (min(n["dur"], other["dur"]) < .2 or abs(left - right) > .18
                    or overlap < .6 * max(n["dur"], other["dur"])):
                continue
            timing_only += 1
        notes.append(dict(midi=n["midi"], start=n["start"], dur=n["dur"]))
    report["timing_only_accepted"] = timing_only
    report["eligible"] = len(notes)
    return {"schema": 1, "notes": notes}, report


def build(folder, device=None):
    if device is not None:
        stem = folder / "vocals.wav"
        if not stem.is_file():
            raise ValueError("Missing separated vocals.wav")
        # Each inference runs in its own verified interpreter. Never re-separate the mix.
        for name in ("game", "rosvot"):
            sub = folder / name
            sub.mkdir()
            models.execute(name, sub, device, vocal_stem=stem)
        first = folder / "game"
    else:
        # vocal-check stores GAME at the root, ROSVOT one level down.
        first = folder

    def read(path):
        return json.loads((path / "piano.json").read_text(encoding="utf-8"))["notes"]

    data, report = guide(read(first), read(folder / "rosvot"))
    if device is not None:
        with (folder / "vocal-review.json").open("x", encoding="utf-8") as stream:
            json.dump(report, stream, indent=2)
    with (folder / "lead-guide.json").open("x", encoding="utf-8") as stream:
        json.dump(data, stream, allow_nan=False)
    print("Vocal review: GAME {game_notes}, ROSVOT {rosvot_notes}, eligible {eligible}".format(**report))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--infer", choices=["auto", "cpu", "cuda"], help="Analyze vocals.wav instead of reusing vocal-check")
    args = parser.parse_args()
    build(args.folder.resolve(), args.infer)
