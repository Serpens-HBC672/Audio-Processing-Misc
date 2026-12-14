#!/usr/bin/env node
// Prepare two auditable JSON drafts from one local recording. Do not export
// unreviewed scores/MIDI. Raw transcription files exist only in temp storage.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import {checkMediaPath,extractAudio} from './local-media.mjs';
import {draftFromNotes} from '../src/chord-draft.mjs';
import {draftMelody} from '../src/melody-draft.mjs';
const {positionals,values:v}=parseArgs({allowPositionals:true,options:{bpm:{type:'string'},meter:{type:'string'},
  bars:{type:'string'},'audio-offset':{type:'string',default:'0'},'melody-source':{type:'string',default:'direct'},
  'melody-low':{type:'string',default:'21'},'melody-high':{type:'string',default:'108'},
  python:{type:'string',default:'python3'},device:{type:'string',default:'cpu'}}});
const bpm=Number(v.bpm),beatsPerBar=Number(v.meter),bars=Number(v.bars),offset=Number(v['audio-offset']),mode=v['melody-source'];
const low=Number(v['melody-low']),high=Number(v['melody-high']);
if(!Number.isInteger(low)||!Number.isInteger(high)||low<21||high>108||low>high)throw Error('Expected MIDI melody bounds 21 <= low <= high <= 108');
if(positionals.length!==2||!Number.isFinite(bpm)||bpm<45||bpm>160||![3,4].includes(beatsPerBar)
   ||!Number.isInteger(bars)||bars<1||bars>256||!Number.isFinite(offset)||offset<0||!v['audio-offset'].trim()
   ||!['direct','demucs-vocals'].includes(mode)||!['cpu','cuda'].includes(v.device))throw Error(
   'Usage: node tools/draft-piano-song.mjs input.mp4|song.mp3|song.wav new-output-directory --bpm 96 --meter 4 --bars 8 [--audio-offset 1.5] [--melody-low 60 --melody-high 90] [--melody-source direct|demucs-vocals --python PATH --device cpu|cuda]');
const span=bars*beatsPerBar*60/bpm;
if(span>600)throw Error('Grid exceeds 600 seconds; use a shorter excerpt');
const input=checkMediaPath(positionals[0]),dir=path.resolve(positionals[1]);
if(fs.existsSync(dir))throw Error('Output directory already exists: '+dir);
if(!fs.statSync(path.dirname(dir)).isDirectory())throw Error('Missing output parent directory');
// The optional helper normally downloads model weights on first use. Require
// the locally installed model manifest and its already-cached weight files.
if(mode==='demucs-vocals'){
  const check = [
    'from pathlib import Path', 'import torch, yaml, demucs',
    'root=Path(demucs.__file__).parent / "remote"',
    'sigs=yaml.safe_load((root / "htdemucs_6s.yaml").read_text())["models"]',
    'names={s.split("-",1)[0]:s for v in (root / "files.txt").read_text().splitlines() if (s:=v.strip()).endswith(".th")}',
    'cache=Path(torch.hub.get_dir()) / "checkpoints"',
    'if not sigs or not all((cache / names[s]).is_file() for s in sigs): raise SystemExit(1)'
  ].join('\n');
  try{execFileSync(v.python,['-c',check],{timeout:45000,stdio:'pipe'})}
  catch{throw Error('Vocal separation requires locally installed Demucs and cached htdemucs_6s weights; use --melody-source direct for the built-in offline route.')}
}
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'piano-song-'));
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
try{
  // Use the common local-media boundary; seek before inference so a late
  // excerpt does not require transcribing the whole preceding recording.
  const clip=extractAudio(input,{offset,seconds:span,sampleRate:44100,output:path.join(tmp,'excerpt.wav')});
  const prefix=path.join(tmp,'source'), transcriber=fileURLToPath(new URL('./transcribe.mjs',import.meta.url));
  execFileSync(process.execPath,[transcriber,clip,prefix,'--max-seconds',String(span),'--mode',mode,
    ...(mode==='direct'?[]:['--compare','--python',v.python,'--device',v.device])],{stdio:'inherit'});
  const complete=read(prefix+(mode==='direct'?'':'.direct')+'.json');
  const vocal=mode==='direct'?complete:read(prefix+'.demucs-vocals.json');
  // Enforce coverage for *all* supplied bars, not the FFT experiment's
  // quarter-bar grace interval; allow only decoder/sample-grid rounding.
  for(const data of [complete,vocal]){
    if(!Number.isFinite(data.meta?.sourceAnalyzedSeconds)||data.meta.sourceAnalyzedSeconds+.025<span)
      throw Error('Audio is shorter than the requested excerpt; correct the offset, tempo or number of bars.');
  }
  const common={draftId:randomUUID(),bpm,beatsPerBar,barCount:bars,audioOffsetSeconds:offset,reviewed:false};
  const source=vocal.meta.route;
  const melody={kind:'piano-melody-draft-v1',...common,source,method:'strongest-active-note',melodyRange:{low,high},...draftMelody(vocal.notes,{bpm,beatsPerBar,bars,low,high})};
  const review=draftFromNotes(complete.notes,{bpm,beatsPerBar,bars,offset:0,analyzedSeconds:complete.meta.sourceAnalyzedSeconds});
  const chords={kind:'piano-harmony-draft-v1',...common,source:'basic-pitch-notes',bars:review.map(r=>r.suggested??'N.C.'),review};
  const outputs={'melody.json':melody,'chords.json':chords};
  // Do not publish either draft until both have been constructed successfully.
  fs.mkdirSync(dir);const owned=[];
  try{for(const [name,data] of Object.entries(outputs)){
    const f=path.join(dir,name);const fd=fs.openSync(f,'wx');owned.push(f);
    try{fs.writeFileSync(fd,JSON.stringify(data,null,2)+'\n')}finally{fs.closeSync(fd)}
  }}catch(e){for(const f of owned)fs.rmSync(f,{force:true});try{fs.rmdirSync(dir)}catch{}throw e}
  console.log(JSON.stringify({draftDirectory:dir,melodyNotes:melody.notes.length,suggestedChordBars:review.filter(r=>r.suggested).length,
    bars,melodySource:source,reviewRequired:['melody.json','chords.json']}));
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
