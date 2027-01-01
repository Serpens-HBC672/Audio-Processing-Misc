"""Pure routing and local lyric parsing. No model imports, downloads or inference."""
from dataclasses import replace
import hashlib
import re
from pathlib import Path

STAMP = re.compile(r"\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\]")
OFFSET = re.compile(r"\[offset:\s*([+-]?\d+)\]", re.I)
TIME = r"(\d{1,2}):([0-5]\d):([0-5]\d)[,.](\d{1,3})"


def clean(text):
    return re.sub(r"<\d+:\d+(?:\.\d+)?>|<[^>]*>|\{[^}]*\}", "", text).strip()


def seconds(parts):
    h, m, s, fraction = parts
    return int(h)*3600 + int(m)*60 + int(s) + int(fraction.ljust(3, "0")) / 1000


def parse(path):
    if not path.is_file() or path.stat().st_size > 1024 * 1024:
        raise ValueError("歌词需要本地 UTF-8 文件，最大 1 MiB")
    raw = path.read_bytes()
    data = raw.decode("utf-8-sig").replace("\r\n", "\n").strip()
    ext = path.suffix.lower()
    rows = []
    if ext in (".txt", ".lrc"):
        offset = OFFSET.search(data)
        # Positive LRC offset advances the displayed lyric.
        shift = int(offset[1]) / 1000 if offset else 0
        for line in data.splitlines():
            stamps = STAMP.findall(line)
            content = clean(STAMP.sub("", OFFSET.sub("", line)))
            if not stamps and ext == ".txt" and content and not content.startswith("["):
                rows.append((None, None, content))
            for m, s, ms in stamps:
                rows.append((max(0., seconds(("0", m, s, ms)) - shift), None, content))
    elif ext == ".srt":
        for block in re.split(r"\n\s*\n", data):
            match = re.search(TIME + r"\s*-->\s*" + TIME, block)
            if match:
                rows.append((seconds(match.groups()[:4]), seconds(match.groups()[4:]),
                             clean(" ".join(block[match.end():].splitlines()))))
    elif ext in (".ass", ".ssa"):
        for line in data.splitlines():
            if not line.startswith("Dialogue:"):
                continue
            fields = line.split(",", 9)
            if len(fields) != 10:
                raise ValueError("无效的 ASS Dialogue")
            times = [re.fullmatch(TIME, x.strip()) for x in fields[1:3]]
            if not all(times):
                raise ValueError("无效的 ASS 时间")
            rows.append((*[seconds(t.groups()) for t in times], clean(fields[9].replace("\\N", " "))))
    else:
        raise ValueError("歌词支持 .lrc、.txt、.srt、.ass 和 .ssa")
    if not any(t for _, _, t in rows) or len(rows) > 5000:
        raise ValueError("没有有效歌词或行数超过 5000，请检查格式")
    timed = all(a is not None for a, _, _ in rows)
    if not timed and any(a is not None for a, _, _ in rows):
        raise ValueError("请不要在 TXT 中混用计时行与非计时行")
    cues = []
    if timed:
        seen = set()
        for a, b, line in sorted(rows, key=lambda row: row[0], reverse=True):
            if a in seen:
                continue  # keep the first subtitle, not a parallel translation
            seen.add(a)
            if b is not None and b <= a:
                raise ValueError("歌词结束时间必须晚于开始时间")
            end = min(b or a + 12, a + 12, cues[-1]["start"] if cues else a + 12)
            cues.append(dict(start=a, end=end, text=line))
        cues = [c for c in reversed(cues) if c["text"]]
        if not cues:
            raise ValueError("没有可用的计时歌词")
    return dict(sha256=hashlib.sha256(raw).hexdigest(), cues=cues, lines=len(rows))


def resolve(a, presets):
    lang = a.language or "auto"
    if a.reuse_analysis or a.compare_styles or a.melody_mode == "off" or a.style == "legacy":
        raise ValueError("lyrics-fidelity 不支持缓存复用、风格比较、legacy 或关闭复核")
    checks = list(a.verify_with or [])
    if set(checks) - {"rosvot", "yourmt3", "transkun"} or len(set(checks)) != len(checks):
        raise ValueError("可选复核为 rosvot,yourmt3,transkun，不可重复")
    if lang == "instrumental":
        if a.lyrics or checks or a.melody_mode or a.style:
            raise ValueError("纯器乐路径不接收歌词、人声参数或额外复核")
        print("纯器乐，跳过人声复核与歌词推理")
        return presets["full"], None
    data = parse(a.lyrics) if a.lyrics else {}
    timed = bool(data.get("cues"))
    stars = timed and lang in ("zh", "en")
    rosvot = not timed or "rosvot" in checks
    if a.lyrics and not timed:
        print("TXT 没有时间轴，仅统计行数，不猜测逐行位置。启用 ROSVOT。")
    if timed and not stars:
        print("仅使用行时间与基频，不进行音素对齐。STARS 需要显式 --language zh 或 en。")
    a.style = "fidelity"
    a.verify_with = [x for x in checks if x != "rosvot"]
    config = dict(language=lang, stars=stars, rosvot=rosvot, timed=timed,
                  path=str(a.lyrics.resolve()) if a.lyrics else None, sha256=data.get("sha256"),
                  report_only=a.raw or a.playability == "raw" or a.melody_mode == "report")
    observers = ["GAME", "RMVPE"] + (["STARS"] if stars else []) + (["ROSVOT"] if rosvot else [])
    route = replace(presets["lyrics-fidelity"],
                    label="Tsumugi + SheetSage2 + " + " / ".join(observers) + " → Cover V2 → 双线复核")
    return route, config


def stages(names, config):
    if not config:
        return names
    return tuple(n for n in names if n != "rosvot" or config["rosvot"]) + ("lyrics",) + (
        ("stars",) if config["stars"] else ())
