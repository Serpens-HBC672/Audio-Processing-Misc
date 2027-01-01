"""Explicit, resumable by file, verified model downloads. Conversion uses verify-only mode."""
import argparse
import hashlib
import os
from pathlib import Path
import tempfile
import sys
import urllib.error
import shutil
import urllib.request

if __package__:
    from . import vocal_weights
else:
    import vocal_weights

HOME = Path(os.environ.get("PIANO_MODELS", Path(__file__).resolve().parents[1] / "models")).resolve()
YOURMT3 = "mc13_256_g4_all_v7_mt3f_sqr_rms_moe_wf4_n8k2_silu_rope_rp_b36_nops"

V2 = "anime-song/tsumugi-piano-cover-v2/resolve/bd9ad18e8ce6fa0c4f2f7c29715a039359e19db0"
SOURCES = {
    **vocal_weights.SOURCES,
    "rmvpe": ("verstar/STARS/resolve/744a7ad02e1d788452293cd903ea6a933f7862c4", "lyrics", {
        "rmvpe/model.pt": "19dc1809cf4cdb0a18db93441816bc327e14e5644b72eeaae5220560c6736fe2",
    }),
    "stars": ("verstar/STARS/resolve/744a7ad02e1d788452293cd903ea6a933f7862c4", "lyrics", {
        "stars_chinese_english_bilingual/model_ckpt_steps_300000.ckpt":
            "ebb40ceb71661a03a7d85e81a4f8ce5065dbb65a607a6e0723e0d28f720f32e6",
    }),
    "mr-mt3": ("gudgud1014/MR-MT3/resolve/4605c926496b29391a22913f5afc6f49b0f66067", "mr-weights", {
        "scratch/exp_segmemV2_prev_context=64_prevaug_frame=3.ckpt":
            "d477dfb1f8bb7eecee54d996f68c7b9008d6ee2e84f62312d1826c60c8992f18",
    }),
    "yourmt3": ("spaces/mimbres/YourMT3/resolve/fdc80a90b81a861cef6c8a4b8dd84cacf00e2612"
                f"/amt/logs/2024/{YOURMT3}/checkpoints", f"yourmt3/{YOURMT3}", {
        "last.ckpt": "ae38e415c79efd5592dcb9b658cdb99ddb11d4c4e1eaa364cab04a052473fc25",
    }),
    "cover": (V2, "v2", {
        "piano_cover/config.json": "bffc26dc8e6aab2867b6fe57e8a8d550b682a19e8b5347b99c5001cef4f8761b",
        "piano_cover/model.safetensors": "3e7155e671b3fc808bca6c8ce7903ac7850610142671a90e3193d827e6870651",
        "piano_cover/frames_pca.npz": "604a2b033724b400bd0daac24c52706f73cad65398514d4889e5e1563a695ad8",
    }),
    "sheet": ("anime-song/SheetSage2-Refined/resolve/5e9c494941b8c0bb322d9f17f365a6f886d5e562", "sheet-model", {
        "config.json": "4673b3055583e03d400a62247bddf31d550ebfc6816da548b7269d95cf12a082",
        "heads/beat-v7u.safetensors": "52e60b821924a3100ffd523c12d5851dd445f1f92356da4ed6c969daf5f3ab07",
        "heads/melody-m4.safetensors": "0e5ddc07e8322a23667db266d35527a86ff28210d553503fe8cbcc71a9fa65ef",
        "sheetsage2/model.safetensors": "68ea331558421117c5cdffe7f26c80ed1296fca3780508b7262810915e90ff26",
    }),
    "tsumugi": ("anime-song/instrument_agnostic_amt/resolve/c6ee8a22626cd7185031ee71ce7cea27ec862781",
                "tsumugi/checkpoints", {
        "best_model.pth": "ef752daf323314b9c36d8f7a41089661734627d3437aefbee211e7d130c3c80d",
    }),
    "perf2score": (V2, "v2", {
        "piano_perf2score/config.json": "f25bbadf578dd384710f9511c8919418da0de3ca6f7b7e3a60634a06269f702f",
        "piano_perf2score/model.safetensors": "f3b8fcced1204e115b7778386a68da956241da6ff201ad590e3f6c314158de62",
    }),
    "pop2piano": ("sweetcocoa/pop2piano/resolve/142e8ed35614bcf77a3515b979e48ed528342349", "pop", {
        "config.json": "6b76f2c2296997fdd3ed220339cff883cbcfdbfbd15403c4be989503b1f7db56",
        "generation_config.json": "756eb1c584427cb993d3ffdce1b872577752d7a359ff7eacdcdbd461c71c3920",
        "preprocessor_config.json": "7d5f5c3817aa42f8db3402ebd24363b314282c9c5fefa17834cf22c54ab9e9c6",
        "tokenizer_config.json": "1d9853b9c0f3f7f7c900993c9013f35c73259c72a0f5748268f8ac47f7b03c8a",
        "vocab.json": "19fe1b739be0332f25749575484d4d0437a86130a1bda187cc66b2f93a0bd03a",
        "pytorch_model.bin": "4ebff90f182961d1dc7c8cf481289b5c926610fe89993b5b02f1a61fb29dfa45",
    }),
}


