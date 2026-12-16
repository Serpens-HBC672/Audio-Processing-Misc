const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync,execFileSync}=require('node:child_process');
const fixture=t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'piano-cli-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
};
const run=(name,args,env=process.env)=>spawnSync(process.execPath,
  [path.resolve(__dirname,'../tools/'+name+'.mjs'),...args],{encoding:'utf8',env,timeout:15000});
const note={start:.2,dur:.25,midi:69,vel:.8};
const ffmpeg=spawnSync('ffmpeg',['-version']).status===0;
const python=process.env.PYTHON||'python3';
function tone(dir) {
  const file=path.join(dir,'sample.wav');
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','sine=f=440:d=2',file],{timeout:5000});
  return file;
}

test('lead input rejects malformed and non-finite events but allows silent and out-of-keyboard MIDI',async()=>{
  const {leadPath}=await import('../src/lead-path.mjs');
  for(const bad of [null,{},Array(100001)])assert.throws(()=>leadPath(bad),/candidate set/);
  for(const bad of [null,{...note,midi:-1},{...note,midi:128},{...note,vel:NaN},
    {...note,start:Number.MAX_VALUE,dur:Number.MAX_VALUE},{...note,start:1,dur:Number.MIN_VALUE}]){
    assert.throws(()=>leadPath([bad]),/Invalid note/);
  }
  assert.deepEqual(leadPath([{...note,vel:0},{...note,midi:20},{...note,midi:109}]),[]);
});
test('both lead selectors handle a rounded ten-minute frame without opening the 201st bar',t=>{
  const file=path.join(fixture(t),'candidates.json');
  for(const seconds of [600,600+256/22050,601,null]){
    fs.writeFileSync(file,JSON.stringify({notes:[{...note,start:599.75,dur:.26}],
      meta:{sourceAnalyzedSeconds:seconds}}));
    for(const method of ['path','strongest']){
      const result=run('studio-lead',[file,method]);
      if(seconds===601||seconds===null){
        assert.notEqual(result.status,0);
        assert.match(result.stderr,/Invalid analyzed duration/);
        continue;
      }
      assert.equal(result.status,0,result.stderr);
      const {notes,meta}=JSON.parse(result.stdout);
      assert.equal(meta.sourceAnalyzedSeconds,600);
      assert.equal(meta.reviewed,false);
      assert.equal(notes.length,1);
      assert.equal(notes[0].start+notes[0].dur,600);
    }
  }
});
test('duration CLI uses the shared local decoder, rejects disguised playlists and never overwrites',{skip:!ffmpeg},t=>{
  const dir=fixture(t),input=path.join(dir,'notes.json'),out=path.join(dir,'result.json');
  fs.writeFileSync(input,JSON.stringify({meta:{sourceAnalyzedSeconds:2},notes:[note]}));
  const fake=path.join(dir,'playlist.wav');
  fs.writeFileSync(fake,"#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nmissing.ts\n");
  const refine=audio=>run('refine-piano-duration',[audio,input,out]);
  assert.match(refine(fake).stderr,/Could not decode/);
  assert.equal(fs.existsSync(out),false);
  const wav=tone(dir),good=refine(wav);
  assert.equal(good.status,0,good.stderr);
  assert.equal(JSON.parse(good.stdout).analyzed,1);
  assert.match(refine(wav).stderr,/EEXIST/);
});
test('song draft rejects a corrupt research cache before separation; no weights or drafts created',
  {skip:!ffmpeg||spawnSync(python,['--version']).status!==0},t=>{
    const dir=fixture(t),dest=path.join(dir,'draft'),model='5c90dfd2-34c22ccb.th';
    // Isolate all optional imports; even a regression cannot run real Demucs.
    fs.writeFileSync(path.join(dir,'demucs.py'),
      'from pathlib import Path\nif __name__ == "__main__": Path(__file__).with_name("ran").touch()\n');
    fs.writeFileSync(path.join(dir,'torch.py'),'from pathlib import Path\nclass hub:\n    def get_dir():\n        Path(__file__).with_name("cache_read").touch()\n        return Path(__file__).parent\n');
    fs.writeFileSync(path.join(dir,'yaml.py'),'def safe_load(text): return {"models":["5c90dfd2"]}\n');
    fs.mkdirSync(path.join(dir,'remote'));
    fs.writeFileSync(path.join(dir,'remote','htdemucs_6s.yaml'),'models: ["5c90dfd2"]');
    const manifest=path.join(dir,'remote','files.txt');
    fs.mkdirSync(path.join(dir,'checkpoints'));
    const weight=path.join(dir,'checkpoints',model);
    fs.writeFileSync(weight,'corrupt');
    const wav=tone(dir);
    for(const name of ['5c90dfd2-stale.th',model]){
      fs.writeFileSync(manifest,name+'\n');
      const r=run('draft-piano-song',[wav,dest,'--bpm','120','--meter','4','--bars','1',
        '--melody-source','demucs-vocals','--python',python],{...process.env,PYTHONPATH:dir});
      assert.notEqual(r.status,0);
      assert.match(r.stderr,/Missing or unverified htdemucs_6s/);
      assert.equal(fs.existsSync(path.join(dir,'cache_read')),name===model);
    }
    assert.equal(fs.existsSync(dest),false);
    assert.equal(fs.existsSync(path.join(dir,'ran')),false);
    assert.equal(fs.readFileSync(weight,'utf8'),'corrupt');
  });
