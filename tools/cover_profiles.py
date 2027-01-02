"""Cover V2 configuration and verified, explicit reuse. No ML dependencies."""
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import time
import wave

if __package__:
    from .model_code import COMMITS
    from .model_fetch import SOURCES
else:
    from model_code import COMMITS
    from model_fetch import SOURCES

STYLES = {
    "legacy": dict(dynamics=1., density=1., fill=0., above=0., span=0.),
    "fidelity": dict(dynamics=1., density=1., fill=-.5, above=0., span=0.,
                     source_cfg=2.5, temperature=.8, top_p=.85),
}
DEFAULTS = dict(source_cfg=2., temperature=1., top_p=.9, seed=0)
KEYS = (*DEFAULTS, *STYLES["legacy"])
COVER_MODELS = ("tsumugi-cover", "tsumugi-vocal")


def profiles(options):
    names = options.get("compare_styles") or [options.get("style") or "legacy"]
    if (not names or any(n not in STYLES for n in names) or (options.get("compare_styles") and len(names) != 2) or len(set(names)) != len(names)
            or options.get("compare_styles") and (options.get("style") or len(names) < 2)):
        raise ValueError("Choose one style or compare legacy,fidelity")
    overrides = {k: options[k] for k in KEYS if options.get(k) is not None}
    for k, v in overrides.items():
        if not math.isfinite(v) or abs(v) > (2**32-1 if k == "seed" else 10):
            raise ValueError(f"Invalid {k}")
        if k in ("source_cfg", "dynamics", "density", "seed") and v < 0:
            raise ValueError(f"Negative {k}")
        if (k == "temperature" and v <= 0) or (k == "top_p" and not 0 < v <= 1):
            raise ValueError(f"Invalid {k}")
    return {n: {**DEFAULTS, **STYLES[n], **overrides} for n in names}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def identity(wav, model, device, review):
    h = hashlib.sha256()
    with wave.open(str(wav)) as stream:
        if (stream.getnchannels(), stream.getframerate(), stream.getsampwidth()) != (2, 44100, 2):
            raise ValueError("Expected stereo 44.1 kHz PCM16")
        while block := stream.readframes(65536):
            h.update(block)
    groups = ["tsumugi", "sheet", "cover"] + (["game", "rosvot"] if review else [])
    scripts = ["cover_worker.py"] + (["lead.py", "vocal_review.py", "vocal_worker.py"] if review else [])
    return dict(schema=1, pcm_sha256=h.hexdigest(), model=model, device=device,
                language=os.getenv("PIANO_GAME_LANGUAGE", "auto") if review else None,
                commits={k: COMMITS[k] for k in ["tsumugi", "tsumugi-piano-cover"] + (["ROSVOT"] if review else [])},
                weights={k: SOURCES[k][2] for k in groups},
                adapters={k: digest(Path(__file__).with_name(k)) for k in scripts})


def artifacts(model, review):
    paths = ["multitrack.mid", "cover/input.sheetsage.json", "cover/input.frames.npy"]
    if model == "tsumugi-vocal":
        paths.append("vocal-fusion.json")
    if review:
        paths.extend(["lead-guide.json", "vocal-review.json"])
    return paths


def reuse(root, out, key, names):
    previous = json.loads((root / "analysis.json").read_text(encoding="utf-8"))
    if previous["key"] != key:
        raise ValueError("Analysis mismatch (recording, model, device, language or version)")
    for name in names:
        src = root / name
        if not src.is_file() or not src.resolve().is_relative_to(root.resolve()) or digest(src) != previous["files"][name]:
            raise ValueError(f"Invalid cached analysis: {name}")
    for name in names:
        dst = out / name
        dst.parent.mkdir(exist_ok=True)
        shutil.copyfile(root / name, dst)


def write_json(path, obj):
    path.write_text(json.dumps(obj, indent=2, allow_nan=False), encoding="utf-8")


