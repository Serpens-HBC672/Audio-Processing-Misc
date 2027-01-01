"""Evidence from the same vocal stem, before the Cover tokenizer sees any MIDI."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

if __package__:
    from . import gpu_plan, lyrics_plan, models
else:
    import gpu_plan, lyrics_plan, models


def write(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False, indent=2), encoding="utf8")


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def supported(note, f0):
    """Require absolute pitch, not pitch class. Include unvoiced frames in the denominator."""
    p, t, d = note
    frames = f0[round(t * 100):round((t + d) * 100)]
    if len(frames) < max(8, 80*d):
        return False
    center = 440 * 2**((p - 69) / 12)
    factor = 2**(.55 / 12)
    return sum(center / factor <= hz <= center * factor for hz in frames) >= .65 * len(frames)


def match(a, b):
    p, t, d = a
    q, u, length = b
    return (p == q and abs(t-u) <= .085
            and min(t+d, u+length) - max(t, u) >= .65 * max(d, length))


def select(game, rosvot, observations, cues, stars):
    f0 = observations["f0_hz"]
    aligned = []
    for line in observations["lines"]:
        for a, b, key in line.get("notes", []):
            event = [key, a, b-a]
            if (b-a >= .09 and any(min(b, v) - max(a, u) >= .5*(b-a) for u, v, _ in line["words"])
                    and supported(event, f0)):
                aligned.append(event)
    eligible = []
    for event in game:
        p, t, d = event
        if not (36 <= p <= 88 and .1 <= d <= 3 and supported(event, f0)):
            continue
        if cues and not any(c["start"]-.08 <= t < c["end"] for c in cues):
            continue
        corroborated = any(match(event, other) for other in rosvot)
        if stars:
            corroborated |= any(match(event, other) for other in aligned)
        elif cues:
            # Timing is never a pitch vote. A third observation from Tsumugi
            # is still required before we can promote a harmony note.
            corroborated |= d >= .16
        if corroborated:
            eligible.append(event)
    return aligned, eligible


def review(out, config, device):
    plan = dict(language=config["language"], stars=config["stars"], cues=[])
    if config["path"]:
        parsed = lyrics_plan.parse(Path(config["path"]))
        if parsed["sha256"] != config["sha256"]:
            raise ValueError("Lyrics changed after planning")
        plan["cues"] = parsed["cues"]
    stem = out / "vocals.wav"
    output = out / "lyrics-observations.json"
    env = dict(os.environ)
    env.setdefault("OMP_NUM_THREADS", "3")
    with tempfile.TemporaryDirectory() as tmp:
        request = Path(tmp) / "cues.json"
        write(request, plan)
        def command(target):
            return [models.interpreter("lyrics"), Path(__file__).with_name("lyrics_worker.py"),
                    stem, request, output, "--device", target]
        schedule = gpu_plan.scheduled()
        if schedule:
            gpu_plan.launch("lyrics", out, schedule, env, command, None)
        else:
            subprocess.run(command(device), env=env, check=True)
    obs = read(output)
    def infer(name):
        folder = out / name
        folder.mkdir()
        models.execute(name, folder, device, vocal_stem=stem, options=config if config.get("audio") else None)
        return [[n["midi"], n["start"], n["dur"]] for n in read(folder / "piano.json")["notes"]]
    game = infer("game")
    rosvot = infer("rosvot") if config["rosvot"] else []
    if config.get("audio"):
        reference = json.loads(subprocess.check_output([os.environ["PIANO_CLI"], "vocal-consensus", out]))
        write(out / "vocal-reference.json", reference)
        eligible = [[n["midi"], n["start"], n["dur"]] for n in reference["notes"]]
        aligned = []
    else:
        aligned, eligible = select(game, rosvot, obs, plan["cues"], config["stars"])
    guide = [dict(midi=p, start=t, dur=d) for p, t, d in eligible]
    write(out / "lead-guide.json", dict(schema=1, notes=guide))
    report = {k: v for k, v in config.items() if k != "path"}
    report.update(schema=1, game_notes=len(game), rosvot_notes=len(rosvot), eligible=len(guide),
                  stars_verified=aligned, timed_lines=len(plan["cues"]),
                  stars_lines=sum("words" in line for line in obs["lines"]),
                  voiced_seconds=sum(x > 0 for x in obs["f0_hz"]) / 100,
                  game_f0_supported=sum(supported(note, obs["f0_hz"]) for note in game))
    write(out / "vocal-review.json", report)
    print("Audio review" if config.get("audio") else "Lyric review", len(guide), "eligible,", report["stars_lines"], "aligned lines", flush=True)


def promote(out):
    """Change role only. Preserve ticks, velocity, pedals, tempo and total note count."""
    from symusic import Score
    path = out / "multitrack.mid"
    original = out / "multitrack-original.mid"
    shutil.copyfile(path, original)
    score = Score(str(path))
    seconds = score.to("second")
    report = read(out / "vocal-review.json")
    eligible = [(n["midi"], n["start"], n["dur"]) for n in read(out / "lead-guide.json")["notes"]]
    leads = [i for i,t in enumerate(score.tracks) if not t.is_drum and t.name.strip() == "melody"]
    occupied = [(n.time, n.end) for i in leads for n in seconds.tracks[i].notes]
    edits = []
    if len(leads) == 1:
        dest = score.tracks[leads[0]]
        for i, track in enumerate(score.tracks):
            if track.is_drum or track.name.strip() != "vocal_harmony":
                continue
            keep = []
            for tick, note in zip(track.notes, seconds.tracks[i].notes, strict=True):
                event = (note.pitch, note.time, note.duration)
                if (any(match(event, candidate) for candidate in eligible)
                        and not any(min(note.end, b) > max(note.time, a) for a, b in occupied)):
                    edits.append(event)
                    occupied.append((note.time, note.end))
                    if not report["report_only"]:
                        dest.notes.append(tick)
                        continue
                keep.append(tick)
            if len(keep) != len(track.notes):
                track.notes = keep
        if edits and not report["report_only"]:
            dest.notes.sort()
            score.dump_midi(str(path))
    report.update(melody_tracks=len(leads), promotion_candidates=edits,
                  promoted=0 if report["report_only"] else len(edits))
    write(out / "vocal-review.json", report)


def audit(out, score):
    notes = [(n.pitch, n.time, n.duration) for track in score.to("second").tracks for n in track.notes]
    guide = read(out / "lead-guide.json")["notes"]
    hits = sum(any(p == n["midi"] and abs(t-n["start"]) <= .1 for p,t,_ in notes) for n in guide)
    return dict(notes=len(notes), below_c2=sum(p < 36 for p,_,_ in notes),
                above_c7=sum(p > 96 for p,_,_ in notes), shorter_than_50ms=sum(d < .05 for _,_,d in notes),
                longer_than_5s=sum(d > 5 for _,_,d in notes),
                eligible=len(guide), exact_pitch_within_100ms=hits)
