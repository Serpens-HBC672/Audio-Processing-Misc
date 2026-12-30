"""Offline A/B/C/D comparison from one verified Full-Lead analysis."""
import argparse
import base64
import json
import math
from pathlib import Path
import random
import shutil
import subprocess
import unicodedata

from tools import models
from tools.cover_profiles import digest


def run(*args):
    subprocess.run(args, check=True)


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def measure(path):
    proc = subprocess.run(["ffmpeg", "-nostdin", "-i", path, "-af",
                           "loudnorm=I=-18:TP=-1:LRA=11:print_format=json", "-f", "null", "-"],
                          check=True, capture_output=True, text=True)
    # Some FFmpeg versions append muxer statistics after the loudnorm object.
    data, _ = json.JSONDecoder().raw_decode(proc.stderr[proc.stderr.rindex("{"):])
    loudness, peak = float(data["input_i"]), float(data["input_tp"])
    assert math.isfinite(loudness) and math.isfinite(peak)
    return loudness, peak


def blind(files):
    # Apply constant gain only. Pick one common loudness with true-peak headroom.
    measured = [(name,*measure(path)) for name,path in files.items()]
    level = min([-18.] + [loudness-peak-2 for _,loudness,peak in measured])
    random.SystemRandom().shuffle(measured)
    dest = Path("listening")
    dest.mkdir()
    key = {}
    for i,(name,loudness,peak) in enumerate(measured,1):
        track = dest / f"{i:02}.flac"
        run("ffmpeg","-v","error","-i",files[name],"-map_metadata","-1","-af",
            f"volume={level-loudness}dB","-c:a","flac",track)
        actual,maximum = measure(track)
        key[track.name] = dict(take=name,lufs=actual,true_peak=maximum)
    Path("comparison/key.json").write_text(json.dumps(key,indent=2))
    print("Listening LUFS", [v["lufs"] for v in key.values()])
    assert all(abs(v["lufs"]-level)<0.5 and v["true_peak"]<0 for v in key.values())


def stats(path, guide):
    notes = read(path/"piano.json")["notes"]
    velocities = sorted(round(n["vel"]*127) for n in notes)
    duration = max(n["start"]+n["dur"] for n in notes)
    exact = folded = top = 0
    # Separate the coverage metric from the stricter velocity decision.
    used = set()
    for cue in guide:
        near = [(i,n) for i,n in enumerate(notes) if abs(n["start"]-cue["start"]) <= .08]
        candidates = [(abs(n["midi"]-cue["midi"]), abs(n["start"]-cue["start"]),i,n)
                      for i,n in near if i not in used and abs(n["midi"]-cue["midi"]) in (0,12)]
        if candidates:
            shift,_,i,n = min(candidates)
            used.add(i)
            folded += 1
            exact += int(not shift)
            top += int(max(m["midi"] for _,m in near)==n["midi"])
    return dict(notes=len(notes), low=sum(n["midi"]<=55 for n in notes),
                notes_per_second=round(len(notes)/duration,2),
                velocity_p05_p95=[velocities[int(len(notes)*p)] for p in (.05,.95)],
                guide=len(guide),exact=exact,octave=folded,top=top)


def credit_text(value):
    # PDF extractors may map the same CJK glyph to a Kangxi radical.
    return "".join(unicodedata.normalize("NFKC",value).split())


