// Local CLI: uses the browser's checked-in Basic Pitch Worker and the same MIDI writer.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {parseArgs} from 'node:util';
import {checkMediaPath,extractAudio} from './local-media.mjs';
const { values:v, positionals, tokens } = parseArgs({allowPositionals:true,tokens:true, options:{
  mode:{type:'string',default:'direct'}, python:{type:'string',default:'python3'},
  device:{type:'string',default:'cpu'}, 'min-ms':{type:'string',default:'128'}, onset:{type:'string',default:'0.50'}, frame:{type:'string',default:'0.30'},
  'max-seconds':{type:'string',default:'180'}, playable:{type:'boolean'}, compare:{type:'boolean'}
}});
if(positionals.length!==2 || !['direct','demucs-piano','demucs-vocals','transkun-piano'].includes(v.mode) || !['cpu','cuda'].includes(v.device)){
  throw new Error('Usage: node tools/transcribe.mjs media-file output-prefix [--mode direct|demucs-piano|demucs-vocals|transkun-piano] [--compare] [--playable] [--python PATH] [--device cpu|cuda] [--min-ms N] [--onset 0..1] [--frame 0..1]');
}
const transkun=v.mode==='transkun-piano';
if(transkun && (v.device!=='cpu'||tokens.some(t=>t.kind==='option'&&['compare','playable','min-ms','onset','frame'].includes(t.name)))){
  throw new Error('transkun-piano is CPU only and does not accept --compare, --playable or Basic Pitch thresholds');
}
const minMs=Number(v['min-ms']), limit=Number(v['max-seconds']);
if(!Number.isFinite(minMs)||minMs<0||minMs>1000||!Number.isFinite(limit)||limit<1||limit>600) throw new Error('Invalid duration limits');
const [onset,frame]=[v.onset,v.frame].map(Number);
if([v.onset,v.frame].some(s=>!s.trim())||![onset,frame].every(n=>Number.isFinite(n)&&n>=0&&n<=1)) throw new Error('Thresholds must be between 0 and 1');
const input=checkMediaPath(positionals[0]), destination=path.resolve(positionals[1]);
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'piano-eval-'));
const run=(cmd,args,over={})=>execFileSync(cmd,args,{maxBuffer:256*1024*1024,timeout:180000,...over});
const start=performance.now();
function runTranskun(Midi) {
 const wav=path.join(temp,'input.wav'), out=path.join(temp,'keys.json');
 if(['.json','.mid'].some(ext=>fs.existsSync(destination+ext)))throw Error('Use a new output prefix');
 extractAudio(input,{seconds:limit,sampleRate:44100,output:wav});
 const started=performance.now();
 run(v.python,[fileURLToPath(new URL('./transkun_piano.py',import.meta.url)),wav,out],{timeout:900000});
 const {sourceAnalyzedSeconds,notes,sustain}=JSON.parse(fs.readFileSync(out,'utf8'));
 const midi=new Midi(); midi.header.setTempo(120);
 const track=midi.addTrack();
 track.sustain=sustain;
 for(const n of notes)track.addNote({midi:n.midi,time:n.start,duration:n.dur,velocity:n.vel});
 const bytes=midi.toArray();
 const meta={route:v.mode,engine:'Transkun 2.0.1 CPU',release:'physical-key',sourceAnalyzedSeconds,
   transcriptionMs:Math.round(performance.now()-started),totalProcessMs:Math.round(performance.now()-start),
   rawNoteCount:notes.length};
 fs.writeFileSync(destination+'.json',JSON.stringify({meta,notes,sustain},null,2)+'\n',{flag:'wx'});
 fs.writeFileSync(destination+'.mid',bytes,{flag:'wx'});
 console.log(JSON.stringify(meta));
}

