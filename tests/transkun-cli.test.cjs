const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const python = process.env.TRANSKUN_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transkun-test-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  return dir;
}
function cli(input, prefix, ...args) {
  return spawnSync(process.execPath, [path.join(root,'tools/transcribe.mjs'),
    input, prefix, '--mode','transkun-piano', ...args], { encoding:'utf8', timeout:180000 });
}

test('transkun-piano rejects silent configuration conflicts and invalid limits', () => {
  for (const args of [['--device','cuda'],['--compare'],['--playable'],
                      ['--min-ms=128'],['--frame','0.30'],['--onset','0.50']]) {
    assert.match(cli('no.wav','unused',...args).stderr,/CPU only/);
  }
  assert.match(cli('no.wav','unused','--max-seconds=601').stderr,/Invalid duration/);
  assert.match(cli('no.wav','unused','--max-seconds=600').stderr,/Media file not found/);
});

test('missing package or altered model config fails before importing a model', t => {
  const dir=sandbox(t);
  const script=path.join(root,'tools/transkun_piano.py');
  const run=()=>spawnSync(python,['-S',script,'no.wav','unused'],{
    env:{...process.env,PYTHONPATH:dir},encoding:'utf8'
  });
  const missing=run();
  if (missing.error?.code==='ENOENT') return t.skip('Python not installed');
  assert.match(missing.stderr,/Requires local transkun==2\.0\.1/);
  const dist=path.join(dir,'transkun-2.0.1.dist-info');
  fs.mkdirSync(dist);
  fs.writeFileSync(path.join(dist,'METADATA'),'Name: transkun\nVersion: 2.0.1\n');
  const models=path.join(dir,'transkun','pretrained');
  fs.mkdirSync(models,{recursive:true});
  fs.writeFileSync(path.join(models,'2.0.conf'),'{}');
  assert.match(run().stderr,/Unexpected SHA-256 for 2\.0\.conf/);
});

test('missing interpreter never falls back to Basic Pitch or writes partial results', t => {
  if (spawnSync('ffmpeg',['-version']).status!==0) return t.skip('FFmpeg not installed');
  const dir=sandbox(t), wav=path.join(dir,'silence.wav'), prefix=path.join(dir,'result');
  assert.equal(spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','anullsrc','-t','0.1',wav]).status,0);
  const result=cli(wav,prefix,'--python',path.join(dir,'not-installed'));
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/ENOENT/);
  assert.deepEqual(fs.readdirSync(dir),['silence.wav']);
});

test('CC64 is separate: lift, re-pedal, key-up and same-key reattack share a tick', () => {
  const html=fs.readFileSync(path.join(root,'index_optimized_v6.html'),'utf8').replace(/\r\n/g,'\n');
  const Midi=vm.runInNewContext(html.match(/(class MiniMidi \{[\s\S]*?)\n    const Midi = MiniMidi;/)[1]+'\nMiniMidi');
  const midi=new Midi(), track=midi.addTrack();
  midi.header.setTempo(120);
  track.channel=2;
  for (const time of [0,0.5]) track.addNote({midi:60,time,duration:0.5,velocity:1});
  track.sustain=[{start:0,end:0.5},{start:0.5,end:1.25},{start:2,end:2.00001}];
  const bytes=Buffer.from(midi.toArray());
  const offset=22+bytes.readUInt32BE(18);
  assert.equal(bytes.toString('ascii',offset,offset+4),'MTrk');
  assert.deepEqual([...bytes.subarray(offset+8)],[
    0,0xb2,64,127, 0,0x92,60,127,
    0x83,0x60,0xb2,64,0, 0,0xb2,64,127, 0,0x82,60,0, 0,0x92,60,127,
    0x83,0x60,0x82,60,0, 0x81,0x70,0xb2,64,0, 0,0xff,0x2f,0
  ]);
});

if (process.env.TRANSKUN_TEST_WAV && process.env.TRANSKUN_PYTHON) {
  test('offline model produces bounded key events and sustain intervals', t => {
    const prefix=path.join(sandbox(t),'song');
    const proc=cli(process.env.TRANSKUN_TEST_WAV,prefix,'--python',python,'--max-seconds','16');
    assert.equal(proc.status,0,proc.stderr);
    const {meta,notes,sustain}=JSON.parse(fs.readFileSync(prefix+'.json'));
    assert.equal(meta.release,'physical-key');
    assert.ok(notes.length>0);
    assert.ok(notes.every(n=>n.midi>=21 && n.midi<=108 && n.dur>0 && n.start>=0 && n.start+n.dur<=16.000001));
    assert.ok(sustain.every((s,i)=>s.start >= (sustain[i-1]?.end || 0) && s.start<s.end && s.end<=16));
    assert.equal(fs.readFileSync(prefix+'.mid').toString('ascii',0,4),'MThd');
  });
}
