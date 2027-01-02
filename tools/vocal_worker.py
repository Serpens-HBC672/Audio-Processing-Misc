"""One isolated process and one loaded model per recording. No network calls."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def chunks(audio, sr):
    """Cut near low-energy regions, never drop the absolute timeline of a rest."""
    import numpy as np
    start = 0
    while start < len(audio):
        end = len(audio)
        if end - start > 20 * sr:
            left = start + 15 * sr
            windows = audio[left:left + 4 * sr].reshape(200, -1)
            end = left + int(np.argmin(np.mean(windows**2, axis=1))) * (sr // 50)
        part = audio[start:end]
        if np.max(np.abs(part)) > 1e-5:
            yield start / sr, part
        start = end


def cuda_ready(torch, device):
    return (device != "cpu" and os.getenv("PIANO_STAGE_DEVICE") != "cpu"
            and torch.cuda.is_available() and torch.cuda.device_count() > 0)


def game(home, pieces, sr, device):
    import numpy as np
    import onnxruntime as ort
    if os.getenv("PIANO_STAGE_DEVICE") == "cpu":
        device = "cpu"
    if device == "cuda" and hasattr(ort, "preload_dlls"):
        # ORT 1.22 can locate system, NVIDIA-package or PyTorch CUDA libraries.
        # A custom GAME interpreter does not have to install torch.
        try:
            ort.preload_dlls()
        except (ImportError, OSError, RuntimeError) as exc:
            print(f"GAME optional DLL preload failed: {exc}", file=sys.stderr)

    root = home / "game/GAME-1.0.3-large-onnx"
    config = json.loads((root / "config.json").read_text())
    lang = os.environ.get("PIANO_GAME_LANGUAGE", "auto")
    language = 0 if lang == "auto" else config["languages"][lang]
    # GAME's diffusion loop uses random nodes. Seed before creating sessions.
    ort.set_seed(1234)
    options = ort.SessionOptions()
    options.intra_op_num_threads = max(1, int(os.getenv("OMP_NUM_THREADS", "3")))
    gpu = "CUDAExecutionProvider"
    providers = ["CPUExecutionProvider"]
    if device != "cpu" and gpu in ort.get_available_providers():
        providers.insert(0, gpu)

    def session(name):
        s = ort.InferenceSession(str(root / (name + ".onnx")), options, providers=providers)
        if device == "cuda" and gpu not in s.get_providers():
            raise RuntimeError("GAME CUDA requires onnxruntime-gpu and a working CUDA runtime")
        return s

    encoder, segment, duration, estimate = map(session, ("encoder", "segmenter", "bd2dur", "estimator"))
    opts = json.loads(os.environ.get("PIANO_AUDIO_EXPERIMENT", "{}"))
    steps = opts.get("steps", 8)
    if steps not in (8, 16, 32):
        raise ValueError("Invalid GAME steps")
    for offset, part in pieces:
        seconds = len(part) / sr
        wave = np.pad(part, (0, max(0, sr - len(part))))
        seg, est, mask = encoder.run(None, {"waveform": wave[None],
                                            "duration": np.array([len(wave) / sr], np.float32)})
        known = bd = np.zeros_like(mask)
        threshold = np.array(opts.get("boundary", .2), np.float32)
        voiced_threshold = np.array(opts.get("voicing", .2), np.float32)
        for step in range(steps):
            bd, = segment.run(None, dict(x_seg=seg, language=np.array([language], np.int64),
                known_boundaries=known, prev_boundaries=bd, t=np.array([step / steps], np.float32),
                maskT=mask, threshold=threshold, radius=np.array(2, np.int64)))
        lengths, valid = duration.run(None, dict(boundaries=bd, maskT=mask))
        voiced, pitch = estimate.run(None, dict(x_est=est, boundaries=bd, maskT=mask,
                                                maskN=valid, threshold=voiced_threshold))
        pos = 0.
        for dt, ok, active, score in zip(lengths[0], valid[0], voiced[0], pitch[0], strict=True):
            end = min(seconds, pos + float(dt))
            if ok and active and end > pos:
                yield offset + pos, offset + end, float(score) if opts else round(float(score))
            pos = end


def rosvot(home, pieces, sr, device):
    import soundfile as sf
    import torch
    root = home / "ROSVOT"
    os.chdir(root)
    sys.path.insert(0, str(root))
    from inference import rosvot as upstream

    if not cuda_ready(torch, device):
        if device == "cuda":
            raise RuntimeError("ROSVOT requires a CUDA-enabled torch for --device cuda")
        # The pinned worker hardcodes cuda:rank and moves CPU batches there.
        # Override only that module's bindings, not torch or the source checkout.
        class CPU:
            def __getattr__(self, attr):
                return getattr(torch, attr)

            def device(self, *_):
                return torch.device("cpu")
        upstream.torch = CPU()
        upstream.move_to_cuda = lambda batch, rank: batch

    with tempfile.TemporaryDirectory() as tmp:
        items, offsets = [], {}
        for i, (offset, part) in enumerate(pieces):
            path = Path(tmp) / f"clip{i}.wav"
            sf.write(path, part, sr)
            items.append(dict(item_name=path.stem, wav_fn=str(path)))
            offsets[path.stem] = (offset, len(part) / sr)
        if not items:
            return
        manifest = Path(tmp) / "audio.json"
        manifest.write_text(json.dumps(items))
        sys.argv = ["rosvot.py", "--metadata", str(manifest), "--save_dir", tmp,
                    "--apply_rwbd", "--ds_workers", "0", "--bsz", "1",
                    "--no_save_midi", "--no_save_every_npy", "--no_save_final_npy"]
        worker = upstream.RosvotInfer(num_gpus=1)
        for key, result in worker.run().items():
            offset, seconds = offsets[key]
            pos = 0.
            for note, dt in zip(result["pitches"], result["note_durs"], strict=True):
                end = min(seconds, pos + float(dt))
                if note and end > pos:
                    yield offset + pos, offset + end, int(note)
                pos = end


def ast_notes(parsed, units, offset, seconds):
    if not parsed or not 0 < parsed["bpm"] <= 255:
        return
    pos = 0.
    for word, pitch, token in zip(parsed["words"], parsed["pitches"], parsed["notes"], strict=True):
        end = min(seconds, pos + units[token] * 60 / parsed["bpm"])
        if word not in ("SP", "AP") and pitch and end > pos:
            yield offset + pos, offset + end, pitch
        pos = end


def vocalparse(home, pieces, sr, device):
    import torch
    sys.path.insert(0, str(home / "VocalParse"))
    from qwen_asr import Qwen3ASRModel
    from transformers import AutoConfig, GenerationConfig
    from vocalparse.model import patch_outer_forward, _vocalparse_tokens, _infer_checkpoint_vocab_size
    from vocalparse.prompts import build_prefix_text
    from vocalparse.evaluation import parse_transcription_text, NOTE_DUR_MAP

    cuda = cuda_ready(torch, device)
    if device == "cuda" and not cuda:
        raise RuntimeError("VocalParse CUDA unavailable")
    target = "cuda:0" if cuda else "cpu"
    dtype = (torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16) if cuda else torch.float32
    # The published HF package contains the processor AND expanded vocabulary.
    # Load that full checkpoint directly, avoiding a second Qwen3-ASR download.
    checkpoint = str(home / "vocalparse-weights")
    config = AutoConfig.from_pretrained(checkpoint, local_files_only=True)
    # Published config retains Qwen's original size. Read the expanded embedding
    # dimension before allocation, never discard the trained AST rows.
    rows = _infer_checkpoint_vocab_size(checkpoint)
    if not rows:
        raise RuntimeError("Cannot read VocalParse embedding dimensions")
    config.thinker_config.text_config.vocab_size = rows
    wrapper = Qwen3ASRModel.from_pretrained(checkpoint, config=config,
        dtype=dtype, device_map=None, attn_implementation="sdpa")
    processor = wrapper.processor
    model = wrapper.model.to(target).eval()
    patch_outer_forward(model)
    model.generation_config = GenerationConfig.from_model_config(model.config)
    if len(processor.tokenizer) != rows or not set(_vocalparse_tokens()).issubset(processor.tokenizer.get_vocab()):
        raise RuntimeError("VocalParse AST vocabulary missing")
    prefix = build_prefix_text(processor)
    for offset, part in pieces:
        batch = processor(text=[prefix], audio=[part], sampling_rate=sr, return_tensors="pt",
                          padding=False, truncation=False)
        inputs = {k: v.to(target) for k, v in batch.items()}
        inputs["input_features"] = inputs["input_features"].to(dtype)
        with torch.inference_mode():
            output = model.generate(**inputs, max_new_tokens=512, do_sample=False)
        seq = getattr(output, "sequences", output)[0, inputs["input_ids"].shape[1]:]
        decoded = processor.tokenizer.decode(seq, skip_special_tokens=False)
        parsed = parse_transcription_text(decoded)
        notes = list(ast_notes(parsed, NOTE_DUR_MAP, offset, len(part) / sr))
        print(f"VocalParse @{offset:.2f}s: {len(seq)} tokens, "
              f"{len(parsed['pitches']) if parsed else 0} AST pitches, {len(notes)} voiced notes",
              flush=True)
        yield from notes


def save(notes, path, evidence=None):
    import mido
    mid = mido.MidiFile(type=0, ticks_per_beat=500)
    track = mid.add_track()
    track.append(mido.MetaMessage("set_tempo", tempo=500000))
    events = []
    prev = count = 0
    for start, end, key in sorted(notes):
        a, b = max(prev, round(start * 1000)), round(end * 1000)
        if not 1 <= key <= 127 or b <= a:
            continue
        track.append(mido.Message("note_on", note=key, velocity=80, time=a-prev))
        track.append(mido.Message("note_off", note=key, velocity=0, time=b-a))
        if evidence:
            events.append(dict(midi=key, start=a / 1000, dur=(b-a) / 1000))
        prev = b
        count += 1
    if not count and not evidence:
        raise RuntimeError("No voiced notes detected; try an isolated lead vocal")
    mid.save(path)
    if evidence:
        Path(evidence).write_text(json.dumps({"notes": events}), encoding="utf-8")
    print(f"Vocal transcription: {count} notes", flush=True)


def main(name, home, wav, midi, device, evidence=None):
    import numpy as np
    sr = {"game": 44100, "rosvot": 24000, "vocalparse": 16000}[name]
    pcm = subprocess.check_output(["ffmpeg", "-v", "error", "-i", wav, "-ac", "1",
                                   "-ar", str(sr), "-f", "f32le", "-"])
    audio = np.frombuffer(pcm, dtype="<f4")
    transcribe = {"game": game, "rosvot": rosvot, "vocalparse": vocalparse}[name]
    events = transcribe(Path(home), chunks(audio, sr), sr, device)
    if evidence and os.getenv("PIANO_AUDIO_EXPERIMENT"):
        raw = sorted(events)
        data = [dict(start=float(a), end=float(b), pitch=float(p)) for a,b,p in raw]
        Path(evidence).with_name("raw-notes.json").write_text(
            json.dumps(data, allow_nan=False), encoding="utf8")
        events = ((a, b, round(p)) for a,b,p in raw)
    save(events, midi, evidence)


if __name__ == "__main__":
    main(*sys.argv[1:])
