#!/usr/bin/env python3
"""Compare polyphonic note candidates against a time-aligned melody f0 track.

Reference CSV has two columns (time in seconds, frequency in Hz; zero = unvoiced).
Candidate JSON is the output of tools/transcribe.mjs. This is a frame diagnostic,
not a note onset/offset benchmark. No estimated alignment or octave folding is applied
to the strict pitch score.
"""
import argparse
import csv
import heapq
import json
import math
from pathlib import Path


def number(value):
    result = float(value)
    if not math.isfinite(result):
        raise ValueError("Expected finite number")
    return result


def read_reference(stream):
    previous = -1.0
    result = []
    for row in csv.reader(stream):
        if not row:
            continue
        if len(row) != 2:
            raise ValueError("Expected two reference columns: seconds,hertz")
        t, f = map(number, row)
        if not (0 <= t and t > previous and f >= 0):
            raise ValueError("Reference times must increase; frequency must be nonnegative")
        previous = t
        result.append((t, f))
    return result


def candidate_notes(values):
    notes = []
    for n in values:
        t, duration, pitch, strength = (number(n[k]) for k in ("start", "dur", "midi", "vel"))
        end = number(t + duration)
        if t < 0 or duration <= 0 or end <= t or pitch != int(pitch) or not 0 <= pitch <= 127 or not 0 <= strength <= 1:
            raise ValueError("Invalid note")
        notes.append((t, end, int(pitch), strength))
    return sorted(notes)


def evaluate(reference, notes, start, end, tolerance=50):
    """Single melody baseline: strongest active note, then most recent note.

    The pitch-candidate ceiling asks if *any* active note matches, using the
    known reference to diagnose retrieval. It is not a selectable system output.
    """
    active = [0] * 128
    ending, ranking, expired = [], [], set()
    i = 0
    frames = voiced = predicted = shared = strict = chroma = ceiling = 0
    for t, freq in reference:
        if t < start:
            continue
        if t >= end:
            break
        while i < len(notes) and notes[i][0] <= t:
            onset, offset, pitch, strength = notes[i]
            active[pitch] += 1
            heapq.heappush(ending, (offset, i, pitch))
            heapq.heappush(ranking, (-strength, -onset, pitch, i))
            i += 1
        while ending and ending[0][0] <= t:
            _, j, pitch = heapq.heappop(ending)
            active[pitch] -= 1
            expired.add(j)
        while ranking and ranking[0][3] in expired:
            expired.remove(heapq.heappop(ranking)[3])
        frames += 1
        voiced += freq > 0
        predicted += bool(ranking)
        if not freq or not ranking:
            continue
        shared += 1
        reference_midi = 69 + 12 * (math.log2(freq) - math.log2(440))
        delta = 100 * (ranking[0][2] - reference_midi)
        strict += abs(delta) <= tolerance + 1e-9
        chroma += abs(math.remainder(delta, 1200)) <= tolerance + 1e-9
        near = range(max(0, math.ceil(reference_midi - tolerance / 100 - 1e-11)),
                     min(127, math.floor(reference_midi + tolerance / 100 + 1e-11)) + 1)
        ceiling += any(active[p] for p in near)
    if not frames:
        raise ValueError("No reference frames in requested interval")

    def ratio(a, b):
        return a / b if b else None

    return dict(frames=frames, voiced_reference=voiced, voiced_prediction=predicted,
                both_voiced=shared, strict_hits=strict, chroma_hits=chroma,
                candidate_hits=ceiling, raw_pitch_accuracy=ratio(strict, voiced),
                raw_chroma_accuracy=ratio(chroma, voiced),
                candidate_pitch_coverage=ratio(ceiling, voiced),
                voicing_recall=ratio(shared, voiced),
                voicing_false_alarm=ratio(predicted - shared, frames - voiced),
                overall_accuracy=ratio(strict + frames - voiced - predicted + shared, frames))


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("reference", type=Path)
    cli.add_argument("candidates", type=Path, nargs="+")
    cli.add_argument("--start", type=number, default=0)
    cli.add_argument("--end", type=number, required=True)
    cli.add_argument("--tolerance", type=number, default=50)
    args = cli.parse_args()
    if not (0 <= args.start < args.end and 0 < args.tolerance <= 100):
        cli.error("Invalid time or tolerance range")
    with args.reference.open(newline="") as stream:
        reference = read_reference(stream)
    for file in args.candidates:
        data = json.loads(file.read_text(encoding="utf-8"))
        result = evaluate(reference, candidate_notes(data["notes"]), args.start, args.end, args.tolerance)
        print(json.dumps(dict(input=str(file), interval=[args.start, args.end],
                              tolerance_cents=args.tolerance, **result)))


if __name__ == "__main__":
    main()
