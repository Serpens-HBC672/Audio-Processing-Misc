"""Terminal model selector. Print a plan by default, and use the normal Rust converter."""
import argparse
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys

if __package__:
    from . import lyrics_plan
    from . import model_setup as setup, cover_profiles as profiles
    from .model_presets import GOALS, PRESETS, MANUAL, SYMBOLIC, options, pipeline, stages
else:
    import lyrics_plan
    import model_setup as setup, cover_profiles as profiles
    from model_presets import GOALS, PRESETS, MANUAL, SYMBOLIC, options, pipeline, stages


def parse(argv):
    p = argparse.ArgumentParser(prog="piano choose", description="按输入、用途和设备选择钢琴处理方案")
    p.add_argument("input", nargs="?", type=Path, help="音频、视频、MIDI 或音符 JSON")
    p.add_argument("-o", "--out", type=Path, help="新输出目录")
    p.add_argument("--list", action="store_true", help="离线列出可选组合")
    p.add_argument("--goal", choices=GOALS)
    p.add_argument("--preset", choices=PRESETS)
    p.add_argument("--game-steps", type=int, choices=(8,16,32), help="audio-fidelity 的 GAME 迭代次数，默认 8")
    for flag in ("boundary", "voicing"):
        p.add_argument("--game-" + flag, type=float, help="audio-fidelity 的 GAME 阈值，默认 0.2")
    p.add_argument("--lyrics", type=Path, help="lyrics-fidelity 本地歌词，优先使用 UTF-8 LRC")
    p.add_argument("--language", choices=("auto", "zh", "en", "ja", "yue", "instrumental"),
                   help="audio-fidelity / lyrics-fidelity 歌唱语言，中文/英文计时歌词支持 STARS")
    p.add_argument("--score", choices=("kernel", "perf2score"), help="覆盖方案的制谱器")
    p.add_argument("--gpu-info", action="store_true", help="列出可见显卡、驱动和 CUDA 安装候选")
    p.add_argument("--device-map", default="", help="Full-Fidelity / Lyrics-Fidelity，如 tsumugi=cuda,sheetsage2=cpu,cover=cpu")
    p.add_argument("--device", choices=("cpu", "cuda", "auto"), default="auto")
    p.add_argument("--seconds", type=int, default=600, help="处理开头 1 到 600 秒")
    p.add_argument("--export", help="逗号分隔 midi,xml,pdf,wav,mp4")
    p.add_argument("--pdf-engine", choices=("musescore", "verovio"),
                   default=os.getenv("PIANO_PDF_ENGINE", "musescore"))
    p.add_argument("--title", default="")
    p.add_argument("--artist", default="")
    hands = p.add_mutually_exclusive_group()
    hands.add_argument("--raw", action="store_true", help="无简化、无力度调整")
    hands.add_argument("--playable", action="store_true", help="应用双手简化")
    hands.add_argument("--playability", type=lambda v: "complete" if v=="studio" else v, choices=("complete", "playable", "raw"))
    p.add_argument("--melody-mode", choices=("off", "report", "enhance"), help="Full-Lead 复核方式")
    style = p.add_mutually_exclusive_group()
    style.add_argument("--style", choices=profiles.STYLES)
    style.add_argument("--compare-styles", type=lambda s:s.split(","), metavar="legacy,fidelity")
    p.add_argument("--verify-with", type=lambda s:s.split(","), metavar="yourmt3,transkun",
                   help="双线复核可选器乐检查，lyrics-fidelity 另可加 rosvot")
    p.add_argument("--resume-stages", type=Path, help="Full-Fidelity / Audio-Fidelity 从中断目录校验、恢复各阶段到新目录")
    p.add_argument("--reuse-analysis", type=Path, help="从上次输出目录复用相同录音的分析")
    for key in profiles.KEYS:
        p.add_argument("--" + key.replace("_", "-"), type=int if key == "seed" else float)
    p.add_argument("--height", choices=("540","720","1080"))
    p.add_argument("--sfz",type=Path,help="本地 SFZ，需 sfizz_render")
    p.add_argument("--lufs",type=int,help="目标响度 -40 到 -10 LUFS，保留真峰值余量")
    p.add_argument("--sound", choices=("lite","full","dynamic","clarity","master","concert"))
    for acoustic in ("hammer","pedal-noise","resonance","room"):
        p.add_argument("--"+acoustic,type=int,metavar="0..100")
    p.add_argument("--fps", choices=("24","30","60"))
    p.add_argument("--source", choices=("auto", "release", "upstream"), default="auto",
                   help="选择模型权重来源，不影响代码和 Python 包来源")
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--fetch", action="store_true", help="准备方案所需的固定源码和权重")
    mode.add_argument("--install", action="store_true", help="另安装独立推理环境，推荐 Python 3.12")
    p.add_argument("--run", action="store_true", help="执行转换，否则只预览或准备环境")
    a = p.parse_args(argv)
    if a.sfz and (a.sound or not a.sfz.is_file()):
        p.error("--sfz 需要本地文件且不能与 --sound 同用")
    if a.lufs is not None and not -40<=a.lufs<=-10:
        p.error("LUFS 超出范围")
    for v in (a.hammer,a.pedal_noise,a.resonance,a.room):
        if v is not None and (not 0<=v<=100 or a.sound in (None,"lite")):
            p.error("声学参数需要多层音源 --sound，范围 0..100")
    if not 1 <= a.seconds <= 600:
        p.error("--seconds 须在 1 到 600 之间")
    if a.list and (a.run or a.install or a.fetch):
        p.error("--list 只查看，不能同时下载或运行")
    return a


