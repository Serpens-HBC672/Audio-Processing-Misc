import { analyzerPool } from './pool.js';
import { clamp, setStatus } from '../ui/common.js';

// Fetch model data only on the first Basic Pitch job. Never cache a failed request.
let bpNetCache;
async function loadModel() {
  const base = new URL('../../src/basic-pitch/', import.meta.url);
  const load = async name => {
    const response = await fetch(new URL(name, base));
    if (!response.ok) throw new Error(`Basic Pitch ${name}: HTTP ${response.status}`);
    return name === 'graph.json' ? response.json() : response.arrayBuffer();
  };
  const [spec, w, simd, scalar] = await Promise.all([
    load('graph.json'), load('weights.bin'), load('simd.wasm'), load('scalar.wasm')
  ]);
  return { key: 'bp2', spec, w, simd, scalar };
}
function bpNetPayload() {
  return bpNetCache ??= loadModel().catch(error => {
    bpNetCache = null;
    throw error;
  });
}

async function analyzeBasicPitch(prep, opts, srcSr, maxSec, run, alive, t0) {
  const SR = 22050, N = 43844, STRIDE = 36164, PAD = 3840;
  const n22 = prep.samples.length, W = Math.max(1, Math.ceil((n22 + PAD) / STRIDE)), net = await bpNetPayload();
  alive();
  const cap = analyzerPool.size * 2, nChunks = clamp(W, 1, Math.max(1, cap)), per = Math.ceil(W / nChunks);
  const done = new Float64Array(nChunks), tStart = performance.now(); let chordDone = 0, chordTotal = 1, engine = '';
  let lastReport = -Infinity;
  const report = () => {
    const now=performance.now(); if(now-lastReport<100)return; lastReport=now;
    let d = 0; for (let i = 0; i < nChunks; i++) d += done[i];
    const p = d / W, el = (performance.now() - tStart) / 1000, eta = p > 0.05 ? Math.max(0, el / p - el) : null;
    setStatus(`${'Worker ' + analyzerPool.size + ' 线程'} · Basic Pitch${engine ? '（' + engine + '）' : ''} 推理 ${Math.round(100 * p)}%${eta != null ? '，剩余约 ' + Math.ceil(eta) + ' 秒' : ''}`, 20 + 50 * p + 10 * (chordDone / chordTotal));
  };
  const parts = new Array(W), parts2 = new Array(W), jobs = [];
  for (let c = 0; c < nChunks; c++) {
    const w0 = c * per, w1 = Math.min(W, w0 + per); if (w1 <= w0) break;
    const a0 = Math.max(0, w0 * STRIDE - PAD), a1 = Math.min(n22, (w1 - 1) * STRIDE - PAD + N), audio = prep.samples.slice(a0, Math.max(a0, a1));
    jobs.push(run('bpwin', { net, audio, base: a0, w0, w1 }, [audio.buffer], (m) => { done[c] = m.done; if (m.engine) engine = m.engine; report(); })
      .then(r => { for (let i = 0; i < r.notes.length; i++) { parts[w0 + i] = r.notes[i]; parts2[w0 + i] = r.onsets[i]; } engine = r.engine || engine; return r.ms; }));
  }
  let chordJob = Promise.resolve({ chords: [] });
  if (opts.chordEnabled) chordJob = run('chord', { samples: prep.samples, sr: SR, fftSize: opts.chordFftSize || 2048, hop: 1024, peaks: opts.chordPeaks || 6, conf: opts.chordConfidence || 0.55, maxSec }, [prep.samples.buffer], (m) => { chordDone = m.done; chordTotal = Math.max(1, m.total); report(); });
  const tp = performance.now();
  const [msList, { chords }] = await Promise.all([Promise.all(jobs), chordJob]); alive();
  analyzerPool.adapt(msList.reduce((a, b) => a + b, 0), performance.now() - tp, jobs.length);
  setStatus('Worker：合并音符…', 92);
  const minLen = Math.max(0, Math.round((opts.bpMinLenMs ?? 127.7) / 1000 * (SR / 256)));
  const { seq, rawCount, dropped } = await run('bpnotes', { notes: parts, onsets: parts2, len: n22, playable: opts.pianoPlayable, opts: { onset: opts.bpOnset ?? 0.5, frame: opts.bpFrame ?? 0.3, minLen, melodia: true } },
    [...parts.map(x => x.buffer), ...parts2.map(x => x.buffer)]); alive();
  const meta = { durationSec: Number((n22 / SR).toFixed(3)), sampleRate: SR, sourceSampleRate: srcSr, frameSize: 0, hopSize: 256, algo: 'bp', channelMode: prep.channelMode, minFreq: 27.5, maxFreq: 4186,
    rmsMedian: 0, rmsThreshold: 0, notes: seq.length, rawNotes:rawCount, droppedForPiano:dropped, chords: chords.length, workers: Math.min(analyzerPool.size, jobs.length), chunks: jobs.length, windows: W, engine, ms: Math.round(performance.now() - t0) };
  return { seq, chords, meta };
}

export { analyzeBasicPitch, bpNetPayload };
