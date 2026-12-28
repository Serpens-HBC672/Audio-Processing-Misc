"""Launch the pinned Tsumugi worker with a WAV writer for incompatible FFmpeg ABIs."""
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


if __name__ == "__main__":
    script = Path(sys.argv.pop(1)).resolve()
    configure_writer()
    runpy.run_path(str(script), run_name="__main__")
