"""Install only the components selected by a route. Nothing runs on import."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import venv

if __package__:
    from . import model_code, model_fetch, models, musescore
    from .model_presets import collect, MANUAL, SOURCES, WEIGHTS
else:
    import model_code, model_fetch, models, musescore
    from model_presets import collect, MANUAL, SOURCES, WEIGHTS

ROOT = Path(__file__).resolve().parents[1]
HOME = model_fetch.HOME
PACKAGES = {
    "game": "game", "rosvot": "rosvot", "vocalparse": "vocalparse",
    "mr-mt3": "mr-mt3", "yourmt3": "yourmt3", "pop2piano": "pop",
    "transkun": "transkun", "tsumugi": "inference", "perf2score": "inference",
    "tsumugi-cover": "cover", "tsumugi-vocal": "cover",
}


def weight_state(names):
    """A cheap inventory. Actual conversions verify checkpoints before loading."""
    if set(names) & MANUAL:
        return "需手动配置"
    groups = collect(WEIGHTS, names)
    if groups:
        files = models.weights(*groups)
        count = sum(p.is_file() for p in files)
        status = f"权重及配置 {count}/{len(files)}，未试跑"
    else:
        status = "随 Python 包安装" if "transkun" in names else "内置"
    if "transkun" in names and groups:
        status += "，另需 Transkun 包"
    return status


def acquire(names, source):
    groups = collect(WEIGHTS, names)
    if source == "release":
        available = model_fetch.mirrors()
        for group in groups:
            repo, _, files = model_fetch.SOURCES[group]
            if any(f"https://huggingface.co/{repo}/{file}" not in available for file in files):
                raise ValueError(f"{group} 仅提供上游下载，请改用 --source upstream")
    for project in collect(SOURCES, names):
        model_code.prepare(project)
    for group in groups:
        model_fetch.fetch(group, source=source)
    if not groups:
        print(weight_state(names))


def key(name):
    return "PIANO_" + name.upper().replace("-", "_") + "_PYTHON"


def environment_path(family):
    return HOME / "runtimes" / (family + "-cpu") / (
        "Scripts/python.exe" if os.name == "nt" else "bin/python")


def install_runtime(family, *, browser=False):
    """Never pip-install into an existing user environment."""
    python = environment_path(family)
    folder = python.parent.parent
    marker = folder / ".piano-managed"
    ready = folder / ".piano-ready"
    if folder.is_symlink() or (folder.exists() and not marker.is_file()):
        raise ValueError(f"拒绝更改现有目录 {folder}，请另设 PIANO_MODELS")
    if not folder.exists():
        folder.mkdir(parents=True)
        marker.touch(exist_ok=False)
    ready.unlink(missing_ok=True)
    if not python.is_file():
        venv.create(folder, with_pip=True)

    def pip(*args):
        subprocess.run([python, "-m", "pip", "install", *args], check=True)

    if family not in ("pdf", "game"):
        deps = ["torch==2.8.0", "torchaudio==2.8.0"]
        if family in ("mr-mt3", "yourmt3"):
            deps.append("torchvision==0.23.0")
        if sys.platform != "darwin":
            deps += ["--index-url", "https://download.pytorch.org/whl/cpu"]
        pip(*deps)
    req = "inference" if family == "transkun" else family
    pip("-r", ROOT / "tools" / f"requirements-{req}.txt")
    if family == "pdf" and browser:
        pip("-r", ROOT / "tools/requirements-verovio.txt")
        if not (os.environ.get("PIANO_CHROME") or shutil.which("google-chrome")):
            subprocess.run([python, "-m", "playwright", "install", "chromium"], check=True)
    if family == "transkun":
        pip("--no-deps", "transkun==2.0.1")
    ready.touch()
    return python


def requests_for(names, pdf):
    requests = [(n, PACKAGES[n]) for n in names if n in PACKAGES]
    if {"tsumugi-cover", "tsumugi-vocal"}.intersection(names):
        requests.append(("tsumugi", "cover"))
    if pdf:
        requests.append(("pdf", "pdf"))
    return requests


def validate(names, device, install, pdf):
    for name, _ in requests_for(names, pdf):
        override = os.environ.get(key(name))
        if override and (not Path(override).is_absolute() or not Path(override).is_file()):
            raise ValueError(f"{key(name)} 必须指向已有解释器的绝对路径")
        if install and device == "cuda" and name != "pdf" and not override:
            raise ValueError("自动安装提供 CPU 环境。CUDA 请按 docs/headless.md 配好对应解释器，使用 --fetch")


def runtimes(names, device, install=False, pdf=False, *, pdf_engine="musescore"):
    """Set stage-specific Python paths only for this child process."""
    env = dict(os.environ)
    primary = sys.executable
    done = set()
    for name, family in requests_for(names, pdf):
        if not env.get(key(name)) and (device != "cuda" or name == "pdf"):
            managed = environment_path(family)
            if install and family not in done:
                if family == 'pdf' and pdf_engine == 'verovio':
                    install_runtime(family, browser=True)
                else:
                    install_runtime(family)
                done.add(family)
            if managed.is_file() and (managed.parent.parent / ".piano-ready").is_file():
                env[key(name)] = str(managed)
        if name == "transkun":
            primary = env.get(key(name), primary)
    return primary, env
