"""Full-Fidelity scheduling. No torch imports in the launcher or changes to system drivers."""
import csv
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import time

# Conservative initial admission thresholds, not claims of measured peak usage.
FREE_MIB = {"tsumugi": 3000, "sheetsage2": 5600, "cover": 5100,
            "game": 1400, "rosvot": 2200, "yourmt3": 3000, "perf2score": 3000}
STAGE = {"tsumugi-vocal": "cover"}
PLAN = "PIANO_FIDELITY_SCHEDULE"


def inventory():
    try:
        data = subprocess.check_output([
            "nvidia-smi", "--query-gpu=index,uuid,name,memory.total,memory.free,driver_version,compute_cap",
            "--format=csv,noheader,nounits"], text=True, errors="replace", timeout=6,
            stderr=subprocess.DEVNULL)
        return [dict(index=int(i), uuid=u, name=n, total=int(t), free=int(f),
                     driver=d, capability=float(c)) for i,u,n,t,f,d,c in csv.reader(
                         data.splitlines(), skipinitialspace=True)]
    except (OSError, ValueError, subprocess.SubprocessError):
        return []


def selected(cards):
    visible = os.getenv("CUDA_VISIBLE_DEVICES")
    if visible is None:
        return max(cards, key=lambda g: g["free"], default=None)
    for entry in visible.split(","):
        item = entry.strip()
        if not item or item == "-1":
            break
        candidates = [g for g in cards if str(g["index"]) == item or g["uuid"] == item]
        if candidates:
            return candidates[0]
    return None


def wheel(card):
    if not card or sys.platform not in ("linux","win32") or platform.machine().lower() not in ("amd64","x86_64"):
        return None
    if card["capability"] < 7.0:
        return None
    # Prefer a full driver match over relying on CUDA minor-version compatibility.
    version = tuple(map(int, card["driver"].split(".")[:2]))
    windows = sys.platform == "win32"
    if card["capability"] >= 10:
        return "cu128" if version >= ((570,65) if windows else (570,26)) else None
    return "cu126" if version >= ((560,76) if windows else (560,28)) else None


def plan(names, device, spec):
    stages = ["tsumugi","sheetsage2","cover", *[n for n in names if n in FREE_MIB or n == "transkun"]]
    overrides = {}
    for pair in spec.split(",") if spec else ():
        name, sep, target = pair.partition("=")
        if not sep or name not in stages or name in overrides or target not in ("cpu","cuda","auto"):
            raise ValueError(f"Invalid --device-map entry {pair}. Stages: {', '.join(stages)}")
        if (name == "transkun" or device == "cpu") and target == "cuda":
            raise ValueError(f"{name}: CPU required")
        overrides[name] = target
    if device == "cpu" and not spec:
        return None
    card = selected(inventory()) if device != "cpu" else None
    build = wheel(card)
    if not build and (device == "cuda" or "cuda" in overrides.values()):
        raise ValueError("CUDA unavailable or driver unsupported. Check piano choose --gpu-info")
    if not build and not spec:
        return None
    targets = {}
    strict = []
    for name in stages:
        mode = overrides.get(name, device)
        if name == "transkun" or device == "cpu":
            mode = "cpu"
        if mode == "cuda":
            strict.append(name)
        enabled = build and (mode == "cuda" or mode == "auto" and card["free"] >= FREE_MIB[name])
        targets[name] = "cuda" if enabled else "cpu"
    return dict(card=card, build=build, targets=targets, strict=strict)


def show():
    cards = inventory()
    card = selected(cards)
    print(json.dumps(dict(cards=cards, selected=card, wheel=wheel(card), free_mib_thresholds=FREE_MIB,
                          python=sys.version.split()[0], platform=platform.platform()), indent=2))
    print("Driver inventory only. --install tests CUDA inside each managed runtime.")


def probe(python, card, game=False):
    code = ("import torch; assert torch.cuda.is_available(), 'CUDA unavailable'; "
            "x=torch.ones(8,device='cuda'); assert (x+x).sum().item()==16; "
            "print(torch.__version__,torch.cuda.get_device_name(0))")
    if game:
        code += "; import onnxruntime as ort; assert 'CUDAExecutionProvider' in ort.get_available_providers()"
    subprocess.run([python, "-I", "-c", code], env={**os.environ, "CUDA_VISIBLE_DEVICES":card["uuid"]},
                   check=True, timeout=90)


def scheduled():
    return json.loads(os.environ.get(PLAN, "null"))


def record(folder, entry):
    with (Path(folder)/"device-events.jsonl").open("a",encoding="utf8") as stream:
        stream.write(json.dumps(entry,ensure_ascii=False)+"\n")
    print("[device]", entry, flush=True)


def memory_error(message):
    return any(k in message.lower() for k in ("cuda out of memory", "cuda error: out of memory",
        "cudaerrormemoryallocation", "cuda failure 2:", "torch.cuda.outofmemoryerror",
        "cublas_status_alloc_failed", "cudnn_status_alloc_failed"))


def launch(stage, folder, policy, env, command, cwd, *, cleanup=None):
    """One worker at a time. Only retry known accelerator failures, never skip an observer."""
    key = "sheetsage2" if stage in ("vocal-sheet","features") else stage
    requested = policy["targets"][key]
    strict = key in policy["strict"]
    card = policy["card"]
    device = requested
    if device == "cuda" and not strict:
        live = next((g for g in inventory() if g["uuid"] == card["uuid"]), None)
        if not live or live["free"] < FREE_MIB[key]:
            record(folder,dict(stage=stage,action="preflight_cpu",free_mib=live and live["free"]))
            device = "cpu"
    for attempt in range(2):
        child = dict(env, CUDA_VISIBLE_DEVICES=card["uuid"] if device=="cuda" else "",
                     PIANO_STAGE_DEVICE=device, PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1")
        start = time.monotonic()
        oom = False
        args = command(device)
        print(f"[{stage}] {device} attempt {attempt+1}", flush=True)
        with subprocess.Popen(args, cwd=cwd, env=child, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, text=True, encoding="utf8", errors="replace") as proc:
            for line in proc.stdout:
                print(line, end="", flush=True)
                oom |= memory_error(line)
            status = proc.wait()
        retry = device == "cuda" and not strict and oom
        record(folder,dict(stage=stage,requested=requested,device=device,seconds=round(time.monotonic()-start,3),
                           returncode=status,oom=oom,retry_cpu=retry))
        if retry:
            if cleanup:
                cleanup()
            device = "cpu"
            continue
        if status:
            raise subprocess.CalledProcessError(status, args)
        if oom:
            raise RuntimeError(f"{stage}: worker swallowed CUDA OOM")
        return device
