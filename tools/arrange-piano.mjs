#!/usr/bin/env node
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import {createRequire} from 'node:module';
import {arrangePiano} from '../src/arrangement-kernel.mjs';
const req=createRequire(import.meta.url);
const {exportMusicXml,readMidiMeta}=req('../src/score-kernel.js');
const args=process.argv.slice(2);
if(args.length!==3)throw Error('Usage: node tools/arrange-piano.mjs melody.json|melody.mid chord-chart.json output-prefix');
const [input,chartPath,out]=args;
const chart=JSON.parse(fs.readFileSync(chartPath,'utf8'));
if(!chart||typeof chart!=='object')throw Error('Invalid chord chart');
if((Object.hasOwn(chart,'reviewed')||chart.kind==='piano-harmony-draft-v1')&&chart.reviewed!==true)throw Error('Review the suggested bars and set reviewed to true before arranging');
const html=fs.readFileSync(new URL('../index_optimized_v6.html',import.meta.url),'utf8').replace(/\r\n/g,'\n');
const source=html.match(/(class MiniMidi \{[\s\S]*?)\n    const Midi = MiniMidi;/)?.[1];
if(!source)throw Error('Bundled MIDI codec not found');
const MiniMidi=vm.runInNewContext(source+'\nMiniMidi',{TextEncoder,TextDecoder});
let notes;
if(/\.midi?$/i.test(input)){
  const bytes=Uint8Array.from(fs.readFileSync(input)), meta=readMidiMeta(bytes), midi=new MiniMidi(bytes);
  if(midi.header.tempos.length!==1||Math.abs(midi.header.tempos[0].bpm-chart.bpm)>.05)
    throw Error('MIDI must have a single tempo matching the chord chart');
  if(meta.meters.length && (meta.meters.length!==1||meta.meters[0].tick!==0
    ||meta.meters[0].beats!==chart.beatsPerBar||meta.meters[0].unit!==4)) throw Error('MIDI meter does not match chart');
  const tracks=midi.tracks.filter(t=>t.notes.length);
  if(tracks.length!==1)throw Error('Provide one melody track, not a full mix or accompaniment MIDI');
  notes=tracks[0].notes.map(n=>({midi:n.midi,start:n.time,dur:n.duration,vel:n.velocity}));
}else{
  const raw=JSON.parse(fs.readFileSync(input,'utf8'));
  if(raw&&!Array.isArray(raw)){
    if((Object.hasOwn(raw,'reviewed')||raw.kind==='piano-melody-draft-v1')&&raw.reviewed!==true)
      throw Error('Review the suggested melody and set reviewed to true before arranging');
    if(raw.kind==='piano-melody-draft-v1'&&chart.kind==='piano-harmony-draft-v1'&&
       (!raw.draftId||raw.draftId!==chart.draftId||raw.audioOffsetSeconds!==chart.audioOffsetSeconds
          ||raw.bpm!==chart.bpm||raw.beatsPerBar!==chart.beatsPerBar||raw.barCount!==chart.bars?.length||raw.barCount!==chart.barCount))
      throw Error('Melody and chord drafts do not describe the same recording excerpt and grid');
  }
  notes=Array.isArray(raw)?raw:raw?.notes;
}
const result=arrangePiano(notes,chart),midi=new MiniMidi();
const meta={ppq:960,tempos:[{tick:0,bpm:result.bpm}],meters:[{tick:0,beats:result.beatsPerBar,unit:4}],keys:[]};
midi.scoreMeta=meta;
for(const [label,group] of [['Right - Melody',result.melody],['Left - Accompaniment',result.left]]){
  if(!group.length)continue;
  const track=midi.addTrack();track.name=label;
  for(const n of group)track.addNote({midi:n.midi,time:n.start,duration:n.dur,velocity:n.vel});
}
const files={
 '.mid':midi.toArray(),
 '.musicxml':exportMusicXml(result.sequence,{meta,title:chart.title??path.basename(out),grandStaff:true}),
 '.json':JSON.stringify({...result,chords:chart.bars},null,2)+'\n'
};
for(const ext of Object.keys(files))if(fs.existsSync(out+ext))throw Error('Output already exists: '+out+ext);
const created=[];
try{
 for(const [ext,content] of Object.entries(files)){fs.writeFileSync(out+ext,content,{flag:'wx'});created.push(out+ext);}
}catch(e){for(const f of created)fs.rmSync(f,{force:true});throw e;}
console.log(JSON.stringify({melody:result.melody.length,accompaniment:result.left.length,skipped:result.skipped.length,outputs:created}));
