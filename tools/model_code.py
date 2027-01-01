"""Fetch the pinned Python source trees, without running upstream code or installing packages."""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile

if __package__:
    from .model_fetch import HOME
else:
    from model_fetch import HOME

# The checkout names also match the paths used by tools/models.py.
COMMITS = {
    "STARS": "f0e43e96cfe953f71a6cf9efd8b908b2c9d7e167",
    "ROSVOT": "3c8332bf43adae35f6e4d64971862f2f6139b310",
    "VocalParse": "e7b3946c940a9216a5314f9ba11a19fd70a6befb",
    "MR-MT3": "826ea84a933f93cd707d11e91af711f1d19c8d79",
    "tsumugi": "f97690a37ee22d6bad0074bd0723cf6587758002",
    "tsumugi-piano-cover": "7f25c70680cdeefc7fdcb340aad5bafaa48060bb",
    "Etude": "6b068f240b91dbacbe4eecf761b231648c9e2c71",
}


def git(folder, *args):
    result = subprocess.run(
        ["git", "-C", folder, *args],
        check=True, stdout=subprocess.PIPE, text=True,
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_LFS_SKIP_SMUDGE": "1"},
    )
    return result.stdout.strip()


def verify(folder, commit):
    if folder.is_symlink() or not (folder / ".git").is_dir():
        raise ValueError(f"Expected a Git checkout at {folder}. Install code before weights "
                         "or choose another PIANO_MODELS directory.")
    if git(folder, "rev-parse", "HEAD") != commit:
        raise ValueError(f"Expected {folder} at {commit}. Existing files were left unchanged.")
    # Models and other cache files are untracked and may be present.
    if git(folder, "status", "--porcelain", "--untracked-files=no"):
        raise ValueError(f"Tracked files have local changes in {folder}. Refusing to overwrite.")


def prepare(name, verify_only=False):
    commit = COMMITS[name]
    dest = HOME / name
    if verify_only or dest.exists() or dest.is_symlink():
        verify(dest, commit)
    else:
        HOME.mkdir(parents=True, exist_ok=True)
        # Publish the directory only after checkout and verification succeed.
        with tempfile.TemporaryDirectory(dir=HOME) as tmp:
            folder = Path(tmp) / name
            folder.mkdir()
            git(folder, "init", "--quiet")
            owner = {"STARS": "gwx314", "MR-MT3": "gudgud96", "ROSVOT": "RickyL-2000",
                     "VocalParse": "pymaster17"}.get(name, "anime-song")
            git(folder, "remote", "add", "origin", f"https://github.com/{owner}/{name}.git")
            git(folder, "fetch", "--depth=1", "--no-tags", "origin", commit)
            git(folder, "checkout", "--quiet", "--detach", commit)
            verify(folder, commit)
            folder.rename(dest)
    print(f"{dest} @ {commit}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sources", nargs="+", choices=sorted(COMMITS))
    parser.add_argument("--verify-only", action="store_true", help="check existing sources offline")
    args = parser.parse_args()
    try:
        for source in args.sources:
            prepare(source, args.verify_only)
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"{exc}\n")
