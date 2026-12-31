"""Launch the pinned Tsumugi worker with a WAV writer for incompatible FFmpeg ABIs."""
from functools import wraps
import json
import os
import shutil
from pathlib import Path
import runpy
import sys


def write_stem(path, samples, sample_rate):
    import soundfile as sf

    if Path(path).suffix.lower() != ".wav" or samples.ndim != 2:
        raise ValueError("Expected a WAV path and [channels, frames] stem")
    frames = samples.detach().float().cpu().numpy().T
    sf.write(str(path), frames, int(sample_rate), format="WAV", subtype="PCM_16")


def configure_writer():
    try:
        from torchcodec.encoders import AudioEncoder  # noqa: F401
    except (ImportError, RuntimeError, OSError) as error:
        # stem-splitter 0.0.9 calls this function after completing separation.
        # The change is confined to this one worker, never the user's package files.
        from stem_splitter import inference
        if not callable(getattr(inference, "_save_wav_no_warning", None)):
            raise RuntimeError("Expected stem-splitter==0.0.9") from error
        inference._save_wav_no_warning = write_stem
        print(f"Stem WAV: SoundFile ({str(error).splitlines()[0]})", file=sys.stderr)
    else:
        print("Stem WAV: TorchCodec", file=sys.stderr)


def keep_fusion(result, out):
    if result.get("vocal_melody_source") != "sheetsage2" or "vocal_melody_fusion" not in result:
        raise RuntimeError("SheetSage2 vocal fusion did not run. See upstream warnings or use --preset full")
    vocals = list(Path(result["stem_dir"]).rglob("*_vocals.wav"))
    if len(vocals) != 1:
        raise RuntimeError(f"Expected one separated vocal stem, found {len(vocals)}")
    shutil.copyfile(vocals[0], out / "vocals.wav")
    # The worker may remove its scratch tree after returning. Keep the independent
    # pre-fusion tracks as well as the selected vocal track for reproducible review.
    stems = out / "stems"
    stems.mkdir()
    for path in Path(result["stem_midi_dir"]).glob("*.mid"):
        shutil.copyfile(path, stems / path.name)
    if os.getenv("PIANO_KEEP_PIANO_STEM") == "1":
        piano, = Path(result["stem_dir"]).rglob("*_piano.wav")
        import soundfile as sf
        with sf.SoundFile(piano) as src:
            if src.samplerate != 44100 or src.channels not in (1, 2):
                raise ValueError("Expected mono or stereo 44100 Hz piano stem")
            with sf.SoundFile(out / "piano-stem.wav", "w", 44100, 2, subtype="PCM_16") as dst:
                for chunk in src.blocks(blocksize=65536, dtype="float32", always_2d=True):
                    dst.write(chunk if src.channels == 2 else chunk.repeat(2, axis=1))
    (out / "vocal-fusion.json").write_text(
        json.dumps(result["vocal_melody_fusion"], default=str, indent=2), encoding="utf-8")


def configure_fusion(ts, out):
    os.chdir(ts)
    sys.path.insert(0, str(ts))
    from instrument_agnostic_amt.cli import infer_stem
    from sheetsage2_refined.melody import HeadMelody

    # Only the vocal melody uses SheetSage2 in this worker. Reuse our verified
    # local bundle and fail loudly if the upstream pipeline silently falls back.
    def local_melody(device, *, shared_encoder=None):
        if shared_encoder is not None:
            raise RuntimeError("Unexpected shared beat encoder in vocal-only mode")
        return HeadMelody.load(model=ts.parent / "sheet-model", device=str(device))

    original = infer_stem.run_stem_separated_transcription

    @wraps(original)
    def transcribe(*args, **kwargs):
        result = original(*args, **kwargs)
        keep_fusion(result, out)
        return result

    if os.environ.get("PIANO_FIDELITY_SCHEDULE"):
        # Only intercept the pinned, melody-only call. Preserve all upstream fusion logic.
        from sheet_stage import restore
        cached = object()

        def prepared(device, *, shared_encoder=None):
            if shared_encoder is not None:
                raise RuntimeError("Unexpected shared beat encoder")
            return cached

        def predict(beat, melody, waveform, sample_rate):
            if beat is not None or melody is not cached:
                raise RuntimeError("Expected the isolated SheetSage2 melody head")
            return restore(out / "sheet-vocal.json")

        infer_stem.load_sheetsage_melody_model = prepared
        infer_stem.predict_sheetsage_beats_and_melody = predict
    else:
        infer_stem.load_sheetsage_melody_model = local_melody
    infer_stem.run_stem_separated_transcription = transcribe


if __name__ == "__main__":
    script = Path(sys.argv.pop(1)).resolve()
    configure_writer()
    if "--vocal-melody-source" in sys.argv and sys.argv[sys.argv.index("--vocal-melody-source") + 1] == "sheetsage2":
        configure_fusion(Path(sys.argv[sys.argv.index("--tsumugi-dir") + 1]).resolve(),
                         Path(sys.argv[sys.argv.index("--out") + 1]).resolve().parent)
    runpy.run_path(str(script), run_name="__main__")
