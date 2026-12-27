// Cross-language regression test after cargo build --release.
const {execFileSync}=require('node:child_process');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const assert=require('node:assert/strict');
const bin=path.resolve('target/release/piano'+(process.platform==='win32'?'.exe':''));
const base=fs.mkdtempSync(path.join(os.tmpdir(),'piano-reduction-'));
try {
  let seed=42;
  const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  for (const count of [64,30000]) {
    const notes=[];
    for(let i=0;i<count;i++){
      const midi=21+Math.floor(rand()*88);
      notes.push({midi, start:Math.floor(i/12)*.21+[0,.01,.022,.023][i%4],
          dur:.01+rand()*.36,vel:.1+.9*rand(),id:i});
    }
    const src=path.join(base,count+'.json'), js=path.join(base,count+'-js'), rust=path.join(base,count+'-rs');
    fs.writeFileSync(src,JSON.stringify({notes:notes.reverse()}));
    fs.mkdirSync(js);
    execFileSync(process.execPath,['tools/prepare.mjs',src,js,'true','false','','']);
    execFileSync(bin,['convert',src,'-o',rust,'--playable','--export','midi'],{timeout:30000});
    for(const name of ['piano.mid','piano.json']){
      const a=fs.readFileSync(path.join(js,name)), b=fs.readFileSync(path.join(rust,name));
      assert(a.equals(b),'Output differs for '+count+' notes in '+name);
    }
    console.log(count,'notes: identical MIDI and note JSON');
  }
} finally {
  fs.rmSync(base,{recursive:true,force:true});
}
