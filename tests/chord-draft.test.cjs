const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),sr=11025,bpm=120,beatsPerBar=4;
const exec=(tool,...args)=>spawnSync(process.execPath,[path.join(root,'tools',tool),...args],{encoding:'utf8'});
function audio(bars){
 const count=2*sr*bars.length,raw=Buffer.alloc(44+count*2);
 raw.write('RIFF');raw.writeUInt32LE(raw.length-8,4);raw.write('WAVEfmt ',8);
 raw.writeUInt32LE(16,16);raw.writeUInt16LE(1,20);raw.writeUInt16LE(1,22);
 raw.writeUInt32LE(sr,24);raw.writeUInt32LE(sr*2,28);raw.writeUInt16LE(2,32);raw.writeUInt16LE(16,34);
 raw.write('data',36);raw.writeUInt32LE(count*2,40);
 for(let i=0;i<count;i++){
   const t=i/sr,frame=bars[Math.floor(t/2)],within=t%2;
   const notes=Array.isArray(frame[0])?frame[+(within>=1)]:frame;
   const onset=within%1;
   const value=notes.reduce((s,n,idx)=>{
     const phi=2*Math.PI*440*2**((n-69)/12)*onset;
     return s+(Math.sin(phi)+.15*Math.sin(phi*2)+.08*Math.sin(phi*3))*(idx===0?.14:.11);
   },0)*Math.min(1,onset/.04)*Math.exp(-1.4*onset);
   raw.writeInt16LE(Math.round(value*32767),44+i*2);
 }
 return raw;
}
const testWithFfmpeg=(name,fn)=>test(name,{skip:spawnSync('ffmpeg',['-version']).status!==0},fn);
testWithFfmpeg('WAV and MP3 -> editable chart -> reviewed MIDI and MusicXML',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chord-draft-'));
 try{
   const input=path.join(dir,'sketch.wav'),mp3=path.join(dir,'sketch.mp3');
   const chord0=[48,55,60,64],chord1=[45,57,60,64],chord2=[43,50,59,65,67];
   fs.writeFileSync(input,audio([[],chord0,chord1,chord2,[]]));
   const codec=spawnSync('ffmpeg',['-v','error','-i',input,mp3],{encoding:'utf8'});
   assert.equal(codec.status,0,codec.stderr);
   for(const [i,from] of [input,mp3].entries()){
     const chartPath=path.join(dir,'chart'+i+'.json');
     const args=[from,chartPath,'--bpm','120','--bars','4','--audio-offset','2'];
     const draft=exec('draft-chords.mjs',...args);
     assert.equal(draft.status,0,draft.stderr);
     const chart=JSON.parse(fs.readFileSync(chartPath));
     assert.equal(chart.reviewed,false);
     assert.deepEqual(chart.bars,['C','Am','G7','N.C.']);
     assert.equal(chart.review[3].suggested,null);
     assert.deepEqual(chart.review.map(x=>x.start),[0,2,4,6]);
     assert.notEqual(exec('draft-chords.mjs',...args).status,0);
     const mel=path.join(dir,'mel.json'),out=path.join(dir,'arrangement'+i);
     fs.writeFileSync(mel,JSON.stringify([{midi:76,start:.1,dur:.2}]));
     assert.match(exec('arrange-piano.mjs',mel,chartPath,out).stderr,/Review the suggested bars/);
     chart.bars[1]='F';chart.reviewed=true;
     fs.writeFileSync(chartPath,JSON.stringify(chart));
     const arr=exec('arrange-piano.mjs',mel,chartPath,out);
     assert.equal(arr.status,0,arr.stderr);
     assert.equal(fs.readFileSync(out+'.mid').subarray(0,4).toString(),'MThd');
     assert.match(fs.readFileSync(out+'.musicxml','utf8'),/<score-partwise/);
     const result=JSON.parse(fs.readFileSync(out+'.json'));
     assert.equal(result.chords[1],'F');
     assert.equal(result.bassByBar[1]%12,5);
     assert.equal(result.melody[0].start,.1);
     assert.equal(result.left.some(n=>n.start>=6),false);
   }
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
testWithFfmpeg('3/4 chord draft flags multiple harmonies and rejects a grid longer than the file',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'chord-draft-'));
 try{
   const input=path.join(dir,'sketch.wav'),out=path.join(dir,'draft.json');
   fs.writeFileSync(input,audio([[[48,55,60,64],[42,49,58,64]]]));
   const run=exec('draft-chords.mjs',input,out,'--bpm','90','--meter','3','--bars','1');
   assert.equal(run.status,0,run.stderr);
   const draft=JSON.parse(fs.readFileSync(out));
   assert.equal(draft.beatsPerBar,3);
   assert.ok(draft.review[0].flags.includes('possible-change-within-bar'));
   const invalid=exec('draft-chords.mjs',input,out+'2','--bpm','90','--meter','3','--bars','3');
   assert.notEqual(invalid.status,0);
   assert.match(invalid.stderr,/does not cover/);
   assert.equal(fs.existsSync(out+'2'),false);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('silence has insufficient evidence and no competing chords',async()=>{
 const {draftChords}=await import('../src/chord-draft.mjs');
 const [bar]=draftChords(new Float32Array(sr*2),{bpm,beatsPerBar,bars:1},()=>assert.fail('FFT on silence'));
 assert.deepEqual(bar.flags,['insufficient-evidence']);
 assert.equal(bar.suggested,null);
 assert.deepEqual(bar.alternatives,[]);
});