def prompt(items, label):
    for i, text in enumerate(items.values(), 1):
        print(f"  {i:2}. {text}")
    while True:
        x = input(label + "（输入序号，q 退出） ").strip()
        if x.lower() == "q":
            raise SystemExit(0)
        if x.isdecimal() and 1 <= int(x) <= len(items):
            return list(items)[int(x)-1]


def describe(key, route, override):
    score = override or route.score
    names = stages(route, score)
    status = ("无歌词时 " + setup.weight_state(names + ("lyrics",))) if key in ("lyrics-fidelity", "audio-fidelity") else setup.weight_state(names)
    return f"{key}  {pipeline(route, score)}\n      {route.note} · {status}"


def select(a, interactive):
    symbolic = a.input.suffix.lower() in SYMBOLIC if a.input else None
    choices = options(a.goal, symbolic, a.device)
    if a.preset:
        choices = {k: v for k, v in choices.items() if k == a.preset}
    if not choices:
        raise ValueError("输入类型、设备与方案不匹配。MIDI/JSON 请用 midi 或 engrave，CPU 方案请用 --device cpu")
    if a.list or (not interactive and not a.preset and len(choices) > 1):
        for k, v in choices.items():
            print(describe(k, v, a.score))
        if not a.list and (a.run or a.install or a.fetch):
            raise ValueError("请用 --preset 指定上面的一种方案")
        return None
    if len(choices) == 1:
        return next(iter(choices))
    goals = {k: label for k, label in GOALS.items() if any(v.goal == k for v in choices.values())}
    goal = prompt(goals, "要处理什么") if len(goals) > 1 else next(iter(goals))
    menu = {k: describe(k, v, a.score) for k, v in choices.items() if v.goal == goal}
    return prompt(menu, "选择处理方案") if len(menu) > 1 else next(iter(menu))


def performance(a, route):
    if a.raw:
        return "raw"
    if a.playable:
        return "playable"
    if a.playability:
        return a.playability
    if route.model in profiles.COVER_MODELS:
        return "complete"
    return "playable" if route.playable else "raw"


