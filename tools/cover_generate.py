"""Run all requested V2 takes in one verified Cover interpreter."""
import json
import os
from pathlib import Path
import sys
import time

from cover_profiles import digest, write_json
import cover_midi


def main(home, out):
    sys.path.insert(0, str(home / "tsumugi-piano-cover"))
    import torch
    from symusic import Score
    from piano_cover.generate import (CoverParams, analyze_audio, generate_covers,
                                      load_cover, prepare_source, score_for_cover, set_sheetsage_beats)
    from piano_cover.metrics import sync_metrics

    job = json.loads((out / "cover-request.json").read_text(encoding="utf-8"))
    timings = job["timings"]
    device = torch.device(cover_midi.select_device(torch, os.getenv("PIANO_STAGE_DEVICE")))
    start = time.monotonic()
    analyzing = sys.argv[3:] == ["--features"]
    model = load_cover(home / "v2", device=torch.device("cpu") if analyzing else device)
    timings["load"] = time.monotonic()-start
    controls = ("dynamics", "density", "fill", "above", "span")
    cfg = model.decoder.config
    count = cfg.dynamics_columns if model.planner is not None and cfg.dynamics_bins else 0
    unsupported = controls[count:]
    if unsupported:
        print("Inactive Planner controls:", unsupported, file=sys.stderr)
    start = time.monotonic()
    folder = out / "cover"
    if not job["cached"] and not job.get("features_ready"):
        analyze_audio(out / "input.wav", model, folder, str(home / "sheet-model"), device)
    if analyzing:
        return
    midi = out / "multitrack.mid"
    sheet = folder / "input.sheetsage.json"
    frames = folder / "input.frames.npy"
    lyrics = job["key"].get("lyrics")
    if lyrics and not job["cached"]:
        if lyrics.get("audio"):
            from audio_fidelity import rebuild
            rebuild(out)
        else:
            from lyrics_review import promote
            promote(out)
    source = prepare_source(midi, model.tokenizer, model.config, sheet, frames)
    annotation = json.loads(sheet.read_text(encoding="utf-8"))
    score = Score(str(midi)).to("second")
    timings["prepare"] = time.monotonic()-start
    if job.get("review") and not job["cached"]:
        from fidelity import evidence
        write_json(out / "fidelity-guide.json", evidence(out, annotation, score, job["checks"], lyrics))
    analysis = dict(key=job["key"], files={p:digest(out / p) for p in job["paths"]})
    write_json(out / "analysis.json", analysis)
    report = dict(schema=1, analysis=analysis, cache_hit=job["cached"], seconds=timings,
                  device=str(device), torch=torch.__version__, inactive=unsupported, takes={})
    for style, values in job["styles"].items():
        target = out if len(job["styles"]) == 1 else out / style
        if target != out:
            target.mkdir()
        values = dict(values)
        seed = values.pop("seed")
        torch.manual_seed(seed)
        params = CoverParams(**values)
        if style == "fidelity" and source.grid is None:
            params.onset_bias = 4.
        start = time.monotonic()
        print("Generating", style, values, flush=True)
        take, = generate_covers(model, source, params)
        result = score_for_cover(model.tokenizer, take.events, score)
        set_sheetsage_beats(result, annotation)
        pickup = cover_midi.export(result, target / "source.mid")
        if target == out:
            import shutil
            shutil.copyfile(target / "source.mid", folder / "multitrack_0.mid")
        metrics = sync_metrics(take.events, source.rows, model.tokenizer.config.frame_rate)
        timings[style] = time.monotonic()-start
        report["takes"][style] = dict(params=vars(params), seed=seed, metrics=metrics, pickup=pickup,
                                       sha256=digest(target / "source.mid"))
        if lyrics:
            from lyrics_review import audit
            name = "audio_audit" if lyrics.get("audio") else "lyrics_audit"
            report["takes"][style][name] = audit(out, result)
        print("Cover metrics", style, metrics, flush=True)
        write_json(out / "run.json", report)


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
