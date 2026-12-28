import { pianoRoom, sampleAttack } from './acoustics.js';
import { clamp, midiToFreq } from '../ui/common.js';

// ---------- Sample Piano (realistic timbre, used for live + offline) ----------
const SALAMANDER_BASE = 'https://tonejs.github.io/audio/salamander/';
const SAMPLE_MAP = [
  // A0..C8 sparse mapping (Tone.js salamander names match note)
  ['A0', 21], ['C1', 24], ['D#1', 27], ['F#1', 30], ['A1', 33], ['C2', 36],
  ['D#2', 39], ['F#2', 42], ['A2', 45], ['C3', 48], ['D#3', 51], ['F#3', 54],
  ['A3', 57], ['C4', 60], ['D#4', 63], ['F#4', 66], ['A4', 69], ['C5', 72],
  ['D#5', 75], ['F#5', 78], ['A5', 81], ['C6', 84], ['D#6', 87], ['F#6', 90],
  ['A6', 93], ['C7', 96], ['D#7', 99], ['F#7', 102], ['A7', 105], ['C8', 108]
];

function noteNameToMidi(name) {
  // e.g. C#4
  const m = name.match(/^([A-G])(#?)(-?\d+)$/);
  if (!m) return 60;
  const step = m[1];
  const sharp = m[2] === '#' ? 1 : 0;
  const oct = Number(m[3]);
  const base = {C:0,D:2,E:4,F:5,G:7,A:9,B:11}[step] + sharp;
  return (oct + 1) * 12 + base;
}

class SamplePiano {
  constructor(context) {
    this.ctx = context;
    this.buffers = new Map(); // midiSample -> AudioBuffer
    this.loaded = false;
    this.loading = null;
    this.controller = null;
  }

  async fetchSample(name, signal) {
    const url = SALAMANDER_BASE + name.replace('#', 's') + '.mp3';
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`采样下载失败：${name} (${response.status})`);
    const bytes = await response.arrayBuffer();
    if (signal.aborted) throw new DOMException('采样加载已取消', 'AbortError');
    return new Promise((resolve, reject) => {
      // Safari may use callbacks only; modern engines may also reject the Promise.
      const pending = this.ctx.decodeAudioData(bytes, resolve, reject);
      pending?.then(resolve, reject);
    });
  }

  load(onProgress = ()=>{}) {
    if (this.loading) return this.loading;
    if (this.loaded) return Promise.resolve();
    if (!this.ctx || this.ctx.state === 'closed') return Promise.reject(new Error('AudioContext 不可用'));
    const controller = this.controller = new AbortController();
    const { signal } = controller;
    const staged = new Map();
    const cancelled = new Promise((_, reject) => signal.addEventListener('abort', () =>
      reject(new DOMException('采样加载已取消', 'AbortError')), { once: true }));
    let next = 0;
    const worker = async () => {
      while (!signal.aborted && next < SAMPLE_MAP.length) {
        const [name, midi] = SAMPLE_MAP[next++];
        let timer;
        try {
          const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('采样下载或解码超时：' + name)), 20000);
          });
          const buf = await Promise.race([this.fetchSample(name, signal), timeout, cancelled]);
          if (signal.aborted) return;
          if (!buf?.length) throw new Error('无效采样：' + name);
          staged.set(midi, buf);
          onProgress(staged.size / SAMPLE_MAP.length);
        } finally { clearTimeout(timer); }
      }
    };
    this.loading = Promise.all(Array.from({ length: 4 }, worker)).then(() => {
      if (signal.aborted) throw new DOMException('采样加载已取消', 'AbortError');
      this.buffers = staged;
      this.loaded = true;
    }).finally(() => {
      if (!this.loaded) controller.abort();
      this.controller = null;
      this.loading = null;
    });
    return this.loading;
  }

  pickNearestSample(midi) {
    // choose nearest midi in SAMPLE_MAP
    let best = null;
    let bestD = 1e9;
    for (const sm of this.buffers.keys()) {
      const d = Math.abs(sm - midi);
      if (d < bestD || (d === bestD && sm < best)) { bestD = d; best = sm; }
    }
    return best;
  }

  trigger(context, destination, midi, when, dur, vel, sustain=false, releaseOverride=null) {
    const sm = this.pickNearestSample(midi);
    if (sm == null) return null;
    const buf = this.buffers.get(sm);
    if (!buf) return null;

    const src = context.createBufferSource();
    const attack=sampleAttack(buf);
    src.buffer = buf;
    src.playbackRate.setValueAtTime(Math.pow(2, (midi - sm) / 12), when);

    const gain = context.createGain();
    const v = clamp(vel ?? .8, 0, 1);
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(context.sampleRate * .46, midiToFreq(midi) * 1.6 + 1150 + 5000 * v*v), when);
    filter.Q.value = -2;
    const level = Math.max(.0001, attack.gain * v ** 1.485);
    gain.gain.setValueAtTime(.00001, when);
    gain.gain.linearRampToValueAtTime(level, when + .003);
    const end = when + Math.max(.03, dur);
    const release = releaseOverride ?? (.33 + .38 * (108-midi)/87 + .14*Math.min(1,dur) + (sustain ? .15 : 0));
    const stopAt = end + release + .01;
    if (Number.isFinite(end)) {
      gain.gain.setValueAtTime(level, end);
      gain.gain.exponentialRampToValueAtTime(.00001, end + release);
    }
    src.connect(filter).connect(gain).connect(pianoRoom(context,destination));
    src.start(when,attack.offset);
    if (Number.isFinite(stopAt)) src.stop(stopAt);
    return { src, gain, filter, when, stopAt };
  }

  dispose() {
    this.controller?.abort();
    this.ctx = null;
    this.buffers.clear();
    this.loaded = false;
  }
}

export { SamplePiano };