def command(a, route, score, python):
    binary = os.environ.get("PIANO_CLI", "target/release/piano" + (".exe" if os.name == "nt" else ""))
    args = [binary, "--python", python, "convert", str(a.input.resolve()), "-o", str(a.out),
            "--device", a.device, "--score", score, "--export", a.export, "--seconds", str(a.seconds)]
    if "pdf" in a.export.split(","):
        args.extend(["--pdf-engine", a.pdf_engine])
    if a.title:
        args.append("--title=" + a.title)
    if a.artist:
        args.append("--artist=" + a.artist)
    if route.model:
        args.extend(["--model", route.model])
    if route.protect_vocals and a.melody_mode != "off":
        args.append("--protect-vocals")
        if a.melody_mode:
            args.extend(["--melody-mode", a.melody_mode])
    if getattr(a, "lyrics_config", None):
        args.extend(["--lyrics-config", json.dumps(a.lyrics_config, separators=(",", ":"))])
    if a.verify_with:
        args.extend(["--verify-with", ",".join(a.verify_with)])
    mode = performance(a, route)
    if mode == "playable":
        args.append("--playable")
    elif route.model in profiles.COVER_MODELS:
        args.extend(["--playability", mode])
    for key in (*profiles.KEYS, "style", "reuse_analysis", "height", "fps", "sound", "hammer", "pedal_noise", "resonance", "room", "sfz", "lufs"):
        value = getattr(a, key)
        if value is not None:
            args.append("--" + key.replace("_", "-") + "=" + str(value))
    if a.compare_styles:
        args.extend(["--compare-styles", ",".join(a.compare_styles)])
    return args


