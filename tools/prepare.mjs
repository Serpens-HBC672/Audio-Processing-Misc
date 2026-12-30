import midiToNoteSeq from '../src/midi-notes.cjs';
// Normalize the engine result once, so sound, frames and notation share note times.
import fs from 'node:fs';
import path from 'node:path';
import Midi from '../src/mini-midi.cjs';
import score from '../src/score-kernel.js';

const [file, dir, playable, xml, title, composer] = process.argv.slice(2);
const write=(name, data)=>fs.writeFileSync(path.join(dir,name),data,{flag:'wx'});
let notes, meta, sustain=[];
if (/\.midi?$/i.test(file)) {
  const bytes=fs.readFileSync(file);
  const midi=new Midi(bytes);
  meta=score.readMidiMeta(bytes);
  notes=midiToNoteSeq(midi, [-1], {strictPiano:true});
  sustain=midi.sustain;
} else {
  const data=JSON.parse(fs.readFileSync(file,'utf8'));
  notes=data.notes;
  sustain=data.sustain??[];
  meta=score.normalizeMeta(data.scoreMeta);
}
if (!Array.isArray(notes)||!notes.length||notes.length>30000)
  throw Error('Expected 1–30000 piano notes. Check the input, duration or model.');
// SheetSage can encode the few milliseconds before the first downbeat
// as a one-beat pickup. Preserve its exact duration through MIDI/JSON replay.
// Keep the regular tempo limits for every sustained or subsequent event.
function validTempo({tick,bpm}, index) {
  if (bpm>=3.58 && bpm<=1500) return true;
  const next=meta.tempos[1];
  if (index!==0 || tick!==0 || !(bpm>1500) || !next ||
      next.tick<=0 || next.tick>meta.ppq || !(next.bpm>=3.58 && next.bpm<=1500)) return false;
  const seconds=next.tick/meta.ppq*60/bpm;
  return seconds>=0.001 && seconds<=0.040;
}
if (meta.ppq>32767 || !meta.tempos.every(validTempo) ||
    [...meta.tempos,...meta.meters,...meta.keys].some(t=>t.tick>0xfffffff))
  throw Error('MIDI timebase, tempo or offset outside supported range');
let seconds=0;
for (const n of notes) {
  if (!Number.isInteger(n.midi)||n.midi<21||n.midi>108||
      ![n.start,n.dur,n.vel].every(Number.isFinite)||n.start<0||n.dur<=0||
      n.start+n.dur>601||n.vel<=0||n.vel>1||
      (n.hand!=null&&!['left','right','raw'].includes(n.hand))) throw Error('Invalid piano note or time outside 10-minute limit');
  seconds+=n.dur;
}
if (seconds>9000) throw Error('Excessive polyphony. Split this performance.');
if (!Array.isArray(sustain)||sustain.length>30000) throw Error('Invalid sustain data');
let end=0;
for (const p of sustain) {
  if (![p.start,p.end].every(Number.isFinite)||p.start<end||p.end<=p.start||p.end>601)
    throw Error('Invalid pedal interval');
  end=p.end;
}
notes.sort((a,b)=>a.start-b.start||a.midi-b.midi);
if (playable==='native') {
  // Send only the four numeric fields. Rust returns (source index, hand, duration).
  const request=notes.map(n=>[n.midi,n.start,n.dur,n.vel]);
  await new Promise((resolve,reject)=>process.stdout.write(JSON.stringify(request)+'\n',
    err=>err?reject(err):resolve()));
  let response='';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) response+=chunk;
  notes=JSON.parse(response).map(([i,hand,dur,vel,added])=>{
    const source=i==null ? added : notes[i];
    return {...source, hand:hand==null?source.hand:(hand===0?'left':'right'), dur, vel};
  });
} else if(playable==='true') {
  const analysis=(await import('../src/analysis.cjs')).default;
  const result=analysis.reduceForPiano(notes);
  console.error('Two-hand reduction, dropped:',result.dropped);
  notes=result.seq.sort((a,b)=>a.start-b.start||a.midi-b.midi);
}
const result=new Midi();
result.scoreMeta=meta;
const track=result.addTrack();
track.sustain=sustain;
for(const n of notes) track.addNote({midi:n.midi,time:n.start,duration:n.dur,velocity:n.vel});
write('piano.mid',result.toArray());
write('piano.json',JSON.stringify({notes,sustain,scoreMeta:meta})+'\n');
if(xml==='true') write('piano.musicxml',score.exportMusicXml(notes,{meta,grandStaff:true,title,composer}));
