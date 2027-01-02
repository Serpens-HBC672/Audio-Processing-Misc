"""Apply the Rust reference to a copy of the pre-Cover score, in original ticks."""
from bisect import bisect_right
from collections import Counter
import json
import shutil
from statistics import median


def seconds_to_ticks(score):
    # MIDI's implicit initial tempo is 120 BPM. Preserve all later tempo changes.
    times, ticks, rates = [0.], [0], [score.tpq * 2.]
    for tempo in sorted(score.tempos, key=lambda t: t.time):
        times.append(times[-1] + (tempo.time - ticks[-1]) / rates[-1])
        ticks.append(tempo.time)
        rates.append(score.tpq * 1_000_000 / tempo.mspq)

    def tick(seconds):
        i = bisect_right(times, seconds) - 1
        return ticks[i] + round((seconds - times[i]) * rates[i])
    return tick


def rebuild(out):
    from symusic import Note, Score, Track
    path = out / "multitrack.mid"
    original = out / "multitrack-original.mid"
    if (out / "stages.json").exists() and original.is_file():
        # A CUDA retry may follow a partially completed first pass.
        shutil.copyfile(original, path)
    else:
        shutil.copyfile(path, original)
    score = Score(str(original))
    tick = seconds_to_ticks(score)
    report_path = out / "vocal-review.json"
    report = json.loads(report_path.read_text(encoding="utf8"))
    reference = json.loads((out / "vocal-reference.json").read_text(encoding="utf8"))
    leads = [t for t in score.tracks if not t.is_drum and t.name.strip() == "melody"]
    harmonies = [t for t in score.tracks if not t.is_drum and t.name.strip() == "vocal_harmony"]
    if not leads:
        score.tracks.append(Track(name="melody"))
        leads = [score.tracks[-1]]
    lead = leads[0]
    old = list(lead.notes)
    velocity = int(median(n.velocity for n in old)) if old else 76
    ref = Score(str(original))
    ref.tracks = [Track(name="melody")]
    actions = []
    replaced = set()
    additions = []
    promoted = set()
    # Reference events are sorted and disjoint. Original melody attacks may
    # overlap. Do not erase a phrase to make a single detector event fit.
    order = sorted(range(len(old)), key=lambda i: old[i].time)
    cursor, active = 0, []
    for n in reference["notes"]:
        a = tick(n["start"])
        b = tick(n["start"] + n["dur"])
        p = n["midi"]
        row = dict(time=n["start"], midi=p, source=n["source"])
        actions.append(row)
        if b <= a:
            row["action"] = "sub_tick"
            continue
        ref.tracks[0].notes.append(Note(a, b-a, p, velocity))
        while cursor < len(order) and old[order[cursor]].time < b:
            active.append(order[cursor])
            cursor += 1
        active = [i for i in active if old[i].end > a]
        if len(leads) != 1 or len(active) > 1:
            row["action"] = "polyphonic"
            continue
        v = velocity
        if active:
            i = active[0]
            prior = old[i]
            if i in replaced or min(b, prior.end)-max(a, prior.time) < .70 * max(b-a, prior.duration):
                row["action"] = "boundary_conflict"
                continue
            if prior.pitch != p and not (n["agrees"] and n["f0_fraction"] >= .8 and not n["conflict"]):
                row["action"] = "pitch_conflict"
                continue
            if (prior.time, prior.end, prior.pitch) == (a,b,p):
                row["action"] = "kept"
                continue
            row["previous"] = [prior.time, prior.duration, prior.pitch]
            v = prior.velocity
        # Avoid doubling a same-pitch harmony. Promote only an unambiguous
        # matching note. Other pitches and all instrumental parts are untouched.
        same = [(i,j,h) for i,t in enumerate(harmonies) for j,h in enumerate(t.notes)
                if h.pitch == p and h.time < b and h.end > a]
        if same:
            i,j,h = same[0]
            if len(same) != 1 or min(b,h.end)-max(a,h.time) < .7 * max(b-a,h.duration):
                row["action"] = "harmony_conflict"
                continue
            promoted.add((i,j))
            v = h.velocity if not active else v
        if active:
            replaced.add(active[0])
            row["action"] = "retimed" if prior.pitch == p else "corrected"
        else:
            row["action"] = "promoted" if same else "inserted"
        additions.append(Note(a,b-a,p,v))

    ref.dump_midi(str(out / "vocal-reference.mid"))
    apply = bool(additions) and not report["report_only"]
    if apply:
        lead.notes = [n for i,n in enumerate(old) if i not in replaced] + additions
        lead.notes.sort()
        for i,t in enumerate(harmonies):
            t.notes = [n for j,n in enumerate(t.notes) if (i,j) not in promoted]
        score.dump_midi(str(path))
    report.update(reference={k:v for k,v in reference.items() if k != "notes"},
                  actions=actions, counts=dict(Counter(row["action"] for row in actions)),
                  applied=len(additions) if apply else 0, promoted=len(promoted) if apply else 0)
    report_path.write_text(json.dumps(report, indent=2, allow_nan=False), encoding="utf8")
    print("Audio-Fidelity pre-Cover", report["counts"], "applied", report["applied"], flush=True)
