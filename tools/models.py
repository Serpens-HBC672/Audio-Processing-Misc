"""Local engine adapters. Only 'probe' actually claims an engine ran."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

if __package__:
    from .model_fetch import HOME, SOURCES, fetch
    from .model_code import prepare
    from . import gpu_plan
else:
    from model_fetch import HOME, SOURCES, fetch
    from model_code import prepare
    import gpu_plan


def weights(*names):
    return [HOME / SOURCES[name][1] / file for name in names for file in SOURCES[name][2]]


ROOT = Path(__file__).resolve().parents[1]
TS = HOME / "tsumugi"
V2 = HOME / "v2"
COVER = HOME / "tsumugi-piano-cover"
ETUDE = HOME / "Etude"
MODELS = {
    "game": weights("game"),
    "rosvot": [HOME / "ROSVOT/inference/rosvot.py", *weights("rosvot")],
    "vocalparse": [HOME / "VocalParse/vocalparse/model.py", *weights("vocalparse")],
    "basic-pitch": [ROOT / "src/basic-pitch.cjs", ROOT / "src/analysis.cjs", ROOT / "src/analysis.js",
                    *(ROOT / "src/basic-pitch" / f for f in ("graph.json", "weights.bin", "simd.wasm", "scalar.wasm"))],
    "transkun": [],
    "demucs-piano": [],
    "demucs-vocals": [],
    "pop2piano": weights("pop2piano"),
    "yourmt3": weights("yourmt3"),
    "mr-mt3": [HOME / "MR-MT3/models/t5_segmem_v2_with_prev.py", *weights("mr-mt3")],
    "tsumugi": [TS / "instrument_agnostic_amt/amt/cli/infer.py", *weights("tsumugi")],
    "perf2score": [COVER / "piano_perf2score/generate.py", *weights("perf2score")],
    "etude": [ETUDE / "infer.py", ETUDE / "checkpoints/decoder/latest.pth",
              ETUDE / "checkpoints/extractor/latest.pth", ETUDE / "checkpoints/beat_detector/latest.pt"],
}
MODELS["tsumugi-cover"] = MODELS["tsumugi"] + [
    COVER / "cover_studio/tsumugi_worker.py", *weights("cover", "sheet")]

MODELS["tsumugi-vocal"] = MODELS["tsumugi-cover"]


def interpreter(name):
    key = "PIANO_" + name.upper().replace("-", "_") + "_PYTHON"
    return os.environ.get(key, sys.executable)


def check(name):
    missing = [str(p) for p in MODELS[name] if not p.is_file()]
    if missing:
        raise FileNotFoundError(missing[0])
    sources = {"rosvot": ("ROSVOT",), "vocalparse": ("VocalParse",),
               "mr-mt3": ("MR-MT3",), "tsumugi": ("tsumugi",),
               "tsumugi-cover": ("tsumugi", "tsumugi-piano-cover"),
               "perf2score": ("tsumugi-piano-cover",), "etude": ("Etude",)}
    sources["tsumugi-vocal"] = sources["tsumugi-cover"]
    for source in sources.get(name, ()):
        prepare(source, verify_only=True)
    if name == "transkun":
        from transkun_piano import load_resources
        load_resources()
    if name.startswith("demucs"):
        from check_vocals import vocals_ready
        if not vocals_ready(sys.executable):
            raise RuntimeError("Missing or unverified research environment / htdemucs_6s")


def execute(name, out, device, *, vocal_stem=None, options=None):
    check(name)
    wav, midi = out / "input.wav", out / "source.mid"
    env = os.environ.copy()
    env.setdefault("OMP_NUM_THREADS", "3")
    if device == "cpu":
        env["CUDA_VISIBLE_DEVICES"] = "-1"
        env["PIANO_STAGE_DEVICE"] = "cpu"

    policy = gpu_plan.scheduled()
    def run(*cmd, cwd=ROOT, engine=name, stage=None):
        if not policy:
            subprocess.run([interpreter(engine), *cmd], cwd=cwd, check=True, env=env)
            return

        def args(target):
            argv = list(cmd)
            if stage == "vocal-sheet":
                argv[-1] = target
            elif engine in ("game","rosvot"):
                argv[6] = target
            elif "--device" in argv:
                argv[argv.index("--device")+1] = target
            elif "-d" in argv:
                argv[argv.index("-d")+1] = target
            return [interpreter(engine), *argv]

        def cleanup():
            if engine == "tsumugi":
                stems = out / "stems"
                if stems.is_dir():
                    shutil.rmtree(stems)
                for file in ("multitrack.mid","piano-stem.wav","vocals.wav","vocal-fusion.json"):
                    (out/file).unlink(missing_ok=True)
            elif engine in ("game","rosvot","yourmt3"):
                midi.unlink(missing_ok=True)
                (out/"piano.json").unlink(missing_ok=True)
            elif engine == "perf2score":
                (out/"piano.musicxml").unlink(missing_ok=True)

        folder = out.parent if engine in ("game","rosvot","yourmt3") else out
        gpu_plan.launch(stage or gpu_plan.STAGE.get(engine, engine), folder, policy, env, args,
                        cwd, cleanup=cleanup)

    # Verify even locally cached checkpoints before any upstream code loads them.
    if name in ("tsumugi-cover", "tsumugi-vocal"):
        env["PIANO_KEEP_PIANO_STEM"] = "1" if "transkun" in ((options or {}).get("verify_with") or []) else "0"
        for component in ("tsumugi", "cover", "sheet"):
            fetch(component, offline=True)
        if device == "cuda":
            run("-c", "import torch; assert torch.cuda.is_available() and torch.cuda.device_count()>0, 'CUDA not found'")
    elif name in SOURCES:
        fetch(name, offline=True)

    if name in ("game", "rosvot", "vocalparse"):
        env.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", PYTHONUTF8="1")
        if name in ("game", "rosvot") and (options or {}).get("audio"):
            env["PIANO_AUDIO_EXPERIMENT"] = json.dumps(options["game"])
        else:
            env.pop("PIANO_AUDIO_EXPERIMENT", None)
        extra = [out / "piano.json"] if vocal_stem is not None else []
        run("-I", ROOT / "tools/vocal_worker.py", name, HOME, vocal_stem or wav, midi, device, *extra)
    elif name == "mr-mt3":
        run("-I", ROOT / "tools/mr_mt3.py", HOME / "MR-MT3", *weights(name), wav, midi, device)
    elif name == "yourmt3":
        env["MT3_CHECKPOINT_DIR"] = str(HOME)
        env["HF_HUB_OFFLINE"] = "1"
        env["PYTHONUTF8"] = "1"
        run("-m", "mt3_infer.cli", "transcribe", wav, "-m", "yourmt3", "-o", midi,
            "-d", device, "--no-download")
    elif name == "pop2piano":
        run(ROOT / "tools/pop2piano.py", HOME / "pop", wav, midi, device)
    elif name == "tsumugi":
        run("-m", "instrument_agnostic_amt.amt.cli.infer", "--device", device,
            "--audio", wav, "--output-midi", midi, cwd=TS)
    elif name == "perf2score":
        source_args = ["--midi", out / "piano.mid"]
        beats = out / "cover/input.sheetsage.json"
        if beats.is_file():
            source_args = ["--beat-midi", out / "piano.mid", "--sheetsage", beats,
                           "--chords", out / "multitrack.mid"]
        run("-m", "piano_perf2score.generate", "--checkpoint", V2,
            *source_args, "--out", out / "piano.musicxml",
            "--device", device, cwd=COVER)
        return
    elif name == "etude":
        config = out / "etude.yaml"
        config.write_text(json.dumps({"env": {"separation_backend": "demucs"},
            "paths": {"infer_output_dir": str(out / "etude")}}), encoding="utf-8")
        run(ROOT / "tools/check_vocals.py")
        run("infer.py", "--config", config, "--input", wav, "--device", device,
            "--output_name", "cover", cwd=ETUDE)
        shutil.copyfile(out / "etude/cover.mid", midi)
    elif name in ("tsumugi-cover", "tsumugi-vocal"):
        if __package__:
            from .cover_profiles import generate
        else:
            from cover_profiles import generate
        generate(name, out, device, options or {}, run, HOME, COVER)
        if options and options.get("compare_styles"):
            return
    else:
        raise ValueError(f"Unknown external engine {name}")
    if not midi.is_file() or midi.stat().st_size < 14:
        raise RuntimeError(f"No MIDI produced by {name}")


def inspect_models(probe):
    if probe and Path(probe).suffix.lower() in {".mid", ".midi", ".json"}:
        raise SystemExit("--probe requires audio or video, since MIDI/JSON bypass transcription")
    selected = sys.argv[4:] or list(MODELS)
    if probe and not sys.argv[4:]:
        selected.remove("tsumugi-cover")
        selected.remove("tsumugi-vocal")
        print("tsumugi-cover skipped (heavy pipeline, use --only tsumugi-cover)", flush=True)
    failed = False
    for name in selected:
        if name not in MODELS:
            raise ValueError(f"Unknown probe: {name}")
        try:
            check(name)
            if not probe:
                print(name, "local files present (not tested)", flush=True)
                continue
            with tempfile.TemporaryDirectory() as tmp:
                args = [sys.argv[3], "convert", probe, "--seconds", "12", "--out",
                        Path(tmp) / "probe", "--python", sys.executable]
                if name == "perf2score":
                    args += ["--score", name, "--export", "xml"]
                else:
                    args += ["--model", name, "--export", "midi"]
                # A probe should find the same per-stage environments as choose.
                if __package__:
                    from .model_setup import runtimes
                else:
                    from model_setup import runtimes
                primary, env = runtimes((name,), "auto")
                args[args.index("--python") + 1] = primary
                result = subprocess.run(args, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                        text=True, errors="replace")
                if result.returncode:
                    raise RuntimeError(result.stderr.strip()[-320:])
                print(name, "probe passed", flush=True)
        except Exception as exc:
            failed = True
            print(name, "unavailable:", exc, flush=True)
    if failed and probe and sys.argv[4:]:
        raise SystemExit(1)


if __name__ == "__main__":
    if sys.argv[1] == "list":
        inspect_models(sys.argv[2] if len(sys.argv) > 2 else None)
    else:
        execute(sys.argv[1], Path(sys.argv[2]).resolve(), sys.argv[3],
                options=json.loads(sys.argv[4]) if len(sys.argv) > 4 else None)
