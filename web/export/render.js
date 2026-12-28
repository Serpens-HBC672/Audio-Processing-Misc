import { sequenceEnd } from '../audio/duration.js';
import { ensurePianoBank, triggerFastSynth, triggerSynth } from '../audio/voices.js';
import { mp3EncodeAsync, wavEncodeAsync } from './audio.js';
import { refreshSeqExportLinks } from '../io/downloads.js';
import { session } from '../session.js';
import { $, setStatus } from '../ui/common.js';

// ---------- Offline render using sample/synth engine ----------
async function renderSequenceOffline(seq, targetSampleRate = 44100, current = () => true, movie = null) {
  if (!current()) return null;
  if (!seq?.length) throw new Error('没有音符可渲染');

  // Only an explicitly selected synth may use the lightweight voice.
  const NOTE_HARD_LIMIT = 12000;
  const FAST_NOTE_LIMIT = 8500;
  const instrument=movie?.instrument ?? $('selInstrument').value;
  const sp=instrument==='sample' ? await ensurePianoBank() : null;
  if (!current()) return null;
  const fastMode = !movie && !sp && seq.length >= FAST_NOTE_LIMIT;
  const tooMany = fastMode && seq.length >= NOTE_HARD_LIMIT;

  const renderSr = tooMany ? 24000 : (fastMode ? 32000 : targetSampleRate);

  const duration = Math.max(1.0, sequenceEnd(seq) + 1.2);
  const length = movie?.samples ?? Math.ceil(duration * renderSr);

  setStatus(`离线渲染准备…（${seq.length} 音符，sr=${renderSr}${fastMode ? '，快速模式' : ''}）`, 78);

  const offline = new OfflineAudioContext(2, length, renderSr);
  const mg = offline.createGain();
  mg.gain.value = 0.95;
  const comp = offline.createDynamicsCompressor();
  comp.threshold.value = -12;
  comp.knee.value = 18;
  comp.ratio.value = 8;
  comp.attack.value = 0.003;
  comp.release.value = 0.18;
  mg.connect(comp);
  comp.connect(offline.destination);

  // Schedule in small windows. Suspending the same graph keeps release,
  // compressor and room state continuous across each scheduling boundary.
  const notes=seq.slice().sort((a,b)=>a.start-b.start);
  const shift=movie?.shift ?? 0;
  const windowSize=typeof offline.suspend==='function' ? 3 : Infinity;
  let i=0, rendering;
  for (let until=windowSize; ; until+=windowSize) {
    if (!current()) {
      if (rendering) { mg.disconnect(); await offline.resume(); }
      return null;
    }
    while (i<notes.length && notes[i].start+shift<until) {
      const {midi,start,dur,vel=.8}=notes[i++];
      const when=start+shift;
      if (fastMode) triggerFastSynth(offline,mg,midi,when,dur,vel);
      else if (sp) {
        if (!sp.trigger(offline,mg,midi,when,dur,vel,true)) throw Error('钢琴采样已释放，请重试');
      } else triggerSynth(offline,mg,midi,when,dur,vel,true);
    }
    const pause=i<notes.length ? offline.suspend(until-.05) : null;
    if (!rendering) rendering=offline.startRendering();
    else await offline.resume();
    if (!pause) break;
    await Promise.race([pause,rendering]);
    if (offline.state==='closed') break;
    if (current()) setStatus('正在渲染钢琴音轨… '+Math.floor(100*until*renderSr/length)+'%',null);
  }
  const rendered=await rendering;
  return current() ? rendered : null;
}

// ---------- Render + downloads ----------
async function doRenderAndExport(current) {
  setStatus('离线渲染开始…', 75);
  const rendered = await renderSequenceOffline(session.noteSeq, 44100, current);
  if (!current()) return;

  setStatus('导出 WAV…', 86);
  const wavBlob = await wavEncodeAsync(rendered);
  if (!current()) return;
  session.lastRenderedWavUrl = URL.createObjectURL(wavBlob);
  $('downloadWav').href = session.lastRenderedWavUrl;
  $('downloadWav').classList.remove('opacity-50','pointer-events-none');

  // MP3 (optional)
  try {
    setStatus('导出 MP3…（编码中，可能较慢）', 90);
    const mp3Blob = await mp3EncodeAsync(rendered, 128, (t)=>{
      if (current()) $('progress').style.width = `${90 + 10*t}%`;
    });
    if (!current()) return;
    session.lastRenderedMp3Url = URL.createObjectURL(mp3Blob);
    $('downloadMp3').href = session.lastRenderedMp3Url;
    $('downloadMp3').classList.remove('opacity-50','pointer-events-none');
  } catch (e) {
    if (!current()) return;
    // keep WAV available
    $('downloadMp3').classList.add('opacity-50','pointer-events-none');
    $('downloadMp3').href = '#';
    setStatus('MP3 编码失败（已保留 WAV）：' + (e?.message || e), 92);
  }

  refreshSeqExportLinks({ preserveScore:true });
  $('audioPiano').src = session.lastRenderedWavUrl;
  // if MP3 failed, status was already set; don't overwrite with a misleading message
  const mp3Ok = !!session.lastRenderedMp3Url;
  setStatus(mp3Ok ? '完成：已生成 WAV/MP3，并可导出 MIDI/MusicXML' : '完成：已生成 WAV（MP3 编码失败），并可导出 MIDI/MusicXML', 100);
}

export { doRenderAndExport, renderSequenceOffline };
