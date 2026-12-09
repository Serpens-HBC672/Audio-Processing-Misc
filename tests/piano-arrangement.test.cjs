const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const vm=require('node:vm');
const {execFileSync}=require('node:child_process');
const {readMidiMeta}=require('../src/score-kernel.js');
const lib=import('../src/arrangement-kernel.mjs');
const n=(midi,start,dur,vel=.8)=>({midi,start,dur,vel});
const chart={bpm:120,beatsPerBar:4,bars:['C/E','Am7','N.C.','G7']};

test('preserves all melody events; adds only chord tones in a separate, playable register',async()=>{
 const {arrangePiano,readChord}=await lib;
 const melody=[n(72,0,.3),n(64,.5,.75),n(67,1.5,1),n(69,5,2.8)];
 const out=arrangePiano(melody,chart);
 assert.deepEqual(out.melody.map(({hand,...e})=>e),melody);
 assert.equal(out.melody.every(e=>e.hand==='right'),true);
 assert.ok(out.left.length>=10);
 assert.equal(out.left.find(e=>e.start===0).midi%12,4); // C/E bass
 assert.ok(!out.left.some(e=>e.start>=4&&e.start<6));
 for(const e of out.left){
   const chord=readChord(chart.bars[Math.floor(e.start/2)]);
   assert.ok(chord.priority.includes(e.midi%12));
   assert.ok(e.start+e.dur<=Math.ceil((e.start+.01)/2)*2);
   const simultaneous=out.left.filter(a=>a.start===e.start).map(a=>a.midi);
   assert.ok(simultaneous.length<=2);
   assert.ok(Math.max(...simultaneous)-Math.min(...simultaneous)<=12);
   for(const r of melody.filter(r=>r.start<e.start+e.dur&&r.start+r.dur>e.start))
     assert.ok(e.midi<=r.midi-5);
 }
});
test('low melody leaves the accompaniment silent rather than transposing the melody',async()=>{
 const {arrangePiano}=await lib;const note=n(36,0,2);
 const a=arrangePiano([note],{...chart,bars:['Cm']});
 assert.equal(a.left.length,0);assert.equal(a.skipped.length,4);
 assert.equal(a.melody[0].midi,36);
});
test('checks harmonic assumptions, non-overlap, and complete chart coverage',async()=>{
 const {arrangePiano}=await lib;
 assert.throws(()=>arrangePiano([n(61,0,1),n(63,.5,1)],chart),/monophonic/);
 assert.throws(()=>arrangePiano([n(61,7.9,.2)],chart),/out-of-chart/);
 assert.throws(()=>arrangePiano([n(61,0,.2)],{...chart,bars:['C/F#']}),/Slash bass/);
 assert.throws(()=>arrangePiano([n(61,0,.2)],{...chart,bars:['H7']}),/Unsupported chord/);
});
test('CLI writes two real MIDI tracks and a shared grand-staff MusicXML score',()=>{
 const root=path.join(__dirname,'..'), out=fs.mkdtempSync(path.join(os.tmpdir(),'piano-arr-test-')), prefix=path.join(out,'two hands');
 try{
   execFileSync(process.execPath,[path.join(root,'tools/arrange-piano.mjs'),path.join(root,'examples/arrangement/melody.json'),
     path.join(root,'examples/arrangement/chords.json'),prefix]);
   const xml=fs.readFileSync(prefix+'.musicxml','utf8'), raw=fs.readFileSync(prefix+'.mid');
   const expected=JSON.parse(fs.readFileSync(prefix+'.json','utf8'));
   assert.match(xml,/<staves>2<\/staves>/);assert.match(xml,/<staff>1<\/staff>/);assert.match(xml,/<staff>2<\/staff>/);
   assert.equal(raw.subarray(0,4).toString(),'MThd');assert.equal(raw.readUInt16BE(10),3); // meta + two named tracks
   const meta=readMidiMeta(raw);assert.ok(Math.abs(meta.tempos[0].bpm-96)<.001);assert.equal(meta.meters[0].beats,4);
   const html=fs.readFileSync(path.join(root,'index_optimized_v6.html'),'utf8').replace(/\r\n/g,'\n');
   const source=html.match(/(class MiniMidi \{[\s\S]*?)\n    const Midi = MiniMidi;/)[1];
   const Midi=vm.runInNewContext(source+'\nMiniMidi',{TextDecoder});
   const parsed=new Midi(Uint8Array.from(raw));
   assert.equal(parsed.tracks[0].name,'Right - Melody');assert.equal(parsed.tracks[1].name,'Left - Accompaniment');
   assert.equal(parsed.tracks[0].notes.length,expected.melody.length);assert.equal(parsed.tracks[1].notes.length,expected.left.length);
   for(let i=0;i<expected.melody.length;i++){
     const ref=expected.melody[i], actual=parsed.tracks[0].notes[i];
     assert.equal(actual.midi,ref.midi);
     assert.ok(Math.abs(actual.time-ref.start)<.001&&Math.abs(actual.duration-ref.dur)<.001);
   }
 }finally{fs.rmSync(out,{recursive:true,force:true});}
});
test('3/4 keeps a low downbeat and two later pulses',async()=>{
 const {arrangePiano}=await lib;
 const out=arrangePiano([n(72,0,1.49)],{bpm:120,beatsPerBar:3,bars:['F']});
 assert.deepEqual([...new Set(out.left.map(e=>e.start))],[0,.5,1]);
 assert.equal(out.left.filter(e=>e.start===0).length,1);
 assert.equal(out.left[0].midi%12,5);
});
test('CLI accepts a mono MIDI matching the chart and rejects meter or tempo conflicts',()=>{
 const root=path.join(__dirname,'..'), out=fs.mkdtempSync(path.join(os.tmpdir(),'piano-arr-midi-'));
 try{
   const mid=path.join(out,'melody.mid'), chart=path.join(out,'chart.json'), prefix=path.join(out,'piano');
   // Format-0, 96 PPQ, tempo defaults to 120, meter defaults to 4/4.
   fs.writeFileSync(mid,Buffer.from('4d546864000000060000000100604d54726b0000000c009048604880480000ff2f00','hex'));
   const cli=path.join(root,'tools/arrange-piano.mjs');
   fs.writeFileSync(chart,JSON.stringify({bpm:120,beatsPerBar:4,bars:['C']}));
   execFileSync(process.execPath,[cli,mid,chart,prefix],{stdio:'pipe'});
   assert.equal(JSON.parse(fs.readFileSync(prefix+'.json','utf8')).melody[0].midi,72);
   fs.writeFileSync(chart,JSON.stringify({bpm:100,beatsPerBar:4,bars:['C']}));
   assert.throws(()=>execFileSync(process.execPath,[cli,mid,chart,prefix+'2'],{stdio:'pipe'}),/tempo matching/);
 }finally{fs.rmSync(out,{recursive:true,force:true});}
});
