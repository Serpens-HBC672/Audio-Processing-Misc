"""Offline-only guard for the optional Demucs research environment."""
import hashlib
from pathlib import Path
import subprocess
import sys

WEIGHT = "34c22ccb381c6f9fdbf324f04e1e2fe21aaaf293f5ded163a162697ff9a02ddd"


def vocals_ready(python):
    """Verify the only supported checkpoint before allowing torch to deserialize."""
    if not python:
        return False
    check = """
import demucs, torch, yaml
from pathlib import Path
remote = Path(demucs.__file__).parent / 'remote'
if yaml.safe_load((remote/'htdemucs_6s.yaml').read_text())['models'] != ['5c90dfd2']:
    raise SystemExit(1)
# Demucs resolves the signature through files.txt. A stale mapping would
# miss the verified cache and could trigger a different model download.
names = [line.strip() for line in (remote / 'files.txt').read_text().splitlines()
         if line.strip().split('-', 1)[0] == '5c90dfd2']
if names != ['5c90dfd2-34c22ccb.th']:
    raise SystemExit(1)
print(Path(torch.hub.get_dir()) / 'checkpoints' / names[0])
"""
    try:
        model = Path(subprocess.check_output([python,"-c",check], text=True,
                                              timeout=30, stderr=subprocess.DEVNULL).strip())
        if not model.is_file() or model.stat().st_size != 54996327:
            return False
        with model.open("rb") as f:
            digest = hashlib.sha256()
            for block in iter(lambda: f.read(1024*1024), b""):
                digest.update(block)
            return digest.hexdigest() == WEIGHT
    except (OSError, subprocess.SubprocessError):
        return False



if __name__ == "__main__":
    if not vocals_ready(sys.executable):
        sys.exit("Missing or unverified htdemucs_6s research checkpoint; no weights downloaded.")
