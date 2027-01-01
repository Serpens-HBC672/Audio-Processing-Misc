"""Install only the components selected by a route. Nothing runs on import."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import venv

if __package__:
    from . import gpu_plan, model_code, model_fetch, models, musescore
    from .model_presets import collect, MANUAL, SOURCES, WEIGHTS
else:
    import gpu_plan, model_code, model_fetch, models, musescore
    from model_presets import collect, MANUAL, SOURCES, WEIGHTS

ROOT = Path(__file__).resolve().parents[1]
HOME = model_fetch.HOME
PACKAGES = {
    "lyrics": "lyrics",
    "game": "game", "rosvot": "rosvot", "vocalparse": "vocalparse",
    "mr-mt3": "mr-mt3", "yourmt3": "yourmt3", "pop2piano": "pop",
    "transkun": "transkun", "tsumugi": "inference", "perf2score": "inference",
    "tsumugi-cover": "cover", "tsumugi-vocal": "cover",
}


def required_files(name):
    if name in {"lyrics", "stars"}:
        return [HOME / "STARS/modules/stars/stars.py", *models.weights(*WEIGHTS[name])]
    return models.MODELS[name]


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


def environment_path(family, build="cpu"):
    return HOME / "runtimes" / (family + "-" + build) / (
        "Scripts/python.exe" if os.name == "nt" else "bin/python")


def install_runtime(family, *, browser=False, build="cpu", card=None):
    """Never pip-install into an existing user environment."""
    python = environment_path(family, build)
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

    if build != "cpu" or family not in ("pdf", "game"):
        deps = ["torch==2.8.0", "torchaudio==2.8.0"]
        if family in ("mr-mt3", "yourmt3"):
            deps.append("torchvision==0.23.0")
        if sys.platform != "darwin":
            deps += ["--index-url", f"https://download.pytorch.org/whl/{build}"]
        pip(*deps)
    req = "inference" if family == "transkun" else family
    if family == "game" and build != "cpu":
        pip("numpy==2.2.6", "mido==1.3.3", "onnxruntime-gpu==1.22.0")
    else:
        pip("-r", ROOT / "tools" / f"requirements-{req}.txt")
    if family == "pdf" and browser:
        pip("-r", ROOT / "tools/requirements-verovio.txt")
        if not (os.environ.get("PIANO_CHROME") or shutil.which("google-chrome")):
            subprocess.run([python, "-m", "playwright", "install", "chromium"], check=True)
    if family == "transkun":
        pip("--no-deps", "transkun==2.0.1")
    if build != "cpu":
        gpu_plan.probe(python, card, family == "game")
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


def scheduled_runtimes(names, policy, install, pdf):
    """Keep CUDA and CPU wheels isolated; a CUDA build can also run CPU-only stages."""
    env = dict(os.environ)
    primary = sys.executable
    requests = requests_for(names, pdf) + [("sheetsage2", "cover")]
    targets = policy["targets"]
    # Honor the previously supported custom cover environments on Windows.
    for alias in ("tsumugi", "tsumugi-vocal"):
        if env.get(key(alias)):
            env.setdefault(key("sheetsage2"),env[key(alias)])
            break
    # A single Cover environment suffices for all three independent processes.
    families = {family for name, family in requests
                if targets.get(gpu_plan.STAGE.get(name,name)) == "cuda" and not env.get(key(name))}
    done = set()
    checked = set()
    for name, family in requests:
        stage = gpu_plan.STAGE.get(name,name)
        if env.get(key(name)):
            if not Path(env[key(name)]).is_absolute() or not Path(env[key(name)]).is_file():
                raise ValueError(f"Invalid override {key(name)}")
        else:
            build = policy["build"] if family in families else "cpu"
            managed = environment_path(family,build)
            if install and family not in done:
                try:
                    install_runtime(family,build=build,card=policy["card"],browser=family=="pdf")
                    if build != "cpu":
                        checked.add((str(managed), name=="game"))
                except (subprocess.SubprocessError, OSError):
                    affected = [gpu_plan.STAGE.get(n,n) for n,f in requests if f==family and not os.getenv(key(n))]
                    if build == "cpu" or set(affected).intersection(policy["strict"]):
                        raise
                    print(f"{family}: CUDA setup failed, preparing CPU runtime", flush=True)
                    families.remove(family)
                    for s in affected:
                        targets[s] = "cpu"
                    managed = install_runtime(family)
                done.add(family)
            if not install and (not managed.is_file() or not (managed.parent.parent/".piano-ready").is_file()):
                other = "cpu" if build!="cpu" else policy["build"]
                if other and family in ("cover","inference","game","rosvot","yourmt3","lyrics") and stage not in policy["strict"]:
                    alternate = environment_path(family,other)
                    if alternate.is_file() and (alternate.parent.parent/".piano-ready").is_file():
                        managed = alternate
                        if other=="cpu":
                            targets[stage]="cpu"
                            print(f"{stage}: using installed CPU runtime")
            if managed.is_file() and (managed.parent.parent/".piano-ready").is_file():
                env[key(name)] = str(managed)
        if targets.get(stage)=="cuda":
            candidate = (env.get(key(name),sys.executable), name=="game")
            if candidate not in checked:
                try:
                    gpu_plan.probe(candidate[0], policy["card"], candidate[1])
                    checked.add(candidate)
                except (subprocess.SubprocessError, OSError):
                    if stage in policy["strict"]:
                        raise
                    print(f"{stage}: CUDA probe failed, using CPU")
                    targets[stage] = "cpu"
        if name=="transkun":
            primary = env.get(key(name),primary)
    env[gpu_plan.PLAN] = json.dumps(policy)
    return primary,env
