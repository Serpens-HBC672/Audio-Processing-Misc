"""End-to-end checks with constructed isolated events, no inference downloads."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory


def test(binary):
    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        source = root/"input.json"
        guide = root/"guide.json"
        vocal = [[64,0,.25],[66,.4,.25],[67,.8,.25]]
        instrument = [[72,0,.25],[74,.4,.25],[76,.8,.25]]
        evidence = dict(schema=3, game=vocal, rosvot=vocal, voice=[], sung=vocal,
                        played=instrument, band=instrument, bass=[])
        def note(p,t,d):
            return dict(midi=p,start=t,dur=d,vel=.55 if p!=58 else .85)
        original = dict(notes=sorted([note(*v) for v in [vocal[0],vocal[2],*instrument,[58,0,.25]]],
                                    key=lambda n:(n["start"],n["midi"])), sustain=[dict(start=.82,end=.94)])
        def run(name,*args):
            source.write_text(json.dumps(original))
            guide.write_text(json.dumps(evidence))
            out = root/name
            subprocess.run([binary,"convert",source,"--fidelity-guide",guide,"--export","midi,xml","-o",out,*args],check=True)
            return [json.loads((out/f).read_text()) for f in ("piano.json","fidelity-report.json")]
        for option in ("--raw","--melody-mode"):
            a,r=run(option,option,*(["report"] if option=="--melody-mode" else []))
            assert a["notes"]==original["notes"] and r["report_only"]
        a,r=run("both")
        assert r["before"]["vocal"]["missing"]==1 and r["after"]["vocal"]["unique"]==3
        assert r["after"]["instrument"]["unique"]==3 and r["restored_before_reduction"]==1
        assert a["sustain"]==original["sustain"]
        assert [n["midi"] for n in a["notes"]]==[58,64,72,66,74,67,76]
        assert a["notes"][1]["vel"]>.55 and a["notes"][2]["vel"]>.55
        b,s=run("hands","--playable")
        assert all(n["hand"] in ("left","right") for n in b["notes"])
        assert s["after"]["vocal"]["unique"]==3
        # No backing notes: a loud instrumental response must not bury the singer.
        original["notes"][0]["vel"]=.20
        original["notes"][2]["vel"]=.90
        duet,r=run("duet")
        assert duet["notes"][1]["vel"]>.55 and duet["notes"][2]["vel"]==.90
        original["notes"][0]["vel"]=.85
        original["notes"][2]["vel"]=.55
        evidence["sung"]=[]
        assert run("weak")[1]["restored_before_reduction"]==0
        evidence.update(played=vocal,band=vocal,sung=vocal)
        a,r=run("unison")
        assert len(a["notes"])==7 and a["notes"][1]["vel"]<=.55+6/127+1e-8
        original["notes"].insert(3,note(78,.4,.25))
        assert run("octave")[1]["restored_before_reduction"]==0
        original["notes"].insert(3,note(66,.4,.25))
        assert run("ambiguous")[1]["before"]["vocal"]["ambiguous"]==1
        evidence.update(game=[],rosvot=[],voice=[],sung=[])
        a,r=run("instrumental")
        assert r["after"]["instrument"]["anchors"]==3 and not r["after"]["vocal"]["anchors"]
        evidence.update(played=[[72,.03,.20],[74,.4,.25],[64,.8,.25]],
                        band=[[72,0,.04],[74,.4,.045],[76,.8,.04]])
        a,r=run("short")
        assert r["before"]["instrument"]["anchors"]==3
        assert r["after"]["instrument"]["unique"]==3
        assert r["restored_before_reduction"]==0
        assert any("played_octave" in row["support"] for row in r["decisions"])
        evidence["band"]=[[72,.12,.04]]
        assert run("late")[1]["before"]["instrument"]["anchors"]==0
        # A repeated key across two registers is only resolved when strict
        # matches on both sides agree; no cascading from inferred matches.
        repeated=[[60,i*.25,.19] for i in range(5)]
        evidence.update(game=repeated,rosvot=repeated,played=[],band=[])
        original["notes"]=[note(72,t,d) for _,t,d in repeated]
        original["notes"].insert(2,note(60,.5,.19))
        original["notes"][2]["vel"]=.85
        a,r=run("register")
        assert r["before"]["vocal"]["contextual"]==1
        assert r["before"]["vocal"]["unique"]==4
        assert a["notes"][2]["vel"]==.85 and .55<a["notes"][3]["vel"]<=.55+3/127+1e-8
        original["notes"][-1]["midi"]=60
        a,r=run("register-conflict")
        assert r["before"]["vocal"]["contextual"]==0 and a["notes"]==original["notes"]
        print("Dual lead replay passed")


if __name__ == "__main__":
    test(sys.argv[1])
