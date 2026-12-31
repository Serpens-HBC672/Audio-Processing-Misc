"""Extract the pinned Tsumugi melody prediction before loading any stem models."""
from dataclasses import asdict
import json
from pathlib import Path
import sys


def compute(ts, out, device):
    sys.path.insert(0, str(ts))
    from instrument_agnostic_amt.cli import infer_stem
    from sheetsage2_refined.melody import HeadMelody

    model = HeadMelody.load(model=ts.parent / "sheet-model", device=device)
    samples, rate = infer_stem._load_audio_channels_first(out / "input.wav")
    _, _, prediction, raw = infer_stem.predict_sheetsage_beats_and_melody(
        None, model, samples.mean(axis=0), rate)
    if prediction is None:
        raise RuntimeError("SheetSage2 returned no prediction")
    data = asdict(prediction)
    data["vocal_probabilities"] = prediction.vocal_probabilities.tolist()
    (out / "sheet-vocal.json").write_text(
        json.dumps([data,raw], allow_nan=False, default=lambda x:x.tolist()), encoding="utf8")


def restore(path):
    import numpy as np
    from instrument_agnostic_amt.beat_chord.sheetsage import SheetSageMelodyNote, SheetSageMelodyPrediction
    data, raw = json.loads(path.read_text(encoding="utf8"))
    data["notes"] = tuple(SheetSageMelodyNote(**note) for note in data["notes"])
    data["vocal_probabilities"] = np.asarray(data["vocal_probabilities"], dtype=np.float32)
    return None, None, SheetSageMelodyPrediction(**data), raw


if __name__ == "__main__":
    compute(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3])
