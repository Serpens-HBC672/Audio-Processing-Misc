const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync,spawnSync}=require('node:child_process');
const ffmpeg=spawnSync('ffmpeg',['-version']).status===0;
const run=(...args)=>execFileSync('ffmpeg',['-nostdin','-v','error',...args],{stdio:'pipe'});
const fixture=(fn)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'piano-media-test-'));
  return Promise.resolve().then(()=>fn(dir)).finally(()=>fs.rmSync(dir,{recursive:true,force:true}));
};
const tone=(f,d=2.4)=>'sine=frequency='+f+':sample_rate=44100:duration='+d;
test('local media decoder accepts audio-only containers and returns bounded float frames',{skip:!ffmpeg},()=>fixture(async dir=>{
  const {extractAudio}=await import('../tools/local-media.mjs');
  const formats={wav:'pcm_s16le',flac:'flac',m4a:'aac',aac:'aac',mp3:'libmp3lame',ogg:'libvorbis',opus:'libopus',webm:'libopus'};
  for(const [ext,codec] of Object.entries(formats)){
    const file=path.join(dir,'song.'+ext);
    run('-f','lavfi','-i',tone(440),'-c:a',codec,file);
    const buf=extractAudio(file,{offset:.25,seconds:.75,channels:1,sampleRate:16000});
    assert.equal(buf.length,12000*4,ext);
  }
}));
test('MP4 chooses only first audio track, rejects video-only and refuses playlist demuxer',{skip:!ffmpeg},()=>fixture(async dir=>{
  const {extractAudio}=await import('../tools/local-media.mjs');
  const song=path.join(dir,'two tracks.mp4'),silent=path.join(dir,'no audio.mp4');
  const movie='color=black:s=64x48:r=12:d=2.4';
  run('-f','lavfi','-i',movie,'-f','lavfi','-i',tone(440),'-f','lavfi','-i',tone(659.25),
    '-map','0:v','-map','1:a','-map','2:a','-c:v','mpeg4','-c:a','aac',song);
  run('-f','lavfi','-i',movie,'-c:v','mpeg4',silent);
  const buf=extractAudio(song,{offset:.25,seconds:1,channels:1,sampleRate:16000});
  let crossings=0;for(let i=4;i<buf.length;i+=4)if(buf.readFloatLE(i-4)<0&&buf.readFloatLE(i)>=0)crossings++;
  assert.ok(Math.abs(crossings-440)<5,crossings);
  assert.throws(()=>extractAudio(silent,{seconds:1}),/no audio track/);
  assert.throws(()=>extractAudio(song,{offset:50,seconds:1}),/No audio samples/);
  const fake=path.join(dir,'playlist.mp4');
  fs.writeFileSync(fake,"#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nfile:///does-not-exist.ts\n");
  assert.throws(()=>extractAudio(fake,{seconds:1}),/Could not decode/);
  const stem=path.join(dir,'decoded.wav');
  assert.equal(extractAudio(song,{seconds:1,output:stem}),stem);
  assert.equal(fs.readFileSync(stem).subarray(0,4).toString(),'RIFF');
  assert.throws(()=>extractAudio(song,{seconds:1,output:stem}),/new WAV/);
}));
test('MP4 runs through actual Basic Pitch CLI, and standalone harmony accepts same media',{skip:!ffmpeg},()=>fixture(dir=>{
  const song=path.join(dir,'music.mp4'),prefix=path.join(dir,'score'),chart=path.join(dir,'chords.json');
  run('-f','lavfi','-i','color=black:s=64x48:r=12:d=3','-f','lavfi','-i',tone(440,3),'-c:v','mpeg4','-c:a','aac',song);
  const cli=(name,...args)=>execFileSync(process.execPath,[path.resolve(__dirname,'../tools/'+name+'.mjs'),...args],{stdio:'pipe'});
  cli('transcribe',song,prefix,'--max-seconds','3');
  const {notes,meta}=JSON.parse(fs.readFileSync(prefix+'.json','utf8'));
  assert.ok(notes.some(n=>n.midi===69),JSON.stringify(notes));
  assert.equal(meta.route,'direct');
  assert.equal(fs.readFileSync(prefix+'.mid').subarray(0,4).toString(),'MThd');
  cli('draft-chords',song,chart,'--bpm','120','--bars','1');
  assert.equal(JSON.parse(fs.readFileSync(chart,'utf8')).reviewed,false);
}));
