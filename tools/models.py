"""Local engine adapters. Only 'probe' actually claims an engine ran."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
HOME = Path(os.environ.get("PIANO_MODELS", ROOT / "models")).resolve()
TS = HOME / "tsumugi"
V2 = HOME / "v2"
COVER = HOME / "tsumugi-piano-cover"
ETUDE = HOME / "Etude"
MODELS = {
    "basic-pitch": [ROOT / "src/basic-pitch.cjs", ROOT / "src/analysis.cjs"],
    "transkun": [],
    "demucs-piano": [],
    "demucs-vocals": [],
    "pop2piano": [HOME / "pop" / f for f in ("pytorch_model.bin", "config.json",
                "tokenizer_config.json", "generation_config.json", "vocab.json", "preprocessor_config.json")],
    "tsumugi": [TS / "instrument_agnostic_amt/amt/cli/infer.py", TS / "checkpoints/best_model.pth"],
    "perf2score": [COVER / "piano_perf2score/generate.py", V2 / "piano_perf2score/model.safetensors",
                   V2 / "piano_perf2score/config.json"],
    "etude": [ETUDE / "infer.py", ETUDE / "checkpoints/decoder/latest.pth",
              ETUDE / "checkpoints/extractor/latest.pth", ETUDE / "checkpoints/beat_detector/latest.pt"],
}
MODELS["tsumugi-cover"] = MODELS["tsumugi"] + [
    COVER / "cover_studio/tsumugi_worker.py", V2 / "piano_cover/model.safetensors",
    V2 / "piano_cover/config.json", V2 / "piano_cover/frames_pca.npz",
    HOME / "sheet-model/sheetsage2/model.safetensors"]


def interpreter(name):
    key = "PIANO_" + name.upper().replace("-", "_") + "_PYTHON"
    return os.environ.get(key, sys.executable)


def check(name):
    missing = [str(p) for p in MODELS[name] if not p.is_file()]
    if missing:
        raise FileNotFoundError(missing[0])
    if name == "transkun":
        from transkun_piano import load_resources
        load_resources()
    if name.startswith("demucs"):
        from check_vocals import vocals_ready
        if not vocals_ready(sys.executable):
            raise RuntimeError("Missing or unverified research environment / htdemucs_6s")


def execute(name, out, device):
    check(name)
    wav, midi = out / "input.wav", out / "source.mid"
    env = os.environ.copy()
    env.setdefault("OMP_NUM_THREADS", "3")
    if device == "cpu":
        env["CUDA_VISIBLE_DEVICES"] = ""

    def run(*cmd, cwd=ROOT, engine=name):
        subprocess.run([interpreter(engine), *cmd], cwd=cwd, check=True, env=env)

    if name == "tsumugi-cover" and device=="cuda":
        run("-c", "import torch; assert torch.cuda.is_available(), 'CUDA not found'")
    if name in {"tsumugi", "tsumugi-cover"}:
        from model_fetch import fetch
        fetch("tsumugi", offline=True)
    if name == "pop2piano":
        from model_fetch import fetch
        fetch("pop2piano", offline=True)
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
    elif name == "tsumugi-cover":
        # Requires the upstream stem, refinement, velocity and beat/chord pipeline.
        source = out / "multitrack.mid"
        run(COVER / "cover_studio/tsumugi_worker.py", "--tsumugi-dir", TS, "--audio",
            wav, "--out", source, "--device", device, engine="tsumugi")
        run("-m", "piano_cover.generate", "--checkpoint", V2, "--source", source,
            "--audio", wav, "--sheetsage-model", HOME / "sheet-model", "--out-dir", out / "cover", "--onset-bias", "4",
            "--dynamics", "1", "--fill", "0", "--span", "0", "--seed", "0", cwd=COVER)
        generated, = (out / "cover").glob("multitrack_*.mid")
        shutil.copyfile(generated, midi)
    else:
        raise ValueError(f"Unknown external engine {name}")
    if not midi.is_file() or midi.stat().st_size < 14:
        raise RuntimeError(f"No MIDI produced by {name}")


def inspect_models(probe):
    selected = sys.argv[4:] or list(MODELS)
    failed = False
    for name in selected:
        if name not in MODELS:
            raise ValueError(f"Unknown probe: {name}")
        try:
            check(name)
            if not probe:
                print(name, "local files present (not tested)")
                continue
            with tempfile.TemporaryDirectory() as tmp:
                args = [sys.argv[3], "convert", probe, "--seconds", "12", "--out",
                        Path(tmp) / "probe", "--python", sys.executable]
                if name == "perf2score":
                    args += ["--score", name, "--export", "xml"]
                else:
                    args += ["--model", name, "--export", "midi"]
                result = subprocess.run(args, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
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
        execute(sys.argv[1], Path(sys.argv[2]).resolve(), sys.argv[3])