def inspect(path, title, artist):
    import fitz
    movie = path/"piano.mp4"
    streams = json.loads(subprocess.check_output(["ffprobe","-v","error","-of","json",
        "-show_entries","stream=codec_name,width,height,r_frame_rate,duration",movie]))["streams"]
    v = next(s for s in streams if s["codec_name"]=="h264")
    a = next(s for s in streams if s["codec_name"]=="aac")
    assert (v["width"],v["height"],v["r_frame_rate"]) == (1920,1080,"60/1")
    assert abs(float(v["duration"])-float(a["duration"])) < .15
    run("ffmpeg","-v","error","-xerror","-i",movie,"-f","null","-")
    def preview(tag, data):
        encoded = base64.b64encode(data).decode()
        for i in range(0,len(encoded),6000):
            print("AUDIT",path.name+"-"+tag,encoded[i:i+6000])
    preview("frame",subprocess.check_output(["ffmpeg","-v","error","-ss","20","-i",movie,
        "-frames:v","1","-vf","scale=512:-2","-f","image2pipe","-c:v","mjpeg","-"]))
    with fitz.open(path/"piano.pdf") as doc:
        header = credit_text(doc[0].get_text())
        assert all(credit_text(s) in header for s in (title,artist)),header[:120]
        for i,page in enumerate(doc):
            pix = page.get_pixmap(matrix=fitz.Matrix(.65,.65),colorspace=fitz.csGRAY)
            preview(str(i+1),pix.tobytes("jpg",jpg_quality=84))
        return len(doc)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("title")
    parser.add_argument("artist")
    parser.add_argument("--binary",default="target/release/piano")
    args = parser.parse_args()
    root = Path("takes")
    report = read(root/"run.json")
    guide = root/"lead-guide.json"
    for name, expected in report["analysis"]["files"].items():
        if not name.endswith(".npy"):
            assert digest(root/name)==expected, name
    for style,info in report["takes"].items():
        assert digest(root/style/"source.mid")==info["sha256"]
    out = Path("comparison")
    out.mkdir()
    cfg = [("A","legacy",["--playable","--vocal-guide",guide]),
           ("B","legacy",["--raw"]),
           ("C","studio",["--vocal-guide",guide]),
           ("D","expressive",["--vocal-guide",guide])]
    credits = ["--title",args.title,"--artist",args.artist]
    files = {}
    summary = {}
    for name,style,flags in cfg:
        take = out/name
        source = root/style/"source.mid"
        run(args.binary,"convert",source,"-o",take,*flags,"--export","midi,wav")
        prior = Path("previous")/name
        if (prior/"piano.mp4").is_file() and (prior/"piano.wav").is_file() and digest(prior/"piano.wav")==digest(take/"piano.wav"):
            print("Reusing video with identical WAV", name)
            shutil.copyfile(prior/"piano.mp4",take/"piano.mp4")
        else:
            run(args.binary,"convert",take/"piano.json","-o",take/"video","--export","mp4",
                "--height","1080","--fps","60",*credits)
            shutil.move(take/"video/piano.mp4",take/"piano.mp4")
        files[name]=take/"piano.wav"
        if name in ("C","D"):
            original = out/(name+"-original")
            run(args.binary,"convert",source,"-o",original,"--raw","--export","midi,wav")
            files[original.name]=original/"piano.wav"
            before, after = (read(p/"piano.json") for p in (original,take))
            assert before["sustain"]==after["sustain"]
            for n,m in zip(before["notes"],after["notes"],strict=True):
                assert 0 <= m.pop("vel")-n.pop("vel") <= 8/127+1e-8 and n==m
        summary[name]=stats(take, read(guide)["notes"])
        print("RESULT",name,summary[name],report["takes"][style]["metrics"])
    # Continue through engraving if the optional listening package fails.
    blind_error = None
    try:
        blind(files)
    except (ValueError, AssertionError, subprocess.CalledProcessError) as exc:
        blind_error = exc
        print("Listening error:",repr(exc))
    for name,style,_ in cfg:
        take=out/name
        (take/"cover").mkdir()
        for rel in ["cover/input.sheetsage.json","multitrack.mid"]:
            shutil.copyfile(root/rel,take/rel)
        models.execute("perf2score",take.resolve(),"cpu")
        run(args.binary,"pdf",take/"piano.musicxml","--install",*credits)
        summary[name]["pages"]=inspect(take,args.title,args.artist)
        (out/"summary.json").write_text(json.dumps(summary,indent=2))
        print("VERIFIED",name,summary[name])
    if blind_error is not None:
        raise blind_error


if __name__=="__main__":
    main()
