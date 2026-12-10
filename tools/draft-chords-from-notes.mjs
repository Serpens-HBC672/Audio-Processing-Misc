// Experimental: reuse the existing Basic Pitch transcribe.mjs JSON (no model load a second time).
import fs from 'node:fs';
import {parseArgs} from 'node:util';
import {draftFromNotes} from '../src/chord-draft.mjs';
const {positionals:[file,out,...extra],values:v}=parseArgs({allowPositionals:true,options:{
  bpm:{type:'string'},meter:{type:'string',default:'4'},bars:{type:'string'},'audio-offset':{type:'string',default:'0'}
}});
if(!file||!out||extra.length||!v.bpm?.trim()||!v.bars?.trim()||!v['audio-offset'].trim())throw Error(
  'Usage: node tools/draft-chords-from-notes.mjs transcription.json draft.json --bpm 96 --bars 8 [--meter 4 --audio-offset 0]');
const {meta,notes}=JSON.parse(fs.readFileSync(file,'utf8'));
if(meta?.route!=='direct'||meta?.droppedForPiano!==0||meta?.playable===true||(Array.isArray(notes)&&notes.some(n=>n?.hand!=null)))throw Error('Expected original unthinned direct transcription JSON (do not use --playable).');
const bpm=Number(v.bpm),beatsPerBar=Number(v.meter),bars=Number(v.bars),offset=Number(v['audio-offset']);
const review=draftFromNotes(notes,{bpm,beatsPerBar,bars,offset,analyzedSeconds:meta.sourceAnalyzedSeconds});
fs.writeFileSync(out,JSON.stringify({bpm,beatsPerBar,reviewed:false,bars:review.map(x=>x.suggested??'N.C.'),
   audioOffsetSeconds:offset,source:'basic-pitch-notes',review},null,2)+'\n',{flag:'wx'});