def main(argv=None):
    a = parse(argv)
    if a.gpu_info:
        setup.gpu_plan.show()
        return
    interactive = not (a.list or a.preset or a.run or a.install or a.fetch) and sys.stdin.isatty()
    if interactive and not a.input:
        path = input("本地音频、视频或 MIDI 路径 ").strip().strip('"')
        if not path:
            raise ValueError("未指定输入文件")
        a.input = Path(path).expanduser()
    selected = select(a, interactive)
    if not selected:
        return
    route = PRESETS[selected]
    a.lyrics_config = None
    if selected != "audio-fidelity" and any(x is not None for x in (a.game_steps,a.game_boundary,a.game_voicing)):
        raise ValueError("--game-* 仅适用于 audio-fidelity")
    if selected == "audio-fidelity":
        if a.lyrics or a.language == "instrumental" or "rosvot" in (a.verify_with or []):
            raise ValueError("audio-fidelity 只接受人声音频方案，已包含 ROSVOT，无须歌词")
        if a.reuse_analysis or a.compare_styles or a.melody_mode == "off" or a.style == "legacy":
            raise ValueError("audio-fidelity 需要新分析和 fidelity 风格，不能关闭复核")
        a.style = "fidelity"
        opts = dict(steps=a.game_steps or 8,
                    boundary=.2 if a.game_boundary is None else a.game_boundary,
                    voicing=.2 if a.game_voicing is None else a.game_voicing)
        if not (0 < opts["boundary"] < 1 and 0 < opts["voicing"] < 1):
            raise ValueError("GAME 阈值必须在 0 和 1 之间")
        print("GAME", opts)
        a.lyrics_config = dict(audio=True, game=opts, language=a.language or "auto",
                               rosvot=True, stars=False, path=None, timed=False,
                               report_only=a.raw or a.playability == "raw" or a.melody_mode == "report")
    elif selected == "lyrics-fidelity":
        route, a.lyrics_config = lyrics_plan.resolve(a, PRESETS)
    elif a.lyrics or a.language:
        raise ValueError("--lyrics 仅适用于 lyrics-fidelity，--language 也支持 audio-fidelity")
    dual = selected == "full-fidelity" or bool(a.lyrics_config)
    if a.resume_stages and (a.reuse_analysis or selected not in ("full-fidelity","audio-fidelity") or not a.run
                            or not (a.resume_stages / "stages.json").is_file()):
        raise ValueError("--resume-stages needs full-fidelity or audio-fidelity --run, an existing stages.json and no --reuse-analysis")
    if a.device_map and not dual:
        raise ValueError("--device-map requires a vocal fidelity preset")
    score = a.score or route.score
    mode = performance(a, route)
    if selected == "full-fidelity":
        if a.melody_mode == "off" or a.compare_styles or a.style not in (None, "fidelity"):
            raise ValueError("full-fidelity 需要两路复核，仅使用 fidelity 风格。只检查可用 --melody-mode report")
        a.style = "fidelity"
    if "fidelity" in (a.compare_styles or [a.style]) and (not route.protect_vocals or a.melody_mode == "off"):
        raise ValueError("fidelity 需要 full-fidelity 或启用人声复核的 full-lead")
    extra = tuple(a.verify_with or ())
    if extra and (not dual or len(set(extra)) != len(extra)
                  or set(extra) - {"yourmt3", "transkun"}):
        raise ValueError("双线复核支持 --verify-with yourmt3,transkun，Transkun 需要 CPU")
    if extra:
        print("器乐复核", ", ".join(extra))
    cover = route.model in profiles.COVER_MODELS
    if not cover and any(getattr(a,k) is not None for k in (*profiles.KEYS,"style","compare_styles","reuse_analysis")):
        raise ValueError("编曲参数仅适用于 Piano Cover V2")
    if a.melody_mode and not route.protect_vocals:
        raise ValueError("--melody-mode 需要 full-lead 或 full-fidelity")
    if mode == "raw" and a.melody_mode == "enhance":
        raise ValueError("raw 不允许力度增强")
    if cover:
        print("编曲参数", profiles.profiles(vars(a)), "· 演奏", mode)
    if a.melody_mode == "off":
        from dataclasses import replace
        route = replace(route, protect_vocals=False, label=PRESETS["full-vocal"].label, note="已禁用人声复核")
    if route.protect_vocals and a.source == "release" and (a.install or a.fetch):
        raise ValueError("GAME 和 ROSVOT 权重来自上游，请使用 --source auto")
    names = stages(route, score) + extra
    if not a.lyrics_config and "game" in names and os.getenv("PIANO_GAME_LANGUAGE", "auto") not in {"auto", "ja", "zh", "en", "yue"}:
        raise ValueError("PIANO_GAME_LANGUAGE 必须为 auto、ja、zh、en 或 yue")
    if a.input and not a.input.name:
        raise ValueError('请选择文件')
    if a.input and not a.out:
        a.out = a.input.with_name(a.input.stem + "-" + selected)
    if interactive and a.export is None:
        a.export = prompt({"midi,xml": "MIDI + MusicXML", "midi,xml,pdf": "另存 PDF（默认 MuseScore Studio）",
                           "midi,xml,wav,mp4": "另存 WAV 和落音视频",
                           "midi,xml,pdf,wav,mp4": "全部格式（默认 MuseScore Studio）"}, "需要哪些文件")
    a.export = a.export or "midi,xml,wav,mp4"
    formats = set(a.export.split(","))
    if not formats <= {"midi", "xml", "pdf", "wav", "mp4"}:
        raise ValueError("--export 中含有未知格式")
    notation = bool(formats & {"xml", "pdf"})
    if cover and not notation and a.score is None:
        score = "kernel"
        names = stages(route, score) + extra
    names = lyrics_plan.stages(names, a.lyrics_config)
    if score == "perf2score" and not notation:
        raise ValueError("Perf2Score 需要导出 xml 或 pdf，请调整 --export 或改用 --score kernel")
    print(f"[{selected}] {pipeline(route, score, a.raw, notation, mode, a.melody_mode)}")
    print(route.note, "·", setup.weight_state(names))
    print("设备", a.device, "· 导出", a.export, "· 目录", a.out or "未指定")
    if interactive:
        actions = {"run": "用本地环境转换", "plan": "仅预览命令"}
        if not set(names) & MANUAL and (set(names) - {"basic-pitch"} or "pdf" in formats):
            actions["fetch"] = "准备源码和权重后转换（自备环境）"
            if a.device != "cuda" or dual:
                actions["install"] = "准备源码、权重和隔离环境后转换（可能下载数 GB）"
        action = prompt(actions, "下一步")
        a.run, a.fetch, a.install = action != "plan", action == "fetch", action == "install"
    if a.run:
        if not a.input or not a.input.is_file():
            raise ValueError("运行需要已有输入文件")
        if a.out.exists() or a.out.is_symlink() or not a.out.parent.is_dir():
            raise ValueError("请用 -o 指定现有父目录下的新目录")
    if (a.install or a.fetch) and set(names) & MANUAL:
        raise ValueError("此方案需要手动准备研究缓存或检查点，请参阅 docs/headless.md")
    # Standalone Studio rendering requires no extra Python packages. Existing
    # routes keep their PDF environments for the legacy verification scripts.
    pdf_runtime = "pdf" in formats and (a.pdf_engine == "verovio" or not route.protect_vocals)
    policy = None
    if dual and (a.install or a.run or a.device_map or not a.fetch):
        policy = setup.gpu_plan.plan(names, a.device, a.device_map)
        if not policy and (a.resume_stages or selected == "audio-fidelity"):
            # CPU runs also need durable checkpoints from the first attempt.
            policy = setup.gpu_plan.plan(names,"cpu","sheetsage2=cpu")
        if a.resume_stages:
            policy["resume"] = str(a.resume_stages.resolve())
        if policy:
            print(selected, policy["build"], policy["targets"], "strict:", policy["strict"])
    if a.install or a.run:
        setup.validate(names, "auto" if policy else a.device, a.install, pdf_runtime)
    if a.install and "pdf" in formats and a.pdf_engine == "musescore":
        cli = os.environ.get("PIANO_CLI")
        if cli and not os.environ.get("PIANO_MUSESCORE"):
            subprocess.run([cli, "engines", "install", "musescore"], check=True)
        else:
            setup.musescore.locate(install=True)
    if a.fetch or a.install:
        setup.acquire(names, a.source)
    if policy and (a.install or a.run):
        python, env = setup.scheduled_runtimes(names, policy, a.install, pdf_runtime)
        print("Resolved stages:", policy["targets"])
    else:
        python, env = setup.runtimes(names, a.device, a.install, pdf_runtime, pdf_engine=a.pdf_engine)
    if policy:
        # The native converter sees a mixed route. Individual workers receive concrete targets.
        a.device = "auto"
    if not a.input:
        return
    args = command(a, route, score, python)
    commands = [args]
    if route.review:
        check = argparse.Namespace(**vars(a))
        check.out = a.out / route.review
        check.export = "midi"
        commands.append(command(check, PRESETS[route.review], "kernel", python))
    for k, value in sorted(env.items()):
        if k.startswith("PIANO_") and k.endswith("_PYTHON") and os.environ.get(k) != value:
            print(f"{k}={value}")
    for cmd in commands:
        print(subprocess.list2cmdline(cmd) if os.name == "nt" else shlex.join(cmd), flush=True)
    if a.run:
        for name in names:
            missing = next((p for p in setup.required_files(name) if not p.is_file()), None)
            if missing:
                raise ValueError(f"缺少 {missing}，请使用 --fetch 或 --install，详见 docs/headless.md")
        for cmd in commands:
            subprocess.run(cmd, env=env, check=True)
        if route.review:
            if __package__:
                from .vocal_review import write_report
            else:
                from vocal_review import write_report
            write_report(a.out, check.out)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as exc:
        raise SystemExit(str(exc)) from None
    except (EOFError, KeyboardInterrupt):
        raise SystemExit(130) from None
