const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const grid={bpm:120,beatsPerBar:4,bars:1,offset:0,analyzedSeconds:2};
const notes=(midis,start=0,dur=2)=>midis.map(midi=>({midi,start,dur,vel:.8}));
test('independent note evidence, no false rest or dyad triad, no duplicated octave vote',async()=>{
 const {draftFromNotes}=await import('../src/chord-draft.mjs');
 const label=a=>draftFromNotes(a,grid)[0];
 assert.equal(label(notes([48,52,55])).suggested,'C');
 assert.deepEqual(label(notes([48,52,55,72])),label(notes([48,52,55])));
 for(const seq of [[],notes([48]),notes([48,55]),notes([48,60,72])]){
   assert.equal(label(seq).suggested,null);assert.ok(label(seq).flags.includes('insufficient-evidence'));
 }
});
test('absolute time trims evidence at offset; a held chord survives the barline in 3/4',async()=>{
 const {draftFromNotes}=await import('../src/chord-draft.mjs');
 const seq=[...notes([50,54,57],0,1),...notes([48,52,55],1,3)];
 const out=draftFromNotes(seq,{...grid,bars:2,beatsPerBar:3,offset:1,analyzedSeconds:4});
 assert.deepEqual(out.map(x=>[x.start,x.end,x.suggested]),[[0,1.5,'C'],[1.5,3,'C']]);
 assert.throws(()=>draftFromNotes(seq,{...grid,offset:2}),/cover/);
 assert.throws(()=>draftFromNotes([{midi:200,start:0,dur:0,vel:1}],grid),/notes/);
});
test('original Basic Pitch JSON makes review-gated draft; reject separated/thinned notes, existing destination',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chord-notes-'));try{
   const src=path.join(dir,'n.json'),out=path.join(dir,'draft.json');
   const write=(extra={})=>fs.writeFileSync(src,JSON.stringify({meta:{route:'direct',droppedForPiano:0,sourceAnalyzedSeconds:2,...extra},notes:notes([45,48,52])}));
   const run=()=>execFileSync(process.execPath,[path.join(__dirname,'../tools/draft-chords-from-notes.mjs'),src,out,'--bpm','120','--bars','1'],{stdio:'pipe'});
   write();run();const data=JSON.parse(fs.readFileSync(out,'utf8'));
   assert.equal(data.reviewed,false);assert.deepEqual(data.bars,['Am']);assert.equal(data.source,'basic-pitch-notes');
   assert.throws(run,/EEXIST/);
   fs.unlinkSync(out);write({route:'demucs-piano'});assert.throws(run,/unthinned/);
   write({droppedForPiano:2});assert.throws(run,/unthinned/);
   write({playable:true});assert.throws(run,/unthinned/);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('WAV through actual Basic Pitch WASM -> candidate JSON -> review gate -> two-hand MIDI/MusicXML',
 {skip:require('node:child_process').spawnSync('ffmpeg',['-version']).status!==0},()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bp-chord-wav-'));
 try{
   const tool=(name,...args)=>execFileSync(process.execPath,[path.join(__dirname,'../tools/'+name+'.mjs'),...args],{stdio:'pipe'});
   const wav=path.join(dir,'chord.wav'), bp=path.join(dir,'bp'), chart=path.join(dir,'chart.json');
   execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i',
    'aevalsrc=(0.21*sin(2*PI*130.81*t)+0.18*sin(2*PI*164.81*t)+0.17*sin(2*PI*196*t))*exp(-2*mod(t\\,0.5)):s=22050:d=2.1',
    wav],{stdio:'pipe'});
   tool('transcribe',wav,bp);tool('draft-chords-from-notes',bp+'.json',chart,'--bpm','120','--bars','1');
   const parsed=JSON.parse(fs.readFileSync(chart));assert.equal(parsed.reviewed,false);assert.equal(parsed.review.length,1);
   const right=path.join(dir,'right.json');fs.writeFileSync(right,JSON.stringify([{midi:72,start:.1,dur:.2}]));
   const out=path.join(dir,'piano');
   assert.throws(()=>tool('arrange-piano',right,chart,out),/Review the suggested bars/);
   parsed.bars=['C'];parsed.reviewed=true;fs.writeFileSync(chart,JSON.stringify(parsed));tool('arrange-piano',right,chart,out);
   assert.equal(fs.readFileSync(out+'.mid').subarray(0,4).toString(),'MThd');
   assert.match(fs.readFileSync(out+'.musicxml','utf8'),/<score-partwise/);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
