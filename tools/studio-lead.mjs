// Consumes the bundled CLI's unquantized candidates, prints a monophonic draft.
import fs from 'node:fs';
import {draftMelody} from '../src/melody-draft.mjs';
import {leadPath} from '../src/lead-path.mjs';
const {notes,meta}=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const method=process.argv[3];
if(!['path','strongest'].includes(method))throw Error('Unknown lead extraction method');
const bars=Math.max(1,Math.ceil(meta.sourceAnalyzedSeconds/3));
const line=method==='path'?leadPath(notes):draftMelody(notes,{bpm:80,beatsPerBar:4,bars}).notes;
console.log(JSON.stringify({notes:line,meta:{...meta,method,reviewed:false}}));