async function main(){
 const html=fs.readFileSync(new URL('../index_optimized_v6.html',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const ctx=vm.createContext({performance,postMessage(){},window:{}});
 const extract=re=>{const s=html.match(re)?.[1];if(!s)throw new Error('Bundled engine not found');return s;};
 vm.runInContext(extract(/(class MiniMidi \{[\s\S]*?)\n    const Midi = MiniMidi;/)+'\nthis.Midi=MiniMidi;',ctx);
 if(transkun)return runTranskun(ctx.Midi);
 vm.runInContext(extract(/<script>(window\.__BP = .*?)<\/script>/s),ctx);
 vm.runInContext(extract(/const WORKER_SRC = `\n([\s\S]*?)\n`;/),ctx);
 const model=ctx.window.__BP;
 const read=k=>Uint8Array.from(Buffer.from(model[k],'base64')).buffer;
 await ctx.bpPrepare({key:'cli',spec:model.spec,w:read('w'),simd:read('simd'),scalar:read('scalar')});
 const candidates=[];
 if(v.mode==='direct'||v.compare)candidates.push({route:'direct',input});
 if(v.mode!=='direct'){
   // Never let the scientific-use-only checkpoint be fetched implicitly.
   run(v.python,[fileURLToPath(new URL('./check_vocals.py',import.meta.url))],{timeout:45000});
   const stem=v.mode==='demucs-vocals'?'vocals':'piano';
   const wav=path.join(temp,'input.wav'), started=performance.now();
   extractAudio(input,{seconds:limit,sampleRate:44100,output:wav});
   run(v.python,['-m','demucs','-n','htdemucs_6s','-d',v.device,'--shifts','0','--segment','4',
     ...(stem==='vocals'?['--two-stems','vocals']:[]),'--float32','-o',temp,wav],{timeout:900000,stdio:'inherit',env:{...process.env,OMP_NUM_THREADS:process.env.OMP_NUM_THREADS||'3',MKL_NUM_THREADS:process.env.MKL_NUM_THREADS||'3'}});
   const separated=path.join(temp,'htdemucs_6s','input',stem+'.wav');
   if(!fs.existsSync(separated))throw new Error('Demucs did not return the '+stem+' stem');
   candidates.push({route:v.mode,input:separated,separationMs:Math.round(performance.now()-started)});
 }
 for(const c of candidates){
  const started=performance.now();
  const pcm=extractAudio(c.input,{seconds:limit});
  const left=new Float32Array(pcm.length/8), right=new Float32Array(left.length);
  for(let i=0;i<left.length;i++){left[i]=pcm.readFloatLE(i*8);right[i]=pcm.readFloatLE(i*8+4);}
  const prep=ctx.TASKS.prep({chs:[left,right],sr:22050,opts:{targetSr:22050,algo:'bp'}}).res;
  const audio=prep.samples, W=ctx.bpWindowCount(audio.length);
  const frames=ctx.TASKS.bpwin({audio,base:0,w0:0,w1:W}).res;
  const out=ctx.TASKS.bpnotes({...frames,len:audio.length,playable:v.playable,
    opts:{onset,frame,minLen:Math.round(minMs*22.05/256),melodia:true}}).res;
  const meta={route:c.route,engine:frames.engine,windows:W,sourceAnalyzedSeconds:audio.length/22050,
    separationMs:c.separationMs??0,transcriptionMs:Math.round(performance.now()-started),
    totalProcessMs:Math.round(performance.now()-start),minMs,onset,frame,playable:!!v.playable,rawNoteCount:out.rawCount,droppedForPiano:out.dropped};
  const outPath=destination+(v.compare?'.'+c.route:'');
  fs.writeFileSync(outPath+'.json',JSON.stringify({meta,notes:out.seq},null,2)+'\n',{flag:'wx'});
  const midi=new ctx.Midi();midi.header.setTempo(120);
  const channels={};for(const n of out.seq){
    const hand=n.hand||'raw';if(!channels[hand])channels[hand]=midi.addTrack();
    channels[hand].addNote({midi:n.midi,time:n.start,duration:n.dur,velocity:n.vel});
  }
  fs.writeFileSync(outPath+'.mid',midi.toArray(),{flag:'wx'});
  console.log(JSON.stringify(meta));
 }
}
try{ await main(); } finally { fs.rmSync(temp,{recursive:true,force:true}); }
