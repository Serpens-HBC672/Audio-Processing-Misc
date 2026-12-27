"""Run after cargo build --release and npm ci for the frame writer."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import wave
import xml.etree.ElementTree as ET

binpath = Path("target/release/piano.exe" if sys.platform == 'win32' else "target/release/piano")
with tempfile.TemporaryDirectory() as tmp:
    out = Path(tmp) / "one"
    inp = Path(tmp) / "notes.json"
    # Isolated key with a pedal lift, no external recordings.
    inp.write_text(json.dumps({"notes": [{"midi": 69, "start": 0.1, "dur": 0.55, "vel": 0.8}],
                               "sustain": [{"start": 0.2, "end": 1.1}]}))
    cmd = [binpath, 'convert', inp, '-o', out, '--height', '540', '--fps', '24',
           '--title', 'A & B', '--export', 'wav,mp4,xml']
    if '--pdf' in sys.argv:
        cmd[-1] += ',pdf'
        cmd += ['--python', sys.executable]
    subprocess.run(cmd, check=True)
    assert (out / 'piano.mid').read_bytes()[:4] == b'MThd'
    root = ET.parse(out / 'piano.musicxml')
    assert root.findtext('.//work-title') == 'A & B'
    assert root.findtext('.//staves') == '2'
    if '--pdf' in sys.argv:
        assert (out / 'piano.pdf').read_bytes().startswith(b'%PDF')
    with wave.open(str(out / 'piano.wav')) as wav:
        assert wav.getparams()[:3] == (2, 2, 44100)
        assert any(wav.readframes(wav.getnframes()))
    video = out / 'piano.mp4'
    probe = subprocess.check_output(['ffprobe', '-v', 'error', '-show_streams', '-of', 'json', video])
    streams = {s['codec_type']: s for s in json.loads(probe)['streams']}
    assert streams['video']['height'] == 540
    assert streams['audio']['codec_name'] == 'aac'
    assert abs(float(streams['video']['duration']) - float(streams['audio']['duration'])) < 0.05
    assert subprocess.run(cmd, capture_output=True).returncode != 0
    for name in ('piano.mid', 'piano.mp4'):
        dest = out / Path(name).suffix[1:]
        subprocess.run([binpath, 'convert', out / name, '-o', dest, '--export', 'midi'], check=True)
        data = json.loads((dest / 'piano.json').read_text())
        assert any(n['midi'] == 69 for n in data['notes'])
        if name.endswith('.mid'):
            assert abs(data['sustain'][0]['end'] - 1.1) < .002
