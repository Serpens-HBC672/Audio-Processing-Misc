// node score-pianovam.mjs <repo> <one-PianoVAM-v1.2-Fingering_GT.tsv>
// Diagnostic only: provide true note onsets, durations, pitches and velocities.
// Keep hand and finger labels outside the reducer. Compare only after inference.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
const [repo,tsv] = process.argv.slice(2);
const html=fs.readFileSync(path.resolve(repo,'index_optimized_v6.html'),'utf8').replace(/\r\n/g,'\n');
const ctx=vm.createContext({postMessage(){},performance});
vm.runInContext(html.match(/const WORKER_SRC = `\n([\s\S]*?)\n`;/)[1],ctx);
const lines=fs.readFileSync(tsv,'utf8').trim().split(/\r?\n/);
if (lines.shift()!=='onset\tkey_offset\tframe_offset\tnote\tvelocity\thand\tfinger')throw Error('unexpected columns');
const truth=[], events=lines.map((row,id)=>{
  const [start,key,frame,p,v,h]=row.split('\t');
  if (!['L','R'].includes(h)||![start,key,frame,p,v].map(Number).every(Number.isFinite)||+start>=+key||+start>=+frame)throw Error('bad annotation');
  truth.push(h==='L'?'left':'right');
  return {start:+start,key:+key,frame:+frame,midi:+p,vel:+v/127,id};
});
const split=k=>events.filter((n,i)=>(n.midi<k?'left':'right')!==truth[i]).length;
const best=Math.min(...Array.from({length:89},(_,i)=>split(i+21)));
const diagnostics={n:truth.length,split60Errors:split(60),oracleSplitErrors:best,maxFrameMinusKey:Math.max(...events.map(n=>n.frame-n.key))};
for (const end of ['key','frame']){
  const input=events.map(({start,midi,vel,id,...times})=>({start,midi,vel,id,dur:times[end]-start}));
  const {seq,dropped}=ctx.reduceForPiano(input);
  const correct=seq.filter(n=>truth[n.id]===n.hand).length;
  diagnostics[end]={correct,wrong:seq.length-correct,dropped,retained:seq.length,correctOverAll:correct/events.length};
}
console.log(JSON.stringify(diagnostics,null,2));