def verify(path, expected):
    with path.open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != expected:
            raise ValueError(f"SHA256 mismatch: {path}")


RELEASE = "https://github.com/Serpens-HBC672/Audio-Processing-Misc/releases/download/models-v1/"
MANIFEST = Path(__file__).resolve().parents[1] / "docs/releases/models-v1.tsv"


def mirrors():
    result = {}
    for line in MANIFEST.read_text(encoding="utf-8").splitlines():
        group, asset, digest, url = line.split("\t")
        prefix = "https://huggingface.co/" + SOURCES[group][0] + "/"
        if (not url.startswith(prefix) or SOURCES[group][2].get(url[len(prefix):]) != digest
                or not asset or Path(asset).name != asset or url in result):
            raise ValueError(f"Bad release manifest entry: {asset}")
        result[url] = RELEASE + asset
    return result


def download(url, part, digest):
    # The SheetSage2 backbone exceeds GitHub's per-asset size limit.
    urls = [url]
    if url == RELEASE + "sheet-backbone.safetensors":
        urls = [url + ".part" + str(i) for i in range(4)]
    with part.open('xb') as f:
        for segment in urls:
            with urllib.request.urlopen(segment, timeout=120) as response:
                shutil.copyfileobj(response, f, length=1024**2)
    verify(part, digest)


def fetch(name, offline=False, source="auto"):
    if source not in {"auto", "upstream", "release"}:
        raise ValueError(f"Unknown weight source: {source}")
    if not offline and name in vocal_weights.ARCHIVES:
        if source == "release":
            raise ValueError(f"{name} is upstream-only. Use --source upstream.")
        return vocal_weights.acquire_zip(name, HOME, download, verify)
    mirror = {} if offline or source == "upstream" else mirrors()
    repo, folder, files = SOURCES[name]
    for file, digest in files.items():
        dest = HOME / folder / file
        print("Checking", dest, flush=True)
        if dest.exists() or offline:
            verify(dest, digest)
            continue
        if name == "rmvpe" and source != "release":
            existing = HOME / "ROSVOT/checkpoints/rmvpe/model.pt"
            if existing.is_file() and not existing.is_symlink():
                verify(existing, digest)
                dest.parent.mkdir(parents=True, exist_ok=True)
                # The upstream bundles publish byte-identical files. Never
                # overwrite a cache that appeared during a concurrent install.
                try:
                    os.link(existing, dest)
                except FileExistsError:
                    verify(dest, digest)
                except OSError:
                    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
                        part = Path(tmp) / "copy"
                        shutil.copyfile(existing, part)
                        verify(part, digest)
                        os.link(part, dest)
                print("Reused verified ROSVOT RMVPE", flush=True)
                continue
        url = f"https://huggingface.co/{repo}/{file}"
        asset = mirror.get(url)
        if source == "release" and not asset:
            raise ValueError(f"{name} is upstream-only. Use --source upstream.")
        dest.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
            part = Path(tmp) / 'download'
            if asset:
                print("GitHub Release:", asset, flush=True)
                try:
                    download(asset, part, digest)
                except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
                    if source != "auto":
                        raise
                    # A digest mismatch is a hard failure, never a reason to retry elsewhere.
                    print(f"Release unavailable ({exc}), using pinned upstream", file=sys.stderr)
                    part.unlink(missing_ok=True)
                    download(url, part, digest)
            else:
                print("Upstream:", url, flush=True)
                download(url, part, digest)
            os.link(part, dest)  # Atomic, never replace an existing weight.


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('models', choices=sorted(SOURCES), nargs='+')
    parser.add_argument('--verify-only', action='store_true')
    parser.add_argument('--source', choices=['auto', 'release', 'upstream'], default='auto')
    args = parser.parse_args()
    for model in args.models:
        fetch(model, args.verify_only, args.source)
