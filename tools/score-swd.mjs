// node score-swd.mjs <repo> Schubert_D911-18_HU33.csv 42.90 direct.json instrument.json vocals.json
// SWD 2.1 ann_audio_note, semi-automatic score alignment, not human key lifts or acoustical F0.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const [repo,csv,stop,...runs] = process.argv.slice(2);
const {evaluateNotes,matchNotes}=await import(pathToFileURL(path.resolve(repo,'tools/score-transcription.mjs')).href);
const end=Number(stop);
const notes=fs.readFileSync(csv,'utf8').trim().split(/\r?\n/).slice(1).map(row=>{
 const [s,t,p,,i]=row.split(';');
 return {start:+s,dur:+t-s,end:+t,midi:+p,role:i.replaceAll('"','')};
});
const inWindow=n=>n.start>=0 && n.start<end;
const piano=notes.filter(n=>n.role==='piano'&&inWindow(n)),voice=notes.filter(n=>n.role==='voice'&&inWindow(n));
const doubled=v=>piano.some(p=>p.midi===v.midi&&Math.abs(p.start-v.start)<=.05+1e-9);
const dup=voice.filter(doubled).length;
if(!voice.length||!piano.length||!Number.isFinite(end)||voice.some(v=>!Number.isInteger(v.midi)||v.dur<=0))throw Error('bad reference');
for(const run of runs){
 const {meta,notes:raw}=JSON.parse(fs.readFileSync(run,'utf8'));
 if(meta.sourceAnalyzedSeconds<end)throw Error('invalid selection');
 const pred=raw.filter(inWindow);
 const stats=evaluateNotes(voice,pred), matches=matchNotes(voice,pred);
 let voiced=0,hit=0,rest=0,fired=0,overlap=0;
 // Latest onset resolves tiny overlaps in score-derived vocal lines. 10 ms frame midpoints.
 const active=(a,t)=>a.findLast(n=>n.start<=t&&n.start+n.dur>t);
 for(let k=0;k<Math.round(end*100);k++){
   const t=(k+.5)/100, v=active(voice,t), p=active(pred,t);
   if(v){voiced++;hit+=Number(p?.midi===v.midi);overlap+=Number(piano.some(n=>n.start<=t&&n.end>t&&n.midi===v.midi));}
   else {rest++;fired+=Number(!!p);}
 }
 console.log(JSON.stringify({run,stop:end,piano:piano.length,voice:voice.length,doubled:dup,nonDoubledHits:matches.filter(({i})=>!doubled(voice[i])).length,voiced,overlap,hit,rest,fired,voicedPitch:hit/voiced,restFalseAlarm:fired/rest,...stats}));
}
