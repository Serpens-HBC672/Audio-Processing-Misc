"""Offline, opt-in solo piano transcription; only used by transcribe.mjs."""
import hashlib
import io
import json
import sys
import wave
from importlib import metadata
from pathlib import Path

WEIGHTS = "50a80010effc2a59ffcd068a95cd2b29bd7f23a27a3515bc3ccd209c89a3d44c"
CONFIG = "d3d989214eb148230ee5df476d994dcde6af595904d3f968f1221d2e3bea5ac6"


def checked(path, expected):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"Unexpected SHA-256 for {path.name}")
    return data


def load_resources():
    try:
        package = metadata.distribution("transkun")
    except metadata.PackageNotFoundError:
        raise RuntimeError("Requires local transkun==2.0.1; no automatic downloads") from None
    if package.version != "2.0.1":
        raise RuntimeError("Requires local transkun==2.0.1")
    root = Path(package.locate_file("transkun/pretrained"))
    config = json.loads(checked(root / "2.0.conf", CONFIG))
    return config["Model"]["config"], checked(root / "2.0.pt", WEIGHTS)


def sequence(events, seconds):
    notes, sustain = [], []
    for e in sorted(events, key=lambda item: item.start):
        start, end = max(0., float(e.start)), min(seconds, float(e.end))
        if end <= start:
            continue
        if e.pitch == -64:  # Exclude other controllers (e.g. -67 soft pedal).
            if sustain and start < sustain[-1]["end"]:
                sustain[-1]["end"] = max(sustain[-1]["end"], end)
            else:
                sustain.append(dict(start=start, end=end))
        elif 21 <= e.pitch <= 108:
            notes.append(dict(start=start, dur=end-start, midi=int(e.pitch),
                              vel=max(1, min(127, int(e.velocity))) / 127))
    return dict(sourceAnalyzedSeconds=seconds, notes=notes, sustain=sustain)


def transcribe(wav_path):
    params, data = load_resources()
    import numpy as np
    import torch
    from transkun.ModelTransformer import Config, TransKun

    torch.set_num_threads(2)
    with wave.open(wav_path, "rb") as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (44100, 2, 2):
            raise ValueError("Expected stereo PCM16 at 44100 Hz")
        if not 0 < wav.getnframes() <= 600 * 44100:
            raise ValueError("Invalid audio length")
        pcm = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2")
    audio = torch.from_numpy(pcm.reshape(-1, 2).astype("float32") / 32768)
    config = Config()
    vars(config).update(params)
    model = TransKun(conf=config).cpu()
    state = torch.load(io.BytesIO(data), map_location="cpu", weights_only=True)
    key = "best_state_dict" if "best_state_dict" in state else "state_dict"
    model.load_state_dict(state[key], strict=True)
    model.eval()

    # The model's attention may have >4 axes. Coalesce only independent
    # batch axes to use PyTorch's memory-efficient 4D CPU implementation.
    fn = torch.nn.functional
    original = fn.scaled_dot_product_attention

    def attention(q, k, v, *args, **kwargs):
        if q.ndim <= 4 or args or kwargs:
            return original(q, k, v, *args, **kwargs)
        return original(*(x.flatten(0, -4) for x in (q, k, v))).reshape_as(q)

    fn.scaled_dot_product_attention = attention
    try:
        with torch.no_grad():
            events = model.transcribe(audio, discardSecondHalf=False)
    finally:
        fn.scaled_dot_product_attention = original
    return sequence(events, len(audio) / 44100)


if __name__ == "__main__":
    result = transcribe(sys.argv[1])
    with open(sys.argv[2], "x", encoding="utf-8") as out:
        json.dump(result, out, allow_nan=False)
