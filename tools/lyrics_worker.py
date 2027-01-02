"""Isolated STARS/RMVPE inference. All inputs are local. No song text in results."""
import argparse
from functools import cache
import json
from pathlib import Path
import re
import sys

import model_code
import model_fetch

SR, HOP = 24000, 128
STEP = HOP / SR


@cache
def dictionary():
    import cmudict
    return cmudict.dict()


def encode(text, vocab, language):
    from pypinyin import lazy_pinyin, Style
    tokens, words = [], []
    parts = re.findall(r"[a-z]+(?:'[a-z]+)*|[\u3400-\u9fff]|\d+", text.lower().replace("’", "'"))
    if not parts or len(parts) > 120:
        return None
    for i, word in enumerate(parts):
        if word.isascii():
            phones = dictionary().get(word, [[]])[0]
        elif language == "zh":
            phones = [p for style in (Style.INITIALS, Style.FINALS)
                      for p in lazy_pinyin(word, style=style, strict=True) if p]
        else:
            return None
        if not phones or any(p not in vocab for p in phones):
            return None  # never force-align unknown words as silence
        tokens.extend(vocab[p] for p in phones)
        words.extend([i] * len(phones))
    return tokens, words


def pitch_track(wav, device):
    """10 ms F0 with context at chunk boundaries, shared by all lyric windows."""
    import numpy as np
    from modules.pe.rmvpe import RMVPE
    model = RMVPE(str(model_fetch.HOME / "lyrics/rmvpe/model.pt"), device=device)
    step, context = SR * 12, SR // 2
    track = np.zeros((len(wav) + 239) // 240, dtype=np.float32)
    for start in range(0, len(wav), step):
        left = max(0, start - context)
        end = min(len(wav), start + step)
        clip = wav[left:end + context]
        if len(clip) < 2048:
            continue
        f0 = model.infer_from_audio(clip, sample_rate=SR)
        a, b = start // 240, (end + 239) // 240
        skip = (start - left) // 240
        values = f0[skip:skip + b - a]
        track[a:a + len(values)] = values
    track[~np.isfinite(track) | (track < 50) | (track > 900)] = 0
    return track


def analyze(wav, f0, cues, language, device):
    import numpy as np
    import torch
    import yaml
    from utils.commons.hparams import hparams
    from utils.audio.mel import MelNet
    from utils.audio.pitch_utils import boundary2Interval, f0_to_coarse
    root = model_fetch.HOME / "STARS"
    for name in ("base", "stars_bilingual"):
        hparams.update(yaml.safe_load((root / f"configs/{name}.yaml").read_text(encoding="utf8")))
    from modules.stars.stars import STARS
    phones = json.loads((root / "chinese_and_english_phone_set.json").read_text())
    vocab = {p: i for i, p in enumerate(phones, 1)}
    mel_net = MelNet(hparams)
    model = None
    for i, cue in enumerate(cues):
        start = max(round(cue["start"] * 100) - 12, 0)
        end = min(round(cue["end"] * 100), start + 1200, len(f0))
        status = {"line": i, "start": start / 100, "end": end / 100}
        if end - start < 40 or np.count_nonzero(f0[start:end]) < 15:
            yield dict(status, skip="short-or-unvoiced")
            continue
        encoded = encode(cue["text"], vocab, language)
        if not encoded or len(encoded[0]) > (end - start) / 3:
            yield dict(status, skip="unknown-or-dense-phones")
            continue
        if model is None:
            model = STARS(hparams)
            ckpt = model_fetch.HOME / "lyrics/stars_chinese_english_bilingual/model_ckpt_steps_300000.ckpt"
            state = torch.load(ckpt, map_location="cpu", weights_only=True)
            model.load_state_dict(state["state_dict"]["model"], strict=True)
            del state
            model.to(device).eval()
        mel = mel_net(wav[start*240:end*240])[:, :, :hparams["use_mel_bins"]]
        real = mel.shape[1]
        mel = torch.nn.functional.pad(mel, (0, 0, 0, (-real) % 16)).to(device)
        length = mel.shape[1]
        idx = np.minimum(end-1, start + np.rint(np.arange(length) * STEP * 100).astype(int))
        hz = torch.tensor(f0[idx], device=device).unsqueeze(0)
        hz[:, real:] = 0
        tokens, words = encoded
        pred = model(mel=mel, pitch=f0_to_coarse(hz), uv=(hz == 0).long(),
                     mel_nonpadding=(mel.abs().sum(-1) > 0).float(),
                     ph=torch.tensor([tokens], device=device), ph2words=torch.tensor([words], device=device),
                     ph_lengths=torch.tensor([len(tokens)], device=device),
                     mel_lengths=torch.tensor([length], device=device), train=False, global_steps=300000)
        bd = pred["note_bd_pred"][0, :real].long().cpu().numpy()
        spans = boundary2Interval(bd)
        def stamp(frame):
            return round(min(end / 100, start / 100 + int(frame) * STEP), 4)
        notes = [[stamp(a), stamp(b), p] for (a, b), p in zip(spans, pred["note_pred"][0].tolist())
                 if p and b > a]
        aligned = [[stamp(a), stamp(b), int(w)] for a, b, w in pred["word_of_list"][0]
                   if w >= 0 and a < real]
        yield dict(status, notes=notes, words=aligned)


def run(audio, plan, output, device):
    model_code.prepare("STARS", verify_only=True)
    model_fetch.fetch("rmvpe", offline=True)
    if plan["stars"]:
        model_fetch.fetch("stars", offline=True)
    sys.path.insert(0, str(model_fetch.HOME / "STARS"))
    import librosa
    import torch
    if device == "auto":
        device = "cuda" if torch.cuda.is_available() and torch.cuda.device_count() > 0 else "cpu"
    torch.manual_seed(42)
    with torch.no_grad():
        wav, _ = librosa.load(audio, sr=SR, mono=True)
        track = pitch_track(wav, device)
        lines = list(analyze(wav, track, plan["cues"], plan["language"], device)) if plan["stars"] else []
    report = dict(device=device, f0_hz=[round(float(f), 2) for f in track], hop_seconds=0.01, lines=lines)
    output.write_text(json.dumps(report, allow_nan=False), encoding="utf8")
    print("RMVPE voiced frames", int((track > 0).sum()), "STARS lines", sum("notes" in l for l in lines))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path)
    parser.add_argument("plan", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="cpu")
    args = parser.parse_args()
    run(args.audio, json.loads(args.plan.read_text(encoding="utf8")), args.output, args.device)
