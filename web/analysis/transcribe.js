import { analyzeBasicPitch } from './basic-pitch.js';
import { analyzerPool } from './pool.js';
import { session } from '../session.js';
import { $, clamp, setStatus } from '../ui/common.js';

// ---------- Analyze in Worker pool ----------

function setAnalyzeBusy(busy) {
  session.analyzeBusy = busy;
  const button = $('btnAnalyze');
  button.classList.toggle('busy', busy);
  button.setAttribute('aria-busy', String(busy));
  button.disabled = busy || !session.decodedBuffer;
  if ($('cancelAnalysis')) $('cancelAnalysis').disabled = !busy;
}

function cancelAnalysis() {
  ++session.analyzeSeq;
  PianoStudio.abort();
  analyzerPool.cancel('analyze', '分析已取消');
  setAnalyzeBusy(false);
}

async function analyzeInWorker(audioBuffer, opts, job) {
  if (!audioBuffer) throw new Error('没有可分析的音频');
  const alive = () => { if (job !== session.analyzeSeq) throw new Error('已被新的分析任务取代'); };

  const t0 = performance.now(), srcSr = audioBuffer.sampleRate;
  const maxSec = opts.maxSec || 180;
  const maxSamples = Math.min(audioBuffer.length, Math.floor(maxSec * srcSr));
  if (!maxSamples) throw new Error('音频数据为空或无效');
  const o = {
    targetSr: opts.targetSr || 11025, frameSize: opts.frameSize || 2048, hopSize: opts.hopSize || 1024,
    minFreq: opts.minFreq || 55, maxFreq: opts.maxFreq || 1500, thrRel: opts.thrRel || 0.22,
    smoothWin: opts.smoothWin || 3, algo: opts.algo || 'yin', yinThr: opts.yinThreshold || 0.12
  };
  if (o.algo === 'bp') o.targetSr = 22050; // Basic Pitch 固定 22050Hz
  // 主线程只做内存拷贝（memcpy），混音/重采样/RMS 全在 Worker 里
  const chs = [];
  for (let c = 0; c < audioBuffer.numberOfChannels; c++) chs.push(audioBuffer.getChannelData(c).slice(0, maxSamples));

  const WORKER_TIMEOUT = Math.max(30000, maxSec * 2000);
  const timer = setTimeout(() => {
    if (job === session.analyzeSeq) analyzerPool.cancel('analyze',
      `Worker 分析超时（>${WORKER_TIMEOUT / 1000}秒）。请尝试：减少maxSec、降低采样率、或使用FFT算法。`);
  }, WORKER_TIMEOUT);
  const run = (type, p, tr, onProgress) => analyzerPool.run(type, p, tr, {
    group: 'analyze',
    onProgress: msg => { if (job === session.analyzeSeq) onProgress?.(msg); }
  });

  try {
    setStatus('Worker：准备分析…', 20);
    await analyzerPool.calibrate(); alive();
    const prep = await run('prep', { chs, sr: srcSr, opts: o }, chs.map(c => c.buffer)); alive();
    if (o.algo === 'bp') return await analyzeBasicPitch(prep, opts, srcSr, maxSec, run, alive, t0);
    const F = prep.frameCount, hop = o.hopSize, fs = o.frameSize, sr = o.targetSr, nSamples = prep.samples.length;

    // 估算耗时 → 决定拆几块。只有"有声帧"才会跑检测器；早停后 YIN 平均只算满负荷的一部分（保守取 0.2）
    let voiced = 0; for (let i = 0; i < F; i++) if (prep.rms[i] >= prep.thr) voiced++;
    const maxTau = Math.min(fs >> 1, Math.ceil(sr / o.minFreq));
    const work = o.algo === 'yin' ? voiced * (fs - maxTau) * maxTau * 0.2 : voiced * fs * 48;
    const estMs = work / Math.max(1e4, analyzerPool.macsPerMs);
    // 每块至少约 120ms 的估算工作量，否则线程唤醒与数据拷贝的固定成本会吃掉并行收益
    // 内联模式没有并行收益，但把任务切碎能让界面在块与块之间刷新
    const cap = analyzerPool.size * 2;
    const nChunks = clamp(Math.round(estMs / 120), 1, Math.max(1, Math.min(cap, F >> 7)));
    const per = Math.ceil(F / nChunks);

    const midi = new Int16Array(F), conf = new Float32Array(F);
    const done = new Float64Array(nChunks);
    let chordDone = 0, chordTotal = 1;
    const report = () => {
      let d = 0; for (let i = 0; i < nChunks; i++) d += done[i];
      const p = Math.min(1, d / Math.max(1, F));
      setStatus(`${'Worker ' + analyzerPool.size + ' 线程'} 分析中… ${Math.round(100 * p)}%`, 20 + 35 * p + 15 * (chordDone / chordTotal));
    };
    const base = { frameSize: fs, hop, sr, algo: o.algo, minFreq: o.minFreq, maxFreq: o.maxFreq, yinThr: o.yinThr,
                   thr: prep.thr };
    const tp = performance.now();
    const jobs = [];
    for (let c = 0; c < nChunks; c++) {
      const f0 = c * per, f1 = Math.min(F, f0 + per); if (f1 <= f0) continue;
      const samples = prep.samples.slice(f0 * hop, (f1 - 1) * hop + fs), rms = prep.rms.slice(f0, f1);
      jobs.push(run('pitch', Object.assign({}, base, { nF: f1 - f0, samples, rms }), [samples.buffer, rms.buffer],
        (m) => { done[c] = m.done; report(); }).then(r => { midi.set(r.midi, f0); conf.set(r.conf, f0); return r.ms; }));
    }
    let chordJob = Promise.resolve({ chords: [] });
    if (opts.chordEnabled) {
      chordJob = run('chord', { samples: prep.samples, sr, fftSize: opts.chordFftSize || 2048, hop, peaks: opts.chordPeaks || 6,
        conf: opts.chordConfidence || 0.55, maxSec }, [prep.samples.buffer],
        (m) => { chordDone = m.done; chordTotal = Math.max(1, m.total); report(); });
    }
    const [msList, { chords }] = await Promise.all([Promise.all(jobs), chordJob]); alive();
    analyzerPool.adapt(msList.reduce((a, b) => a + b, 0), performance.now() - tp, jobs.length);

    setStatus('Worker：合并音符…', 70);
    const { seq } = await run('post', { midi, conf, rms: prep.rms, thr: prep.thr, rmsMax: prep.rmsMax, hop, sr, frameSize: fs, smoothWin: o.smoothWin },
      [midi.buffer, conf.buffer, prep.rms.buffer]);
    alive();
    const meta = {
      durationSec: Number((nSamples / sr).toFixed(3)), sampleRate: sr, sourceSampleRate: srcSr,
      frameSize: fs, hopSize: hop, algo: o.algo, minFreq: o.minFreq, maxFreq: o.maxFreq,
      rmsMedian: Number(prep.rmsMed.toFixed(6)), rmsThreshold: Number(prep.thr.toFixed(6)),
      notes: seq.length, chords: chords.length, workers: Math.min(analyzerPool.size, jobs.length), chunks: jobs.length,
      ms: Math.round(performance.now() - t0)
    };
    return { seq, chords, meta };
  } finally { clearTimeout(timer); }
}

export { analyzeInWorker, cancelAnalysis, setAnalyzeBusy };
