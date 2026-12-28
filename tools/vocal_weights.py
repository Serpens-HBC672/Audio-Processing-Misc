"""Allowlisted members of the two published archives and the full AST checkpoint."""
import os
from pathlib import Path
import shutil
import tempfile
import zipfile

SOURCES = {
    "game": ("https://github.com/openvpi/GAME/releases/download/v1.0.3/GAME-1.0.3-large-onnx.zip", "game", {
        "GAME-1.0.3-large-onnx/bd2dur.onnx": "6672d56b00f27a20e9bfaa92801c15e394bb520e49031d3ed2515b0a6cf27402",
        "GAME-1.0.3-large-onnx/config.json": "4d62b6d058a820e981184ea6f04605d37659c4331ee01979eb14a14be08af890",
        "GAME-1.0.3-large-onnx/dur2bd.onnx": "49d10d1ea186e43c51fd2c51cedb01a3852d363f1c7056ae77df50f7e8dd0996",
        "GAME-1.0.3-large-onnx/encoder.onnx": "fbda7df8791d5cafd02ed33c65f9926c5514c750278c27fb8a59259b4c1d7464",
        "GAME-1.0.3-large-onnx/estimator.onnx": "0d4a6e13bf475f79967e252b401bb5f317aa6b96bbe6665d5f8b14b42b179926",
        "GAME-1.0.3-large-onnx/segmenter.onnx": "bf05ba683f47f605bc154519032bee0141d3630febccb40e9545ab4a92b28e66"
    }),
    "rosvot": ("https://drive.usercontent.google.com/download?id=1JNtNT37KiLq9uFQqHk7JFs-3trxd3bRh&export=download&confirm=t", "ROSVOT", {
        "checkpoints/rmvpe/model.pt": "19dc1809cf4cdb0a18db93441816bc327e14e5644b72eeaae5220560c6736fe2",
        "checkpoints/rosvot/config.yaml": "2ad2cb756623418c471b7dc2f56175cce88b69a70b4a2c354fa1a78525aa54e2",
        "checkpoints/rosvot/model.pt": "7501fb5f913d971c2f51bcb3063b930027b03206581820a4d2bfdc394c9c3fcb",
        "checkpoints/rwbd/config.yaml": "3bb41f1d9eaa85aa1b3e5b6d94fff4ab4affb39719028ab69b4505974b9a1bc7",
        "checkpoints/rwbd/model.pt": "0bc2d42a6d4b7a05436deb937e2deda1c12de49e5687cfda0bdf6a430120dcd2"
    }),
    "vocalparse": ("pymaster/VocalParse/resolve/4c617b1a88c8e663351d9072c549d81d7f78a36f", "vocalparse-weights", {
        "added_tokens.json": "5013c5218bdeb89710c9a6e2e821cb36bdb01d5d33fe1e3ee04061a8249345f3",
        "chat_template.json": "75a8cfca24f00de72d796fbfed6858fc9614ef3dabd8696684cc3bc03a9c58ff",
        "config.json": "2e74a751548b8ad7d7526d29365ad8144c345d8b412b1152d25dc6698452712f",
        "generation_config.json": "1da527824d81e07118facff437e03f2e24a23311e3bdeb2368973fe77e5f275c",
        "merges.txt": "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5",
        "model.safetensors": "08a69f96082ed962950b7a6e90cd1482e87b132cecab1d805a7a024fcee7b08d",
        "preprocessor_config.json": "45e120a4eda2c20c5d7f2ea9354e63536bf35e27aa573fb7cdf78017b378770d",
        "special_tokens_map.json": "7b376c510ccf9d88bb9bbee41dfc5052122e16e0dec1124a8d8983c59259a9f3",
        "tokenizer.json": "883a12cb2017747bcd180522eb39272f08c199b297795b703e6bcec24c191cd4",
        "tokenizer_config.json": "4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c",
        "vocab.json": "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910"
    }),
}

ARCHIVES = {
    "game": "8a5480539fe7d995800dc0efe149b83a1cd4f4e4a36aa2a1f7665f1765dcac08",
    "rosvot": "b6055e81315b93415c9bd7fc48e10a28a3da1bea960cab7385483bd7443ba852",
}


def acquire_zip(name, home, download, verify):
    url, folder, files = SOURCES[name]
    root = home / folder
    missing = []
    for member, digest in files.items():
        if (root / member).exists():
            verify(root / member, digest)
        else:
            missing.append(member)
    if not missing:
        return
    home.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=home) as tmp:
        archive = Path(tmp) / "archive.zip"
        supplied = os.environ.get(f"PIANO_{name.upper()}_ZIP")
        if supplied:
            archive = Path(supplied)
            verify(archive, ARCHIVES[name])
        else:
            print("Upstream:", url, flush=True)
            download(url, archive, ARCHIVES[name])
        with zipfile.ZipFile(archive) as z:
            for member in missing:
                part = Path(tmp) / "member"
                with z.open(member) as src, part.open("xb") as dst:
                    shutil.copyfileobj(src, dst, 1024**2)
                verify(part, files[member])
                dest = root / member
                dest.parent.mkdir(parents=True, exist_ok=True)
                os.link(part, dest)
                part.unlink()
