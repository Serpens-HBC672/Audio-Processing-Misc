import { audioHost } from '../audio/host.js';
import { initWaveSurfer, startSpectrum } from '../audio/waveform.js';
import { pushHistory } from '../editor/history.js';
import { session } from '../session.js';
import { $, setStatus } from '../ui/common.js';
import { updateActionButtons } from '../ui/results.js';

// ---------- File type guard (prevent MP3/MIDI misupload) ----------
const detectFileKind = window.pianoFileKind;
const isMediaKind = k => ['mp3','wav','mp4','webm','ogg','flac'].includes(k);

// Inspect ISO-BMFF box headers without reading the (possibly large) video payload.
// null means inconclusive (fragments, malformed index, unusual structure); always let the native decoder try.
async function mp4HasAudio(file) {
  let budget=160, complete=true;
  async function scan(start,end,path) {
    let found=false;
    for(let p=start;p<end;) {
      if (end-p<8 || --budget<0) {complete=false;break;}
      const u=new Uint8Array(await file.slice(p,Math.min(end,p+24)).arrayBuffer());
      const v=new DataView(u.buffer,u.byteOffset,u.byteLength);
      let size=v.getUint32(0), head=8;
      const type=String.fromCharCode(...u.subarray(4,8));
      if (size===1) {if(u.length<16){complete=false;break;}size=v.getUint32(8)*4294967296+v.getUint32(12);head=16;}
      if (!size) size=end-p;
      if (!Number.isSafeInteger(size)||size<head||size>end-p){complete=false;break;}
      if(type===path[0]) {
        if(path.length>1) {
          const child=await scan(p+head,p+size,path.slice(1));
          if(child===true)return true;
          if(child===false)found=true;
        } else {
          if(size<head+12){complete=false;break;}
          const field=await file.slice(p+head+8,p+head+12).text();
          if(field==='soun')return true;
          found=true;
        }
      }
      p+=size;
    }
    return found ? false : null;
  }
  try {const result=await scan(0,file.size,['moov','trak','mdia','hdlr']);return complete?result:null;}
  catch {return null;}
}

function rejectFileSelection(inputEl, metaEl, reasonText) {
  try { inputEl.value = ''; } catch (e) {}
  if (metaEl) { metaEl.dataset.state = 'error'; metaEl.textContent = reasonText; }
  setStatus(reasonText, 0);
}

// ---------- Decode ----------

async function decodeSelectedFile(file, kind, current) {
  const checkLoad = () => { if (!current()) throw new Error('已切换到另一音频'); };
  setStatus('读取文件中…', 2);
  const MAX_FILE_SIZE = 200 * 1024 * 1024;
  if (!file.size || file.size > MAX_FILE_SIZE) throw new Error('请选择大于 0 字节且不超过 200 MiB 的文件；较大视频可先单独导出音轨。');
  if (kind==='mp4' && (await mp4HasAudio(file))===false) throw new Error('该 MP4/M4A 只有视频或其他轨道，没有音轨可转写。请选带声音的文件。');
  checkLoad();
  const audioBytes = await file.arrayBuffer();
  checkLoad();
  setStatus('解码音频 → PCM…', 10);

  // Use AudioContext for decoding (iOS more reliable after gesture, but can try regardless)
  audioHost.ensure();
  const ctx = audioHost.ctx;
  if (!ctx) throw new Error('无法创建 AudioContext');

  // decodeAudioData does not require playback permission. Request it only on Play.

  // ========== 解码超时保护 ==========
  const DECODE_TIMEOUT = 60000; // 60秒超时
  let deadline;
  const result = await Promise.race([
    new Promise((resolve, reject) => {
      const ab = audioBytes;
      if (!ab.byteLength) return reject(new Error('文件为空（0 字节），请重新选择。'));
      const fail = () => reject(new Error(kind==='mp4'||kind==='webm'
        ? '此设备无法读取该媒体的音轨：可能不支持其编码、文件损坏或没有音轨。可先导出 WAV 或 MP3 再导入。'
        : '无法解码此音频：文件可能损坏，或此设备不支持其编码。可转换成 WAV 或 MP3 再导入。'));
      // 新版浏览器的 decodeAudioData 既返回 Promise 又调用回调；不接住返回的 Promise 会变成“未处理的 Promise 拒绝”
      const pr = ctx.decodeAudioData(ab, resolve, fail);
      if (pr && typeof pr.catch === 'function') pr.catch(() => { });
    }),
    new Promise((_, reject) =>
      { deadline = setTimeout(() => reject(new Error('音频解码超时（60秒）。文件可能损坏或格式不支持。')), DECODE_TIMEOUT); }
    )
  ]).finally(() => clearTimeout(deadline));
  checkLoad();
  if (!result || result.length === 0) throw new Error('解码后音频为空');
  session.decodedBuffer = result;
  if (session.decodedBuffer.duration > 600) {
    console.warn(`音频时长较长（${session.decodedBuffer.duration.toFixed(1)}秒），分析可能需要较长时间`);
  }

  session.originalObjectUrl = URL.createObjectURL(file);
  const a = $('audioOriginal');
  a.preload = 'metadata';
  a.src = session.originalObjectUrl;
  try { a.load(); } catch (e) {
    console.warn('[音频元素加载警告]', e);
  }

  initWaveSurfer();
  // Reuse the decoded PCM; don't fetch and decode the same song again just for peaks.
  session.wavesurfer?.setDecodedBuffer(session.decodedBuffer);
  const dur = session.decodedBuffer.duration;
  setStatus(`解码完成：${dur.toFixed(2)} 秒，采样率 ${session.decodedBuffer.sampleRate} Hz`, 18);

  // attach media for spectrum view
  try {
    audioHost.attachMediaElementForSpectrum($('audioOriginal'));
    startSpectrum();
  } catch (e) {
    console.warn('[频谱分析启动警告]', e);
  }

  $('btnPlayOriginal').disabled = false;
  updateActionButtons();

  pushHistory('解码完成（空结果）');
  return session.decodedBuffer;
}

export { decodeSelectedFile, detectFileKind, isMediaKind, rejectFileSelection };
