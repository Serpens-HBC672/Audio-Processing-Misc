import { clamp } from '../ui/common.js';

// Detect the attack on either stereo channel. Keep a little pre-roll for
// the hammer and match the first 180ms, not a file's much longer tail.
const attackInfo = new WeakMap();
function sampleAttack(buffer) {
  if (attackInfo.has(buffer)) return attackInfo.get(buffer);
  const channels=Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i));
  const rate=buffer.sampleRate, count=Math.min(buffer.length,Math.round(rate*.35));
  let peak=0, start=count;
  for (const ch of channels) for (let i=0;i<count;i++) peak=Math.max(peak,Math.abs(ch[i]));
  for (const ch of channels) for (let i=0;i<start;i++) {
    if (Math.abs(ch[i])>peak*.025) { start=i; break; }
  }
  start=Math.max(0,start-Math.round(rate*.002));
  const end=Math.min(buffer.length,start+Math.round(rate*.18));
  let power=0;
  for (const ch of channels) for (let i=start;i<end;i++) power+=ch[i]*ch[i];
  const rms=Math.sqrt(power/((end-start)*channels.length));
  const info={offset:start/rate, gain:clamp(.14/Math.max(.001,rms),.45,10)};
  attackInfo.set(buffer,info);
  return info;
}

// One deterministic short stereo room per mix. Never route the original
// recording through the piano effects.
const rooms=new WeakMap();
function pianoRoom(ctx, output) {
  if (rooms.has(output)) return rooms.get(output);
  const input=ctx.createGain(), reverb=ctx.createConvolver(), wet=ctx.createGain();
  const ir=ctx.createBuffer(2,Math.round(.49*ctx.sampleRate),ctx.sampleRate);
  let seed=715;
  for (let c=0;c<2;c++) {
    const channel=ir.getChannelData(c);
    for (let i=Math.round(.013*ctx.sampleRate);i<channel.length;i++) {
      seed=Math.imul(1664525,seed)+1013904223|0;
      channel[i]=(seed/2147483648)*Math.exp(-12*i/ctx.sampleRate);
    }
  }
  reverb.buffer=ir;
  wet.gain.value=.24;
  input.connect(output);
  input.connect(reverb).connect(wet).connect(output);
  rooms.set(output,input);
  return input;
}

export { pianoRoom, sampleAttack };
