// Exercise the real parser, Rust reducer, audio engine and MIDI writer.
const {execFileSync}=require('node:child_process');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const assert=require('node:assert/strict');
const Midi=require('../src/mini-midi.cjs');
const bin=path.resolve('target/release/piano'+(process.platform==='win32'?'.exe':''));
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'grand-'));
try {
  const midi=new Midi();
  const a=midi.addTrack(), b=midi.addTrack();
  a.name='Piano'; b.name='Bass';
  for (let i=0;i<16;i++) a.addNote({time:i*.25,duration:.125,midi:63,
    velocity:[25,30,36,40,46,50,55,60,70,79,85,93,99,110,118,127][i]/127,channel:3,releaseVelocity:20+i});
  b.addNote({time:.25,duration:.375,midi:39,velocity:95/127,channel:1,releaseVelocity:55});
  midi.controls=[ [64,127],[64,82],[66,127],[67,105],[11,70],[64,39],[66,0],[64,0],[67,0],[7,120],[10,85],[11,127],[121,0] ]
    .map(([controller,value],i)=>({time:i*.25,controller,value,channel:controller===67?1:3,track:0}));
  const input=path.join(tmp,'in.mid');
  fs.writeFileSync(input,midi.toArray());
  const first=path.join(tmp,'one'), last=path.join(tmp,'two');
  execFileSync(bin,['convert',input,'-o',first,'--playable','--export','midi,wav,mp4','--height','540','--sound','full']);
  const data=JSON.parse(fs.readFileSync(path.join(first,'piano.json')));
  assert.deepEqual(data.controls,midi.controls);
  assert.deepEqual(data.trackNames,['Piano','Bass']);
  assert.equal(data.notes.find(n=>n.channel===1).releaseVelocity,55);
  execFileSync(bin,['convert',path.join(first,'piano.json'),'-o',last,'--export','midi']);
  const round=new Midi(fs.readFileSync(path.join(last,'piano.mid')));
  assert.deepEqual(round.controls,midi.controls);
  for (const [i,t] of [a,b].entries()) {
    assert.equal(round.tracks[i].name,t.name);
    assert.deepEqual(round.tracks[i].notes,t.notes);
  }
  const src=path.join('tests/assets/MIDI','Senbonzakura-Hatsune-Miku-Full-Fidelity-source.mid');
  const raw=path.join(tmp,'raw');
  execFileSync(bin,['convert',src,'-o',raw,'--export','midi']);
  const original=new Midi(fs.readFileSync(src)), replay=new Midi(fs.readFileSync(path.join(raw,'piano.mid')));
  assert.deepEqual(replay.controls,original.controls);
  const events=m=>m.tracks.flatMap(t=>t.notes.map(n=>[n.midi,n.channel,n.velocity,n.releaseVelocity]));
  assert.equal(events(original).length,3327);
  assert.deepEqual(events(replay),events(original));
  console.log('3327 source note velocities, releases and all controllers preserved');
  execFileSync('ffmpeg',['-v','error','-xerror','-i',path.join(first,'piano.mp4'),'-f','null','-']);
} finally {fs.rmSync(tmp,{recursive:true,force:true});}
