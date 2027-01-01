"""Routes from a user's goal to real piano convert flags. No imports from the ML stack."""
from dataclasses import dataclass

GOALS = {
    "quick": "快速试跑，无需额外模型",
    "solo": "钢琴独奏或混音里的钢琴",
    "melody": "人声或清晰乐器旋律",
    "band": "多乐器混音，保留原始多轨 MIDI",
    "cover": "钢琴编曲（双手简化可选）",
    "score": "已有 MIDI / 音符 JSON，直接制谱或重放",
}


@dataclass(frozen=True)
class Preset:
    goal: str
    model: str
    label: str
    note: str
    score: str = "kernel"
    playable: bool = True
    review: str = ""
    protect_vocals: bool = False


PRESETS = {
    "quick": Preset("quick", "basic-pitch", "Basic Pitch", "内置 CPU，适合先检查音高和导出流程"),
    "solo": Preset("solo", "transkun", "Transkun", "钢琴独奏，CPU，保留踏板和原始复音", playable=False),
    "piano-stem": Preset("solo", "demucs-piano", "Demucs → Basic Pitch", "先分离钢琴，需要已有研究缓存"),
    "game": Preset("melody", "game", "GAME Large 1.0.3", "单主唱干声首选，约 362 MB，ONNX，仅非商用", playable=False),
    "rosvot": Preset("melody", "rosvot", "RMVPE + RWBD → ROSVOT", "单人演唱，词边界辅助切音，解包约 633 MB", playable=False),
    "vocalparse": Preset("melody", "vocalparse", "VocalParse 1.7B", "实验性词曲转录，约 4.1 GB，建议 GPU，时值按预测节拍估算", playable=False),
    "vocal-check": Preset("melody", "game", "GAME Large + ROSVOT 交叉校对",
                          "同一段人声分别转写，保留 GAME 结果，另存 ROSVOT 和分歧时间表，仅非商用",
                          playable=False, review="rosvot"),
    "voice": Preset("melody", "demucs-vocals", "Demucs → Basic Pitch", "先分离人声，需要已有研究缓存"),
    "instrument": Preset("melody", "tsumugi", "Tsumugi", "清晰乐器或混音，约 56 MB，会保留多个声部"),
    "band": Preset("band", "yourmt3", "YourMT3+", "按乐器转录，保留 source.mid，约 562 MB"),
    "memory": Preset("band", "mr-mt3", "MR-MT3", "跨片段记忆，约 583 MB，实验性，需校对音高"),
    "pop": Preset("cover", "pop2piano", "Pop2Piano", "生成钢琴伴奏，可能改变原曲音符"),
    "cover": Preset("cover", "tsumugi-cover", "Tsumugi → SheetSage2 → Piano Cover V2",
                    "多轨、节拍、改编，约 3.29 GB，建议 GPU，仅非商用，可能另取分轨模型"),
    "full": Preset("cover", "tsumugi-cover", "Tsumugi → SheetSage2 → Piano Cover V2",
                   "改编并生成乐谱，约 3.73 GB，建议 GPU，仅非商用，可能另取分轨模型", "perf2score"),
    "full-vocal": Preset("cover", "tsumugi-vocal", "Tsumugi + SheetSage2 人声融合 → Piano Cover V2",
                         "实验性混音改编，保留 vocals.wav 与融合报告，约 3.73 GB，另需分轨，仅非商用", "perf2score"),
    "full-lead": Preset("cover", "tsumugi-vocal",
                        "Tsumugi + SheetSage2 → Piano Cover V2 → GAME / ROSVOT 复核",
                        "单主唱混音，复用分离人声，共识旋律复核与力度增强。仅非商用，使用 --source auto",
                        "perf2score", protect_vocals=True),
    "audio-fidelity": Preset("cover", "tsumugi-vocal",
                             "GAME + ROSVOT + RMVPE 重建人声 → 多轨融合 → Cover V2 → 双线复核",
                             "实验 #1，纯音频，保留原始检测和参考轨，默认完整演奏，仅非商用",
                             "perf2score", protect_vocals=True),
    "lyrics-fidelity": Preset("cover", "tsumugi-vocal",
                              "Tsumugi + SheetSage2 + GAME / RMVPE + 按需 STARS 或 ROSVOT → Cover V2",
                              "实验性，按歌词和语种选择复核器，默认完整编曲，仅限研究。使用 --source auto",
                              "perf2score", protect_vocals=True),
    "full-fidelity": Preset("cover", "tsumugi-vocal",
                            "Tsumugi + SheetSage2 + GAME / ROSVOT → Cover V2 → 人声与器乐双线复核",
                            "保留两条旋律并检查局部漏音，默认不简化。仅非商用，使用 --source auto",
                            "perf2score", protect_vocals=True),
    "etude": Preset("cover", "etude", "Etude + Demucs", "需手动配置分轨缓存和检查点，非商用"),
    "midi": Preset("score", "", "直接读取音符", "跳过音频转录，保留已有演奏", playable=False),
    "engrave": Preset("score", "", "直接读取音符", "跳过音频转录，神经网络制谱，约 442 MB，仅非商用", "perf2score", False),
}

