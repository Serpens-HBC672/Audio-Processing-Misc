import fs from 'node:fs';
import vm from 'node:vm';
import {execFileSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
const [htmlPath, fixture, ...files] = process.argv.slice(2);
const html = fs.readFileSync(htmlPath, 'utf8').replace(/\r\n/g,'\n');
const ctx = vm.createContext({performance, postMessage() {}, window: {}});
const model = html.match(/<script>(window\.__BP = .*?)<\/script>/s)?.[1];
const worker = html.match(/const WORKER_SRC = `\n([\s\S]*?)\n`;/)?.[1];
if (!model || !worker) throw new Error('App model or Worker not found');
vm.runInContext(model,ctx); vm.runInContext(worker,ctx);
const m=ctx.window.__BP;
const buffer = k=>Uint8Array.from(Buffer.from(m[k],'base64')).buffer;
await ctx.bpPrepare({key:'qa',spec:m.spec,w:buffer('w'),simd:buffer('simd'),scalar:buffer('scalar')});
const ref=JSON.parse(fs.readFileSync(fixture+'/reference.json'));
function score(notes) {
 const used=new Set();let d=0,err=0;
 // Maximum cardinality for one chronological sequence per pitch with a fixed tolerance.
 for (const a of ref) {
  for (let i=0;i<notes.length;i++) {
   const b=notes[i];
   if(b.midi===a.midi&&!used.has(i)&&Math.abs(b.start-a.start)<=.05) {
    used.add(i);d+=Math.abs(b.dur-a.dur);err+=Math.abs(b.start-a.start);break;
   }
  }
 }
 return {matched:used.size,missed:ref.length-used.size,extra:notes.length-used.size,
   onsetMAE:used.size?+(1000*err/used.size).toFixed(1):null,durMAE:used.size?+(1000*d/used.size).toFixed(1):null};
}
for(const f of files.length?files:['solo.wav','solo.mp3','mix.wav','mix.mp3','anti.wav']) {
 const input=fixture+'/'+f;
 const info=execFileSync('ffprobe',['-v','error','-select_streams','a:0','-show_entries','stream=channels,sample_rate','-of','json',input],{encoding:'utf8'});
 const {channels,sample_rate}=JSON.parse(info).streams[0];
 const decoded=execFileSync('ffmpeg',['-v','error','-i',input,'-f','f32le','-'],{maxBuffer:16*1024*1024});
 const pcm=new Float32Array(decoded.buffer,decoded.byteOffset,decoded.byteLength/4);
 const chs=Array.from({length:channels},(_,i)=>Float32Array.from({length:pcm.length/channels},(_,k)=>pcm[k*channels+i]));
 const opts={targetSr:22050,frameSize:2048,hopSize:1024,thrRel:.22,algo:'bp'};
 const start=performance.now();
 const prep=ctx.TASKS.prep({chs,sr:+sample_rate,opts}).res;
 const audio=prep.samples, W=ctx.bpWindowCount(audio.length);
 const pred=ctx.TASKS.bpwin({audio,base:0,w0:0,w1:W}).res;
 for (const ms of [128,80]){
  const t=performance.now();
  const out=ctx.TASKS.bpnotes({notes:pred.notes,onsets:pred.onsets,len:audio.length,
   opts:{onset:0.5,frame:0.3,minLen:Math.round(ms/1000*(22050/256)),melodia:true}}).res;
  console.log(JSON.stringify({file:f,minMs:ms,engine:pred.engine,windows:W,
    totalMs:+((t-start)+(performance.now()-t)).toFixed(0),notes:out.seq.length,...score(out.seq)}));
 }
}
