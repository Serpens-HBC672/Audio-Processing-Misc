// CLI only. Keep one WASM instance per thread and decode notes once for the
// complete timeline. A long held key must survive a worker boundary.
import os from 'node:os';
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';
import analysis from '../src/analysis.cjs';

const RATE = 22050;
const floats = (n, shared) => shared
  ? new Float32Array(new SharedArrayBuffer(n * 4)) : new Float32Array(n);

export function threadCount(samples, requested = process.env.PIANO_THREADS,
                            cpus = os.availableParallelism(), free = process.availableMemory?.() ?? os.freemem()) {
  if (requested != null && !/^[1-9]\d*$/.test(requested)) {
    throw Error('PIANO_THREADS must be a positive integer');
  }
  // Let libuv account for CPU affinity. Reserve space for the signal, frame
  // buffers and note extraction before budgeting 64 MiB per extra isolate.
  if (samples <= RATE * 10) return 1;
  const extra = Math.floor((free - samples * 12 - 64 * 2**20) / (64 * 2**20));
  return Math.max(1, Math.min(Number(requested ?? 4), cpus, 8, extra + 1,
    Math.floor(analysis.bpWindowCount(samples) / 3)));
}

// FFmpeg returns interleaved f32le. Probe the same instants as prepTask before
// downmixing, so antiphase stereo still selects the stronger channel.
export function downmix(pcm, shared = false) {
  if (!pcm.length || pcm.length % 8) throw Error('Expected interleaved stereo float32 samples');
  const n = pcm.length / 8, samples = floats(n, shared);
  const native = os.endianness() === 'LE' && pcm.byteOffset % 4 === 0;
  const data = native ? new Float32Array(pcm.buffer, pcm.byteOffset, 2*n) : null;
  const read = data ? i => data[i] : i => pcm.readFloatLE(i*4);
  const step = Math.max(1, Math.floor(n / 8192));
  let left = 0, right = 0, mix = 0;
  for (let i = 0; i < n; i += step) {
    const l = read(i*2), r = read(i*2+1), m = Math.fround(Math.fround(l + r) * .5);
    left += l*l;
    right += r*r;
    mix += m*m;
  }
  if (mix < Math.max(left, right) * .02) {
    const channel = right > left ? 1 : 0;
    for (let i = 0; i < n; i++) samples[i] = read(i*2+channel);
  } else {
    for (let i = 0; i < n; i++) samples[i] = Math.fround(read(i*2) + read(i*2+1)) * .5;
  }
  return samples;
}

let prepared;
async function prepare() {
  const {default:model} = await import('../src/basic-pitch.cjs');
  const read = k => Uint8Array.from(Buffer.from(model[k], 'base64')).buffer;
  await analysis.bpPrepare({key:'cli', spec:model.spec, w:read('w'), simd:read('simd'), scalar:read('scalar')});
}

async function infer(range) {
  await (prepared ??= prepare());
  return analysis.TASKS.bpwin(range).res.engine;
}

if (!isMainThread && workerData?.bpRange) {
  parentPort.postMessage(await infer(workerData.bpRange));
}

async function runWindows(audio, grid, windows, threads) {
  const range = i => ({audio, grid, base:0,
    w0: Math.floor(windows * i / threads), w1: Math.floor(windows * (i+1) / threads)});
  if (threads === 1) return infer(range(0));
  const workers = [];
  try {
    const jobs = Array.from({length: threads-1}, (_, i) => new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), {workerData:{bpRange:range(i)}});
      workers.push(worker);
      let engine;
      worker.once('message', name => {engine = name;});
      worker.once('error', reject);
      worker.once('exit', code => {
        if (code || !engine) reject(Error('Basic Pitch worker failed (exit ' + code + ')'));
        else resolve(engine);
      });
    }));
    // The main thread also runs inference and takes the trailing remainder.
    const engines = await Promise.all([...jobs, infer(range(threads-1))]);
    if (engines.some(kind => kind !== engines[0])) throw Error('Basic Pitch engine mismatch between threads');
    return engines[0];
  } catch (cause) {
    await Promise.allSettled(workers.map(worker => worker.terminate()));
    throw Error('Parallel Basic Pitch failed. Retry with PIANO_THREADS=1. ' + cause.message, {cause});
  }
}

export async function transcribePCM(pcm, opts, playable, requested) {
  const threads = threadCount(pcm.length / 8, requested);
  const audio = downmix(pcm, threads > 1);
  pcm = null;
  const windows = analysis.bpWindowCount(audio.length);
  const size = analysis.bpFrameCount(audio.length, windows) * analysis.bpBins;
  const grid = {notes:floats(size, threads > 1), onsets:floats(size, threads > 1)};
  const engine = await runWindows(audio, grid, windows, threads);
  const result = analysis.TASKS.bpnotes({grid, opts, playable}).res;
  return {engine, windows, threads, seconds:audio.length / RATE, result};
}
