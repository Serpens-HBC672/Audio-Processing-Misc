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
  b.addNote({time:.25,duration:.375,midi:39,velocity:.75,channel:1,releaseVelocity:55});
  midi.controls=[ [64,127],[64,82],[66,127],[67,105],[11,70],[64,39],[66,0],[64,0],[67,0] ]
    .map(([controller,value],i)=>({time:i*.25,controller,value,channel:3,track:0}));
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
  execFileSync('ffmpeg',['-v','error','-xerror','-i',path.join(first,'piano.mp4'),'-f','null','-']);
} finally {fs.rmSync(tmp,{recursive:true,force:true});}