# Each entry represents one inference stage, not necessarily one file.
# Tuple order matters: install source checkouts before writing checkpoints into them.
SOURCES = {
    "lyrics": ("STARS",),
    "rosvot": ("ROSVOT",),
    "vocalparse": ("VocalParse",),
    "mr-mt3": ("MR-MT3",),
    "tsumugi": ("tsumugi",),
    "tsumugi-cover": ("tsumugi", "tsumugi-piano-cover"),
    "perf2score": ("tsumugi-piano-cover",),
}
WEIGHTS = {
    name: (name,) for name in ("game", "rosvot", "vocalparse", "mr-mt3", "yourmt3", "tsumugi", "perf2score", "pop2piano")
}
WEIGHTS["lyrics"] = ("rmvpe",)
WEIGHTS["stars"] = ("stars",)
WEIGHTS["tsumugi-cover"] = ("tsumugi", "sheet", "cover")
SOURCES["tsumugi-vocal"] = SOURCES["tsumugi-cover"]
WEIGHTS["tsumugi-vocal"] = WEIGHTS["tsumugi-cover"]
MANUAL = {"etude", "demucs-vocals", "demucs-piano"}
CPU_ONLY = {"basic-pitch", "transkun"}
SYMBOLIC = {".mid", ".midi", ".json"}


def stages(preset, score):
    extra = ("game", "rosvot") if preset.protect_vocals else ()
    return tuple(n for n in (preset.model, preset.review, *extra, score) if n and n != "kernel")


def options(goal=None, symbolic=None, device="auto"):
    return {key: route for key, route in PRESETS.items()
            if (goal is None or route.goal == goal)
            and (symbolic is None or symbolic == (route.goal == "score"))
            and not (device == "cuda" and route.model in CPU_ONLY)}


def collect(table, names):
    return tuple(dict.fromkeys(item for name in names for item in table.get(name, ())))


def pipeline(preset, score, raw=False, notation=True, mode=None, melody=None):
    steps = [preset.label]
    if mode is None:
        mode = "complete" if preset.model in ("tsumugi-cover", "tsumugi-vocal") else "playable" if preset.playable else "raw"
    if raw:
        mode = "raw"
    if preset.protect_vocals and melody != "off":
        if mode == "raw" or melody == "report":
            steps.append("旋律报告")
        else:
            steps.append("双线保护与局部修复" if preset is PRESETS["full-fidelity"] else "主旋律保护" if mode == "playable" else "主旋律力度增强")
    if mode == "playable":
        steps.append("双手简化")
    elif preset.model in ("tsumugi-cover", "tsumugi-vocal"):
        steps.append("原始编曲" if mode == "raw" else "完整编曲")
    if notation:
        steps.append("Perf2Score（仅非商用）" if score == "perf2score" else "内置制谱")
    return " → ".join(steps)
