"""Bound Cover's second-based pickup events before symusic converts them to ticks."""
import math
import tempfile
from pathlib import Path


def select_device(torch, requested):
    if requested == "cpu":
        return "cpu"
    if torch.cuda.is_available() and torch.cuda.device_count() > 0:
        return "cuda"
    if requested == "cuda":
        raise RuntimeError("CUDA unavailable in Cover interpreter")
    return "cpu"


def normalize_pickup(score):
    """Keep the last value per CC at time zero and preserve note release times."""
    stats = dict(early_controls=0, coalesced=0, clipped_notes=0, before_start=0)
    for track in score.tracks:
        controls = list(track.controls)
        if any(c.time < 0 for c in controls):
            initial, later = {}, []
            for c in sorted(controls, key=lambda c: c.time):
                if c.time <= 0:
                    stats["early_controls"] += int(c.time < 0)
                    stats["coalesced"] += int(c.number in initial)
                    c.time = 0.
                    initial[c.number] = c
                else:
                    later.append(c)
            track.controls = [*initial.values(), *later]
        if any(n.time < 0 for n in track.notes):
            kept = []
            for n in track.notes:
                if n.time < 0:
                    end = n.end
                    if end <= 0:
                        stats["before_start"] += 1
                        continue
                    n.time = 0.
                    n.duration = end
                    stats["clipped_notes"] += 1
                kept.append(n)
            track.notes = kept
    return stats


def validate(score, phase, allow_pickup=False):
    floor = -math.inf if allow_pickup else 0.
    count = 0
    for i, t in enumerate(score.tracks):
        for c in t.controls:
            if not math.isfinite(c.time) or not floor <= c.time <= 601:
                raise ValueError(f"{phase}: track {i} CC{c.number} at {c.time}s outside timeline")
        for n in t.notes:
            if not (math.isfinite(n.time) and math.isfinite(n.duration)
                    and floor <= n.time < n.end <= 601):
                raise ValueError(f"{phase}: track {i} note {n.pitch} at {n.time}s ending {n.end}s")
            count += 1
    if not count:
        raise ValueError(f"{phase}: empty Cover score")
    return count


def export(score, dest):
    from symusic import Score
    validate(score, "Cover", allow_pickup=True)
    stats = normalize_pickup(score)
    expected = validate(score, "normalized Cover")
    with tempfile.TemporaryDirectory(dir=dest.parent) as folder:
        part = Path(folder) / "candidate.mid"
        score.dump_midi(str(part))
        actual = validate(Score(str(part)).to("second"), "MIDI readback")
        if actual != expected:
            raise ValueError(f"MIDI readback changed note count: {expected} -> {actual}")
        part.replace(dest)
    if any(stats.values()):
        print("Normalized Cover pickup", stats, flush=True)
    return stats
