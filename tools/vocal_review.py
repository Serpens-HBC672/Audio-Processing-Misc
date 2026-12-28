"""Flag disagreements between independently transcribed monophonic vocal takes."""
from collections import Counter
import json
from pathlib import Path
import sys


def compare(game, rosvot, tolerance=.08):
    a, b = [sorted(items, key=lambda n: n["start"]) for items in (game, rosvot)]
    matches = [[] for _ in a]
    reverse = [[] for _ in b]
    # Both routes are monophonic. Ignore short overlaps from boundary jitter.
    j = 0
    for i, left in enumerate(a):
        t = left["start"]
        while j < len(b) and b[j]["start"] + b[j]["dur"] <= t:
            j += 1
        k = j
        while k < len(b) and b[k]["start"] < t + left["dur"]:
            right = b[k]
            u = right["start"]
            common = min(t + left["dur"], u + right["dur"]) - max(t, u)
            if common >= .5 * min(left["dur"], right["dur"]):
                matches[i].append(k)
                reverse[k].append(i)
            k += 1
    flags = []
    for i, left in enumerate(a):
        peers = [b[k] for k in matches[i]]
        issues = []
        if not peers:
            issues.append("game_only")
        if len(peers) > 1:
            issues.append("more_rosvot_attacks")
        if any(len(reverse[k]) > 1 for k in matches[i]):
            issues.append("more_game_attacks")
        for other in peers:
            delta = abs(left["midi"] - other["midi"])
            if delta:
                issues.append("octave" if delta % 12 == 0 else "pitch")
            if abs(left["start"] - other["start"]) > tolerance:
                issues.append("onset")
            if abs(left["dur"] - other["dur"]) > tolerance:
                issues.append("duration")
        if issues:
            flags.append(dict(time=left["start"], issues=sorted(set(issues)), game=left, rosvot=peers))
    for k, right in enumerate(b):
        if not reverse[k]:
            flags.append(dict(time=right["start"], issues=["rosvot_only"], game=None, rosvot=[right]))
    return dict(game_notes=len(a), rosvot_notes=len(b), tolerance_seconds=tolerance,
                counts=dict(Counter(issue for row in flags for issue in row["issues"])),
                flags=sorted(flags, key=lambda row: row["time"]))


def write_report(game, rosvot):
    def read(folder):
        return json.loads((folder / "piano.json").read_text(encoding="utf-8"))["notes"]
    report = compare(read(game), read(rosvot))
    output = game / "vocal-review.json"
    output.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"{len(report['flags'])} vocal review points → {output}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("usage: python tools/vocal_review.py GAME_DIR ROSVOT_DIR")
    write_report(Path(sys.argv[1]), Path(sys.argv[2]))
