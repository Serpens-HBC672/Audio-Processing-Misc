import { analyzerPool } from '../analysis/pool.js';
import { clamp } from '../ui/common.js';

// lamejs is loaded via non-module script (window.lamejs)
const lamejs = window.lamejs;

const LAME_URL = document.getElementById('lamejs-script')?.src;

// 导出编码：优先放进 Worker，失败（如 lamejs 被拦截）回退主线程同步实现
function _chCopies(ab) { const a = []; for (let c = 0; c < ab.numberOfChannels; c++) a.push(ab.getChannelData(c).slice()); return a; }
async function wavEncodeAsync(ab) {
  try {
    await analyzerPool.calibrate();
    const chs = _chCopies(ab);
    const r = await analyzerPool.run('wav', { chs, sr: ab.sampleRate }, chs.map(c => c.buffer), { group: 'export' });
    return new Blob([r.buffer], { type: 'audio/wav' });
  } catch (e) { console.warn('[WAV Worker 失败，回退主线程]', e); return wavEncodeFromBuffer(ab); }
}
async function mp3EncodeAsync(ab, kbps, onProgress) {
  kbps = kbps || 128; onProgress = onProgress || function () {};
  try {
    await analyzerPool.calibrate();
    const chs = _chCopies(ab);
    const r = await analyzerPool.run('mp3', { chs, sr: ab.sampleRate, kbps, lameUrl: LAME_URL }, chs.map(c => c.buffer),
      { group: 'export', onProgress: p => onProgress(p.done / Math.max(1, p.total)) });
    return new Blob([r.buffer], { type: 'audio/mpeg' });
  } catch (e) { console.warn('[MP3 Worker 失败，回退主线程]', e); return mp3EncodeFromAudioBuffer(ab, kbps, onProgress); }
}

// ---------- WAV/MP3 encode ----------
function wavEncodeFromBuffer(audioBuffer) {
  const numCh = audioBuffer.numberOfChannels;
  const sr = audioBuffer.sampleRate;
  const length = audioBuffer.length;
  const inter = new Float32Array(length * numCh);
  for (let ch=0; ch<numCh; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i=0; i<length; i++) inter[i*numCh + ch] = data[i];
  }

  const bytesPerSample = 2;
  const blockAlign = numCh * bytesPerSample;
  const buffer = new ArrayBuffer(44 + inter.length * bytesPerSample);
  const view = new DataView(buffer);
  let offset = 0;
  const writeStr = (s) => { for (let i=0;i<s.length;i++) view.setUint8(offset++, s.charCodeAt(i)); };
  const writeU32 = (v) => { view.setUint32(offset, v, true); offset += 4; };
  const writeU16 = (v) => { view.setUint16(offset, v, true); offset += 2; };

  writeStr('RIFF');
  writeU32(36 + inter.length * bytesPerSample);
  writeStr('WAVE');
  writeStr('fmt ');
  writeU32(16);
  writeU16(1);
  writeU16(numCh);
  writeU32(sr);
  writeU32(sr * blockAlign);
  writeU16(blockAlign);
  writeU16(16);
  writeStr('data');
  writeU32(inter.length * bytesPerSample);

  for (let i=0;i<inter.length;i++) {
    let s = clamp(inter[i], -1, 1);
    const int16 = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7FFF);
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

async function mp3EncodeFromAudioBuffer(audioBuffer, kbps=128, onProgress=()=>{}) {
  if (!lamejs || !lamejs.Mp3Encoder) {
    throw new Error('MP3 编码器 lamejs 未加载（可能被浏览器/网络阻止），请先下载 WAV 或检查网络。');
  }
  const Mp3Encoder = lamejs.Mp3Encoder;
  const sr = audioBuffer.sampleRate;
  const ch0 = audioBuffer.getChannelData(0);
  let mono;
  if (audioBuffer.numberOfChannels === 1) mono = ch0;
  else {
    const ch1 = audioBuffer.getChannelData(1);
    mono = new Float32Array(audioBuffer.length);
    for (let i=0;i<mono.length;i++) mono[i] = 0.5*(ch0[i]+ch1[i]);
  }

  const enc = new Mp3Encoder(1, sr, kbps);
  const samplesPerFrame = 1152;
  const mp3Data = [];
  const total = mono.length;
  const pcm = new Int16Array(samplesPerFrame);
  let i = 0;
  while (i < total) {
    const end = Math.min(i + samplesPerFrame, total);
    const frameLen = end - i;
    for (let j=0;j<frameLen;j++) {
      const s = clamp(mono[i + j], -1, 1);
      pcm[j] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7FFF);
    }
    const buf = enc.encodeBuffer(pcm.subarray(0, frameLen));
    if (buf.length) mp3Data.push(new Uint8Array(buf));
    i += frameLen;
    onProgress(i / total);
    // yield to keep UI responsive
    if ((i / samplesPerFrame) % 40 === 0) await new Promise(r => setTimeout(r, 0));
  }
  const endBuf = enc.flush();
  if (endBuf.length) mp3Data.push(new Uint8Array(endBuf));
  return new Blob(mp3Data, { type: 'audio/mpeg' });
}

export { mp3EncodeAsync, wavEncodeAsync };
