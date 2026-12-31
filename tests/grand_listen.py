"""Same performance across engines. Match loudness by constant gain, without compression."""
import hashlib
import json
from pathlib import Path
import random
import subprocess

out=Path("listening")
out.mkdir()
piano=Path("target/release/piano")
source=next(Path("tests/assets/MIDI").glob("Senbonzakura-*-A.mid"))
takes={}
reference=None


def levels(path):
    proc=subprocess.run(["ffmpeg","-nostdin","-i",path,"-af","loudnorm=print_format=json",
                         "-f","null","-"],capture_output=True,text=True,check=True)
    report,_=json.JSONDecoder().raw_decode(proc.stderr[proc.stderr.rindex("{"):])
    return float(report["input_i"]),float(report["input_tp"])


for preset in ["lite","full","dynamic","clarity","master","concert"]:
    folder=Path(preset)
    subprocess.run([piano,"convert",source,"--sound",preset,"--export","midi,wav","-o",folder],check=True)
    data=json.loads((folder/"piano.json").read_text())
    assert len(data["notes"])==3305 and sum(c["controller"]==64 for c in data["controls"])==502
    midi=(folder/"piano.mid").read_bytes()
    reference=reference or midi
    assert midi==reference
    audio=folder/"piano.wav"
    lu,peak=levels(audio)
    print(preset,"input LUFS",lu,"dBTP",peak,flush=True)
    takes[preset]=(audio,lu,peak)

target=min(-18.,min(lu-peak-1.8 for _,lu,peak in takes.values()))
order=list(takes)
random.Random(73811).shuffle(order)
key={}
hashes=set()
for i,preset in enumerate(order,1):
    audio,lu,peak=takes[preset]
    dst=out/f"{i:02}.flac"
    subprocess.run(["ffmpeg","-v","error","-i",audio,"-af",f"volume={target-lu}dB",
        "-c:a","flac","-sample_fmt","s32","-metadata","artist=APM",
        "-metadata","comment=Salamander Grand Piano by Alexander Holm, SFZ remap kinwie, CC BY 3.0. Resampled and mixed. https://sfzinstruments.github.io/pianos/salamander/ https://creativecommons.org/licenses/by/3.0/",dst],check=True)
    actual,tp=levels(dst)
    print("Matched",dst,actual,tp,flush=True)
    assert abs(actual-target)<.5 and tp < -1.
    hashes.add(hashlib.sha256(dst.read_bytes()).digest())
    key[dst.name]=dict(sound=preset,lufs=actual,true_peak=tp)
assert len(hashes)==len(order)
Path("key.json").write_text(json.dumps(key,indent=2))
print(key)