def generate(model, out, device, opts, run, home, repo):
    settings = profiles(opts)
    review = bool(opts.get("review"))
    key = identity(out / "input.wav", model, device, review)
    paths = artifacts(model, review)
    lyrics = json.loads(opts["lyrics_config"]) if opts.get("lyrics_config") else None
    if lyrics:
        if not review or list(settings) != ["fidelity"] or opts.get("reuse_analysis"):
            raise ValueError("Lyric review requires a fresh fidelity run")
        key["lyrics"] = {k: v for k,v in lyrics.items() if k != "path"}
        key["language"] = lyrics["language"]
        key["commits"]["STARS"] = COMMITS["STARS"]
        if not lyrics["rosvot"]:
            key["commits"].pop("ROSVOT")
            key["weights"].pop("rosvot")
        for group in (["rmvpe", "stars"] if lyrics["stars"] else ["rmvpe"]):
            key["weights"][group] = SOURCES[group][2]
        for script in ("lyrics_worker.py", "lyrics_review.py", "lyrics_plan.py", "cover_generate.py"):
            key["adapters"][script] = digest(Path(__file__).with_name(script))
        paths.extend(["lyrics-observations.json", "multitrack-original.mid"])
        if lyrics.get("audio"):
            if not lyrics["rosvot"] or lyrics["stars"] or lyrics["path"]:
                raise ValueError("Audio-Fidelity requires GAME, ROSVOT and F0 only")
            key["adapters"]["audio_fidelity.py"] = digest(Path(__file__).with_name("audio_fidelity.py"))
            key["adapters"]["consensus_binary"] = digest(Path(os.environ["PIANO_CLI"]))
            paths.extend(["game/raw-notes.json", "rosvot/raw-notes.json",
                          "vocal-reference.json", "vocal-reference.mid"])
    checks = opts.get("verify_with") or []
    if "fidelity" in settings and (model != "tsumugi-vocal" or not review):
        raise ValueError("Fidelity requires both voice and instrument observations")
    if checks and ("fidelity" not in settings or len(set(checks)) != len(checks)
                   or set(checks) - {"yourmt3","transkun"} or ("transkun" in checks and device == "cuda")):
        raise ValueError("Invalid instrument verification settings")
    if review:
        key["checks"] = sorted(checks)
        key["adapters"]["fidelity.py"] = digest(Path(__file__).with_name("fidelity.py"))
        if "yourmt3" in checks:
            key["weights"]["yourmt3"] = SOURCES["yourmt3"][2]
        if "transkun" in checks:
            key["adapters"]["transkun_piano.py"] = digest(Path(__file__).with_name("transkun_piano.py"))
        paths.append("fidelity-guide.json")
    schedule = json.loads(os.environ.get("PIANO_FIDELITY_SCHEDULE", "null"))
    audio = bool(lyrics and lyrics.get("audio"))
    if schedule:
        if audio:
            # An auto plan can change with free VRAM. Cache the actual device
            # per completed stage, not the transient target map in the key.
            key["cover_settings"] = settings
            for script in ("cover_midi.py","cover_profiles.py","stage_cache.py","models.py"):
                key["adapters"][script] = digest(Path(__file__).with_name(script))
        else:
            key["devices"] = schedule["targets"]
        for adapter in ("gpu_plan.py","sheet_stage.py","cover_generate.py"):
            key["adapters"][adapter] = digest(Path(__file__).with_name(adapter))
    cache = opts.get("reuse_analysis")
    if schedule and not cache:
        if __package__:
            from . import stage_cache
        else:
            import stage_cache
        stage_cache.begin(out,key,schedule.get("resume"))
    start = time.monotonic()
    if cache:
        reuse(Path(cache), out, key, paths)
    else:
        if schedule:
            run(Path(__file__).with_name("sheet_stage.py").resolve(), home / "tsumugi", out, device,
                cwd=home / "tsumugi", engine="sheetsage2", stage="vocal-sheet")
        run(Path(__file__).with_name("cover_worker.py").resolve(), repo / "cover_studio/tsumugi_worker.py",
            "--tsumugi-dir", home / "tsumugi", "--audio", out / "input.wav", "--out", out / "multitrack.mid",
            "--device", device, *(["--vocal-melody-source", "sheetsage2"] if model == "tsumugi-vocal" else []),
            engine="tsumugi")
    timings = {"reuse" if cache else "transcription": time.monotonic()-start}
    if review and not cache:
        import subprocess
        import sys
        start = time.monotonic()
        if lyrics:
            if __package__:
                from .lyrics_review import review as review_lyrics
            else:
                from lyrics_review import review as review_lyrics
            os.environ["PIANO_GAME_LANGUAGE"] = lyrics["language"]
            review_lyrics(out, lyrics, device)
        else:
            subprocess.run([sys.executable, Path(__file__).with_name("lead.py"), out, "--infer", device], check=True)
        if checks:
            subprocess.run([sys.executable, Path(__file__).with_name("fidelity.py"), out, device, *checks], check=True)
        timings["review"] = time.monotonic()-start
    request = dict(styles=settings, review=review, checks=checks, timings=timings, cached=bool(cache), key=key, paths=paths)
    write_json(out / "cover-request.json", request)
    if schedule and not cache:
        start = time.monotonic()
        run(Path(__file__).with_name("cover_generate.py").resolve(), home, out, "--features",
            cwd=repo, engine="sheetsage2", stage="features")
        timings["features"] = time.monotonic()-start
        request["features_ready"] = True
        write_json(out / "cover-request.json", request)
    run(Path(__file__).with_name("cover_generate.py").resolve(), home, out, cwd=repo,
        stage="audio-cover" if audio and schedule else None)
