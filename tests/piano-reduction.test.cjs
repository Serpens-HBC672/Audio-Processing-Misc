const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('index_optimized_v6.html','utf8').replace(/\r\n/g,'\n');
const ctx=vm.createContext({postMessage(){},performance});
vm.runInContext(html.match(/const WORKER_SRC = `\n([\s\S]*?)\n`;/)[1],ctx);
const note=(m,start=0,dur=.25)=>({midi:m,start,dur,vel:.8});
test('dense chord retains melody and bass without new notes or excess span',()=>{
 const input=[32,36,40,44,48,52,56,60,64,68,72,76,80,84,88].map(m=>note(m));
 const {seq,dropped}=ctx.reduceForPiano(input);
 assert(seq.some(x=>x.midi===32));assert(seq.some(x=>x.midi===88));assert(dropped>0);
 for(const hand of ['left','right']){
  const keys=seq.filter(n=>n.hand===hand).map(n=>n.midi);assert(keys.length<=5);assert(Math.max(...keys)-Math.min(...keys)<=12);
 }
 assert(seq.every(n=>input.some(a=>a.midi===n.midi)));assert(input.every(n=>!n.hand));
});
test('a repeated piano key cannot hold across its next attack',()=>{
 const input=[note(60,0,.8),note(60,.3,.3)];
 const {seq}=ctx.reduceForPiano(input); assert.equal(seq.length,2);assert.equal(seq[0].dur,.3);assert.equal(input[0].dur,.8);
});
test('near-opposite stereo keeps a source; matched stereo uses normal mix',()=>{
 const a=Float32Array.from({length:4096},(_,i)=>Math.sin(i*.05));const b=Float32Array.from(a,x=>-x);
 const opts={targetSr:22050,frameSize:2048,hopSize:1024,algo:'bp'};
 assert.equal(ctx.TASKS.prep({chs:[a,b],sr:22050,opts}).res.channelMode,'channel-1');
 assert.equal(ctx.TASKS.prep({chs:[a,a],sr:22050,opts}).res.channelMode,'mix');
});
test('staggered chord keeps its outer voices and original timing without crossing hands',()=>{
 const input=[note(48),note(60,.005),note(72,.01),note(84,.02),note(84,.021)];
 const {seq}=ctx.reduceForPiano(input);
 assert(seq.some(n=>n.midi===48 && n.hand==='left'));
 assert(seq.some(n=>n.midi===84 && n.hand==='right' && n.start===.02));
 assert.equal(seq.filter(n=>n.midi===84).length,2);
 for(const l of seq.filter(n=>n.hand==='left')) for(const r of seq.filter(n=>n.hand==='right')){
  if(l.start+l.dur>r.start && r.start+r.dur>l.start) assert(l.midi<r.midi);
 }
});
