// Consumes the bundled CLI's unquantized candidates, prints a monophonic draft.
import fs from 'node:fs';
import {draftMelody} from '../src/melody-draft.mjs';
import {leadPath} from '../src/lead-path.mjs';
const {notes,meta}=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const method=process.argv[3];
if(!['path','strongest'].includes(method))throw Error('Unknown lead extraction method');
// Match the draft CLI's 25 ms decoder/frame tolerance. A fractional frame
// beyond ten minutes must not request a 201st three-second bar.
const seconds=meta?.sourceAnalyzedSeconds;
if(!Number.isFinite(seconds)||seconds<=0||seconds>600.025)throw Error('Invalid analyzed duration');
const bars=Math.max(1,Math.min(200,Math.ceil(seconds/3)));
const line=method==='path'?leadPath(notes):draftMelody(notes,{bpm:80,beatsPerBar:4,bars}).notes;
const bounded=line.filter(n=>n.start<600).map(n=>n.start+n.dur<=600?n:{...n,dur:600-n.start});
console.log(JSON.stringify({notes:bounded,meta:{...meta,sourceAnalyzedSeconds:Math.min(seconds,600),method,reviewed:false}}));
