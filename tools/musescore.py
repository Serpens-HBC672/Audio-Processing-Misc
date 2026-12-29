"""Locate an independent MuseScore Studio process or fetch a pinned official build."""
import argparse
import hashlib
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
import urllib.request

VERSION = "4.7.8"
URL = f"https://github.com/musescore/MuseScore/releases/download/v{VERSION}/"
FILES = {
    "aarch64": [
        "MuseScore-Studio-4.7.8.261202124-aarch64.AppImage",
        "384b02f16147eb1dcdf7f75fd41f6dbee8faaa1cd7aa0d2b9e396e1b6b204eba"
    ],
    "x86_64": [
        "MuseScore-Studio-4.7.8.261202124-x86_64.AppImage",
        "afd44bd4917225b6ec6e7030ed2e9085250ac5f33e5ff617d7f9cdab7b4d5979"
    ],
    "windows": [
        "MuseScore-Studio-4.7.8.261202124-x86_64.msi",
        "1c0e0b3d25c5ca67aaffef0e6930a04c52e1e2c75c94170902bcff8b33c12dad"
    ],
    "macos": [
        "MuseScore-Studio-4.7.8.261202124.dmg",
        "9d6f24d9cdf7293a1c6e9c5486e8f281ea18c91bf6794c48bc20ded255e63207"
    ]
}
HOME = Path(os.environ.get("PIANO_MODELS", Path(__file__).resolve().parents[1] / "models")).resolve()
CACHE = HOME / "tools" / "musescore" / VERSION


def platform_key():
    if sys.platform == "win32":
        return "windows"
    if sys.platform == "darwin":
        return "macos"
    return platform.machine().lower() if sys.platform.startswith("linux") else ""


def verify(binary, digest):
    with binary.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != digest:
            raise ValueError(f"Invalid MuseScore SHA-256: {binary}")


def fetch():
    key = platform_key()
    if key not in FILES:
        raise ValueError("Install MuseScore Studio 4 and set PIANO_MUSESCORE to its executable")
    name, digest = FILES[key]
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / name
    if path.is_symlink():
        raise ValueError(f"Refusing symbolic link: {path}")
    if path.exists():
        verify(path, digest)
    else:
        print(f"Downloading MuseScore Studio {VERSION} from {URL + name}", flush=True)
        with tempfile.TemporaryDirectory(dir=CACHE) as folder:
            tmp = Path(folder) / name
            with urllib.request.urlopen(URL + name, timeout=120) as res, tmp.open("xb") as dst:
                shutil.copyfileobj(res, dst, 1024**2)
            verify(tmp, digest)
            if name.endswith(".AppImage"):
                tmp.chmod(0o755)
            os.link(tmp, path)
    print("Verified:", path, flush=True)
    return path


def locate(explicit=None, install=False):
    chosen = explicit or os.environ.get("PIANO_MUSESCORE")
    if chosen:
        p = Path(chosen).expanduser()
        if not p.is_absolute() or not p.is_file():
            raise ValueError("PIANO_MUSESCORE / --musescore must be an absolute executable path")
        return p
    key = platform_key()
    if key in FILES and FILES[key][0].endswith(".AppImage"):
        name, digest = FILES[key]
        if (CACHE / name).is_file():
            verify(CACHE / name, digest)
            return CACHE / name
        if "PIANO_MODELS" not in os.environ:
            cache = Path(os.getenv("XDG_CACHE_HOME", Path.home() / ".cache"))
            native = cache / "piano" / "musescore" / VERSION / name
            if native.is_file():
                verify(native, digest)
                return native
        if install:
            return fetch()
    if key == "windows":
        for folder in ("ProgramFiles", "LOCALAPPDATA"):
            if folder in os.environ:
                for prefix in ("", "Programs"):
                    p = Path(os.environ[folder]) / prefix / "MuseScore 4/bin/MuseScore4.exe"
                    if p.is_file():
                        return p
    if key == "macos":
        for folder in (Path("/Applications"), Path.home() / "Applications"):
            p = folder / "MuseScore 4.app/Contents/MacOS/mscore"
            if p.is_file():
                return p
    for cmd in ("MuseScore4", "mscore4", "musescore4", "mscore", "musescore"):
        found = shutil.which(cmd)
        if found:
            return Path(found).resolve()
    if install:
        path = fetch()
        raise ValueError(f"Open the verified installer {path}, install MuseScore Studio and rerun")
    raise ValueError("MuseScore Studio not found. Use piano pdf --install or set PIANO_MUSESCORE")


def export(source, dest, binary, style):
    env = os.environ.copy()
    cmd = [str(binary)]
    if sys.platform.startswith("linux"):
        if binary.name.endswith(".AppImage"):
            env["APPIMAGE_EXTRACT_AND_RUN"] = "1"
        if not env.get("DISPLAY") and not env.get("WAYLAND_DISPLAY"):
            if shutil.which("xvfb-run") and shutil.which("xauth"):
                cmd = ["xvfb-run", "-a", *cmd]
                env["QT_QPA_PLATFORM"] = "xcb"
            else:
                env.setdefault("QT_QPA_PLATFORM", "offscreen")
            env.setdefault("QT_QUICK_BACKEND", "software")
            env.setdefault("LIBGL_ALWAYS_SOFTWARE", "1")
    if style:
        cmd.extend(["-S", str(style)])
    cmd.extend(["-o", str(dest), str(source)])
    print("MuseScore Studio:", binary, flush=True)
    subprocess.run(cmd, env=env, check=True, timeout=300, cwd=dest.parent)


if __name__ == "__main__":
    argparse.ArgumentParser(description="Download and verify the official MuseScore Studio build").parse_args()
    fetch()
