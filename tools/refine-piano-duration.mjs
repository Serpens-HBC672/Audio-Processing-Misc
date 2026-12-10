#!/usr/bin/env node
// Experimental, opt-in. Estimate audible release, not pedal state or fingering.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

const SR=22050, STEP=0.008, MAX_SECS=600;
const median=a=>{const b=[...a].sort((x,y)=>x-y),i=b.length>>1;return b.length%2?b[i]:(b[i-1]+b[i])/2;};

// Exact-frequency Goertzel with centred Hann windows on up to four partials.
// Work only near the given event, not across all 88 keys. No reference MIDI.
function releaseCandidate(x,sr,n){
  if(n.dur<.095 || n.dur>2 || n.start+n.dur>x.length/sr+.015)return null;
  const fundamental=440*2**((n.midi-69)/12);
  const L=Math.max(512,Math.min(1536,Math.round(7*sr/fundamental/2)*2));
  const w=new Float64Array(L);for(let t=0;t<L;t++)w[t]=.5-.5*Math.cos(2*Math.PI*t/(L-1));
  const before=5, last=Math.floor(n.dur/STEP), candidates=[];
  for(let h=1;h<=4;h++){
    const hz=fundamental*h;
    if(hz>.45*sr)break;
    const coeff=2*Math.cos(2*Math.PI*hz/sr), a=[];
    for(let j=-before;j<=last;j++){
      const off=Math.round((n.start+j*STEP)*sr)-L/2;
      let u=0,v=0;
      for(let t=0;t<L;t++){
        const i=off+t, y=(i>=0&&i<x.length ? x[i]:0)*w[t]+coeff*u-v;
        v=u;u=y;
      }
      a[j+before]=2*Math.sqrt(Math.max(0,u*u+v*v-coeff*u*v))/L;
    }
    const floor=median(a.slice(0,3));
    const early=a.slice(before,before+10);
    const peak=Math.max(...early);
    if(peak<Math.max(.0004,2*floor))continue; // no attributable attack / silence
    const envelope=j=>Math.max(0,a[j+before]-floor)/(peak-floor);
    for(let j=6;j<=last-5;j++){
      // A persistent fall across the threshold, not just a beating dip.
      const now=envelope(j), past=envelope(j-3);
      if(now>.48||past<.48||past-now<.12)continue;
      if(![1,2,3,4].every(k=>envelope(j+k)<.52))continue;
      candidates.push({h,t:(j-1)*STEP});break;
    }
  }
  // Require agreement of two partials: a singer or overlapping key can easily
  // contaminate one. Require a fundamental or second harmonic as one witness.
  let best=null;
  for(const anchor of candidates){
    const group=candidates.filter(c=>c.t>=anchor.t&&c.t<=anchor.t+.040+1e-9);
    if(group.length<2||!group.some(c=>c.h<=2))continue;
    if(!best||group.length>best.length)best=group;
  }
  if(!best)return null;
  const d=median(best.map(c=>c.t));
  return n.dur-d>=.024 ? d : null;
}

export function refineDurations(samples,sr,notes){
  if (!(samples instanceof Float32Array) || !Number.isFinite(sr) || sr<8000 || sr>96000)
    throw Error('Expected mono Float32 PCM and a valid sample rate');
  if(!Array.isArray(notes)||!notes.every(n=>Number.isInteger(n.midi)&&n.midi>=0&&n.midi<=127&&Number.isFinite(n.start)&&n.start>=0&&Number.isFinite(n.dur)&&n.dur>0))throw Error('Invalid note data');
  const nexts=new Map(), results=notes.map(n=>({...n})), stats={analyzed:notes.length,acoustic:0,reattack:0,unchanged:0};
  // Walk backwards by timestamp without reordering the caller's note array.
  const order=notes.map((_,i)=>i).sort((a,b)=>notes[b].start-notes[a].start);
  for(const i of order){
    const n=notes[i], next=nexts.get(n.midi);
    nexts.set(n.midi,n.start);
    const cap=next!=null&&next>n.start&&next<n.start+n.dur?next-n.start:n.dur;
    const acoustic=releaseCandidate(samples,sr,{...n,dur:cap});
    if(acoustic!==null){results[i].dur=acoustic;stats.acoustic++;}
    else if(cap<n.dur){results[i].dur=cap;stats.reattack++;}
    else stats.unchanged++;
  }
  return {notes:results,stats};
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [audioFile,jsonFile,out,...rest]=process.argv.slice(2);
  if(!out||rest.length)throw Error('Usage: node tools/refine-piano-duration.mjs same-audio.wav original.json refined.json');
  const doc=JSON.parse(fs.readFileSync(jsonFile,'utf8'));
  const limit=Number(doc.meta?.sourceAnalyzedSeconds);
  if(!Number.isFinite(limit)||limit<=0||limit>MAX_SECS)throw Error('Missing/invalid analyzed duration');
  const pcm=execFileSync('ffmpeg',['-nostdin','-v','error','-i',audioFile,'-t',String(limit),'-ac','1','-ar',String(SR),'-f','f32le','pipe:1'],{maxBuffer:Math.ceil((limit+1)*SR*4)+65536,timeout:120000});
  if(!pcm.length||pcm.length%4||Math.abs(pcm.length/4/SR-limit)>.06)throw Error('Audio duration mismatch; use the original input');
  const samples=new Float32Array(pcm.length/4);for(let i=0;i<samples.length;i++)samples[i]=pcm.readFloatLE(i*4);
  const {notes,stats}=refineDurations(samples,SR,doc.notes);
  fs.writeFileSync(out,JSON.stringify({...doc,meta:{...doc.meta,durationRefinement:{version:1,...stats}},notes},null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify(stats));
}
