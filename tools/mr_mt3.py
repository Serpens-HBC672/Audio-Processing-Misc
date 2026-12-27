"""Single-file MR-MT3 inference with the upstream memory model, no training runtime."""
import sys
from pathlib import Path

import pretty_midi
import soundfile
import soxr
import torch
import torchaudio
import yaml
from mt3_infer.models.mt3_pytorch.contrib import metrics_utils, note_sequences, vocabularies
from torch.nn import functional as F
from torch.utils.checkpoint import checkpoint
from transformers.models.t5 import modeling_t5

RATE, HOP, STEPS, FFT = 16000, 128, 256, 2048
CONTEXT = 64


def load_model(root, weights, device):
    # Upstream imports this training-only symbol from the pre-4.35 T5 module.
    if not hasattr(modeling_t5, 'checkpoint'):
        modeling_t5.checkpoint = checkpoint
    sys.path.insert(0, str(root))
    from models.t5_segmem_v2_with_prev import T5Config, T5SegMemV2WithPrev

    config_file = root / "config/model/MT3NetSegMemV2WithPrev.yaml"
    cfg = yaml.safe_load(config_file.read_text(encoding="utf-8"))["config"]
    cfg["segmem_length"] = CONTEXT
    cfg["layer_norm_epsilon"] = float(cfg["layer_norm_epsilon"])
    model = T5SegMemV2WithPrev(T5Config.from_dict(cfg), cfg["segmem_num_layers"], CONTEXT)
    state = torch.load(weights, map_location="cpu", weights_only=True)["state_dict"]
    # A baseline MT3 checkpoint must never pass as a memory model.
    model.load_state_dict({k.removeprefix("model."): v for k, v in state.items()}, strict=True)
    return model.eval().to(device)


def features(path):
    pcm, sr = soundfile.read(path, dtype="float32", always_2d=True)
    mono = pcm.mean(axis=1)
    samples = torch.from_numpy(soxr.resample(mono, sr, RATE) if sr != RATE else mono)
    # Match InferenceHandler._preprocess including one zero hop on exact boundaries.
    count = samples.numel() // HOP + 1
    windows = (count + STEPS - 1) // STEPS
    padded = F.pad(samples, (0, windows * STEPS * HOP - samples.numel()))
    mel = torchaudio.transforms.MelSpectrogram(
        sample_rate=RATE, n_fft=FFT, hop_length=HOP, n_mels=512,
        f_min=20, f_max=7600, power=1., center=False)
    groups = []
    for group in padded.view(windows, -1).split(16):
        spec = mel(F.pad(group, (0, FFT - HOP))).transpose(1, 2)
        logged = torch.where(spec <= 0, 1e-5, spec).log()
        groups.append((logged.clamp(-12, 5) + 12) / 17)
    result = torch.cat(groups)
    result[-1, count - (windows - 1) * STEPS:] = 0
    return result


def to_midi(output, ids, duration):
    codec = vocabularies.build_codec(vocabularies.VocabularyConfig(num_velocity_bins=1))
    predictions = []
    for i, row in enumerate(ids):
        end = row.index(1) if 1 in row else len(row)
        tokens = [token - 3 for token in row[1:end]]
        # Integer arithmetic avoids losing one centisecond at exact boundaries.
        step = i * STEPS * HOP * codec.steps_per_second // RATE
        predictions.append(dict(est_tokens=tokens, start_time=step / codec.steps_per_second,
                                raw_inputs=[]))
    result = metrics_utils.event_predictions_to_ns(
        predictions, codec=codec, encoding_spec=note_sequences.NoteEncodingWithTiesSpec)
    midi = pretty_midi.PrettyMIDI(resolution=480)
    tracks = {}
    for n in result["est_ns"].notes:
        end = min(n.end_time, duration)
        if n.start_time >= end:
            continue
        key = (n.program, n.is_drum)
        if key not in tracks:
            tracks[key] = pretty_midi.Instrument(program=n.program, is_drum=n.is_drum)
        tracks[key].notes.append(pretty_midi.Note(n.velocity, n.pitch, n.start_time, end))
    if not tracks:
        raise ValueError("MR-MT3 found no notes in this recording")
    midi.instruments = list(tracks.values())
    midi.write(str(output))


@torch.inference_mode()
def main(root, weights, wav, output, device):
    if device == "auto":
        device = "cuda" if torch.cuda.is_available() else "cpu"
    model = load_model(Path(root), weights, device)
    inputs = features(wav).to(device)
    # Exactly one call per file. Upstream uses its previous decoded segment as memory.
    tokens = model.generate(inputs=inputs, max_length=1024)
    to_midi(output, tokens.cpu().tolist(), soundfile.info(wav).duration)


if __name__ == "__main__":
    main(*sys.argv[1:])
