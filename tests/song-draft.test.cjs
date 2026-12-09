const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {spawnSync}=require('node:child_process');
const tool=(name,...args)=>spawnSync(process.execPath,[path.join(__dirname,'../tools',name+'.mjs'),...args],{encoding:'utf8'});
const grid={bpm:120,beatsPerBar:4,bars:1};
test('voice draft keeps repeated notes, silence and grid; reports dropped short fragment, register and overlap',async()=>{
 const {draftMelody}=await import('../src/melody-draft.mjs');
 const n=(midi,start,dur,vel=.8)=>({midi,start,dur,vel});
 const source=[n(50,.1,.9,.3),n(67,.1,.4),n(67,.5,.4),n(81,1.02,.04),n(120,1.4,.4),n(72,1.55,1)];
 const out=draftMelody(source,grid),r=out.review[0];
 assert.deepEqual(out.notes.map(n=>n.midi),[67,67,50,72]);
 assert.ok(out.notes[1].start===.5);assert.ok(out.notes.every((n,i,a)=>n.start+n.dur<=2&&(!i||n.start>=a[i-1].start+a[i-1].dur-1e-8)));
 assert.ok(r.flags.includes('competing-pitches'));assert.ok(r.flags.includes('brief-fragments-omitted'));
 assert.ok(r.flags.includes('clipped-to-grid'));assert.ok(r.flags.includes('outside-piano-range-omitted'));
 const limited=draftMelody(source,{...grid,low:60,high:75});assert.deepEqual(limited.notes.map(n=>n.midi),[67,67,72]);
 assert.ok(limited.review[0].flags.includes('outside-selected-range-omitted'));assert.equal(limited.review[0].excludedByUserRange,2);
 assert.throws(()=>draftMelody([],{...grid,low:75,high:60}),/bounds/);
 const silent=draftMelody([],grid);
 assert.equal(silent.notes.length,0);assert.deepEqual(silent.review[0].flags,['no-melody-evidence']);
 assert.throws(()=>draftMelody([n(60,-1,.2)],grid),/Invalid candidate/);
});
const haveFfmpeg=spawnSync('ffmpeg',['-version']).status===0;
test('actual WAV and audio-bearing MP4 -> two drafts; both reviews and matching grid required for score/MIDI',{skip:!haveFfmpeg},()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'song-pipeline-test-'));
 try{
   const wav=path.join(dir,'reference.wav'),mp4=path.join(dir,'reference.mp4');
   const make=(...args)=>{const r=spawnSync('ffmpeg',['-nostdin','-v','error',...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr)};
   make('-f','lavfi','-i','aevalsrc=(0.24*sin(2*PI*329.63*t)+0.15*sin(2*PI*196*t)+0.12*sin(2*PI*130.81*t))*exp(-2*mod(t\\,0.5)):s=44100:d=3',wav);
   make('-f','lavfi','-i','color=size=16x16:rate=2:duration=3','-i',wav,'-map','0:v','-map','1:a','-c:v','mpeg4','-c:a','aac','-shortest',mp4);
   for(const [index,media] of [wav,mp4].entries()){
     const dst=path.join(dir,'draft'+index), common=['--bpm','120','--meter','4','--bars','1','--audio-offset','0.5'];
     const r=tool('draft-piano-song',media,dst,...common);assert.equal(r.status,0,r.stderr);
     assert.notEqual(tool('draft-piano-song',media,dst,...common).status,0);assert.deepEqual(fs.readdirSync(dst).sort(),['chords.json','melody.json']);
     const m=path.join(dst,'melody.json'),c=path.join(dst,'chords.json'),out=path.join(dst,'final');
     const melody=JSON.parse(fs.readFileSync(m)),chart=JSON.parse(fs.readFileSync(c));
     assert.equal(chart.reviewed,false);assert.equal(melody.reviewed,false);assert.equal(melody.draftId,chart.draftId);
     assert.equal(melody.audioOffsetSeconds,.5);assert.ok(melody.notes.length);assert.ok(melody.notes.every(n=>n.start>=0&&n.start+n.dur<=2+1e-7));
     const run=()=>tool('arrange-piano',m,c,out),write=(p,data)=>fs.writeFileSync(p,JSON.stringify(data));
     assert.match(run().stderr,/Review the suggested bars/);
     chart.bars=['C'];chart.reviewed=true;write(c,chart);assert.match(run().stderr,/Review the suggested melody/);
     melody.reviewed='true';write(m,melody);assert.match(run().stderr,/Review the suggested melody/);
     delete melody.reviewed;write(m,melody);assert.match(run().stderr,/Review the suggested melody/);
     melody.reviewed=true;const original=melody.draftId;melody.draftId='different';write(m,melody);assert.match(run().stderr,/same recording/);
     melody.draftId=original;write(m,melody);const result=run();assert.equal(result.status,0,result.stderr);
     assert.equal(fs.readFileSync(out+'.mid').subarray(0,4).toString(),'MThd');assert.match(fs.readFileSync(out+'.musicxml','utf8'),/<score-partwise/);
   }
   const missing=path.join(dir,'too-long');
   assert.match(tool('draft-piano-song',wav,missing,'--bpm','120','--meter','4','--bars','3').stderr,/shorter than the requested/);
   assert.ok(!fs.existsSync(missing));
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
