import { sequenceEnd } from '../audio/duration.js';
import { audioHost, ensureGestureUnlocked, showGestureGate } from '../audio/host.js';
import { playSequence, preparePlaybackSeq, stopSequencePlayback } from '../audio/playback.js';
import { SamplePiano } from '../audio/sampler.js';
import { pushHistory } from '../editor/history.js';
import { renderSequenceOffline } from '../export/render.js';
import { refreshSeqExportLinks } from '../io/downloads.js';
import { panic } from '../piano/keyboard.js';
import { effectEnabled, requestRoll, rollCard } from '../piano/roll.js';
import { triggerDownloadBlob } from '../score/images.js';
import { session } from '../session.js';
import { $, setStatus } from './common.js';

function bindPlayerControls() {
  // A throttled scheduler must never replay a backlog after the tab returns.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) panic();
  });
  // ---------- Controls wiring ----------
  for (const field of ['pieceTitle','pieceComposer']) {
    $(field).addEventListener('input', () => {
      session.scoreTitle = $('pieceTitle').value.trim() || 'Untitled';
      session.scoreComposer = $('pieceComposer').value.trim();
      refreshSeqExportLinks();
    });
    $(field).addEventListener('change', () => {
      if(session.noteSeq?.length)pushHistory('更新乐谱署名');
    });
  }

  PianoStudio.movie({ notes:()=>session.noteSeq, effects:effectEnabled, card:rollCard, save:triggerDownloadBlob,
    renderAudio:(data,signal)=>{
      const first=data.notes.reduce((min,n)=>Math.min(min,n.start),Infinity);
      const shift=PianoRoll.intro+PianoRoll.lead-first;
      const duration=sequenceEnd(data.notes)+shift+.68;
      if (data.notes.length>30000 || duration>602.521 || !Number.isFinite(duration)) throw Error('视频最长 10 分钟，最多 30000 个音符');
      const frames=Math.ceil(duration*data.fps);
      return renderSequenceOffline(preparePlaybackSeq(data.notes).seq,44100,()=>!signal.aborted,
        {instrument:data.instrument,shift,samples:Math.round(frames*44100/data.fps)});
    }
  });
  $('chkLabels').addEventListener('change', requestRoll);
  $('thr').addEventListener('input', () => $('thrLabel').textContent = Number($('thr').value).toFixed(2));
  $('smooth').addEventListener('input', () => $('smoothLabel').textContent = String($('smooth').value));

  $('btnUnlock').addEventListener('click', async () => {
    if (await ensureGestureUnlocked()) setStatus('音频已解锁（iOS 兼容模式）', null);
    else setStatus('音频未能解锁，请重试。', null);
  });
  $('btnUnlockSkip').addEventListener('click', () => {
    $('gestureGate').classList.remove('show');
  });

  $('btnAudioEnable').addEventListener('click', async () => {
    const ok = await ensureGestureUnlocked();
    if (ok) setStatus('音频已启用（可交互发声）', null);
    else { showGestureGate(); setStatus('需要用户手势以启用音频（请点击解锁）', null); }
  });

  $('btnDisposeAudio').addEventListener('click', async () => {
    await audioHost.dispose();
    setStatus('已释放 AudioContext 与采样缓存（可重新启用）', null);
  });

  $('selInstrument').addEventListener('change',()=>{
    stopSequencePlayback(true);
    if ($('selInstrument').value==='sample') $('btnLoadSamples').click();
  });
  $('btnLoadSamples').addEventListener('click', async () => {
    try {
      if (!await ensureGestureUnlocked()) { showGestureGate(); return; }
      if (!audioHost.samplePiano) audioHost.samplePiano = new SamplePiano(audioHost.ctx);
      if (audioHost.samplePiano.loaded) {
        setStatus('采样已加载（无需重复）', null);
        return;
      }
      const piano = audioHost.samplePiano;
      if (piano.loading) return; // The active load owns progress and completion.
      setStatus('加载钢琴采样中…（首次较慢）', 5);
      await piano.load(p => {
        if (piano === audioHost.samplePiano) setStatus(`加载钢琴采样… ${Math.round(p*100)}%`, 5 + 25*p);
      });
      if (piano === audioHost.samplePiano && piano.loaded) setStatus('采样加载完成：真实钢琴音色可用', 30);
    } catch (e) {
      if (e?.name !== 'AbortError') setStatus('采样加载失败：' + (e?.message || e), null);
    }
  });

  $('btnPanic').addEventListener('click', async () => {
    panic();
    setStatus('已执行 Panic：全部音符松开', null);
  });

  $('btnStopPlayback').addEventListener('click', () => {
    stopSequencePlayback(true);
    setStatus('已停止播放', null);
  });

  $('btnDemo').addEventListener('click', async () => {
    const base = 60;
    const scale = [0,2,4,5,7,9,11,12];
    const seq = [];
    let t = 0;
    for (let i=0;i<scale.length;i++) { seq.push({ midi: base + scale[i], start: t, dur: 0.28, vel: 0.85 }); t += 0.28; }
    await playSequence(seq);
  });
}

export { bindPlayerControls };
