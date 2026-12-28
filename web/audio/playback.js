import { sequenceEnd } from './duration.js';
import { audioHost, ensureGestureUnlocked, showGestureGate } from './host.js';
import { ensurePianoBank, triggerFastSynth, triggerPianoVoice } from './voices.js';
import { startFallAnimation, stopFallAnimation } from '../piano/roll.js';
import { $, setStatus } from '../ui/common.js';

// ---------- Playback result (lookahead scheduler; fixes "only first note audible") ----------

const playback = {
  generation: 0,
  resuming: false,
  active: false,
  timer: null,
  seq: [],
  idx: 0,
  startAt: 0,
  lastEnd: 0,
  lookAhead: 0.28,   // seconds
  tickMs: 25,
  fastMode: false,
  fullVoiceBudget: 64, // count scheduled attacks and release tails, not just held keys
  polyCap: 14, // max notes in the same tiny time bucket (prevents CPU dropouts on dense MIDI)
};

function stopSequencePlayback(immediate = true) {
  ++playback.generation;
  playback.resuming = false;
  clearInterval(playback.timer);
  playback.timer = null;
  playback.active = false;
  playback.seq = [];
  playback.idx = 0;
  playback.fastMode = false;
  audioHost.stopAllVoices(immediate, true);
  try { stopFallAnimation(); } catch (error) { console.warn('[下落动画清理]', error); }
}

function preparePlaybackSeq(seq) {
  const sorted = (seq || []).slice().sort((a,b)=>a.start-b.start || a.midi-b.midi);
  if (!sorted.length) return { seq: [], stats: { density: 0, buckets: 0, kept: 0, dropped: 0 } };

  // Bucket notes into tiny time windows and cap polyphony per bucket.
  // This prevents huge simultaneous-note bursts (dense MIDI) from killing audio.
  const bucketMs = 10; // 10ms bucket
  const buckets = new Map(); // key -> array of notes
  let dropped = 0;

  for (const n of sorted) {
    const key = Math.round((n.start * 1000) / bucketMs);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(n);
  }

  const out = [];
  for (const arr of buckets.values()) {
    if (arr.length <= playback.polyCap) {
      out.push(...arr);
    } else {
      // keep loudest notes to preserve musical intent
      arr.sort((a,b)=>(b.vel??0.8)-(a.vel??0.8) || (b.midi-a.midi));
      out.push(...arr.slice(0, playback.polyCap));
      dropped += (arr.length - playback.polyCap);
    }
  }

  out.sort((a,b)=>a.start-b.start || a.midi-b.midi);
  const duration = sequenceEnd(out);
  const density = out.length / Math.max(1e-6, duration);
  return { seq: out, stats: { density, buckets: buckets.size, kept: out.length, dropped } };
}

function playbackTick(ctx) {
  if (!playback.active) return;
  if (document.hidden || !ctx || ctx !== audioHost.ctx || !audioHost.master || ctx.state === 'closed') {
    stopSequencePlayback(true);
    return;
  }
  if (ctx.state !== 'running') {
    if (playback.resuming) return;
    const generation = playback.generation;
    playback.resuming = true;
    ctx.resume().catch(() => {
      if (generation === playback.generation) {
        stopSequencePlayback(true);
        showGestureGate();
      }
    }).finally(() => {
      if (generation === playback.generation) playback.resuming = false;
    });
    return;
  }
  const now = ctx.currentTime;
  const ahead = now + playback.lookAhead;
  while (playback.idx < playback.seq.length) {
    const n = playback.seq[playback.idx];
    const onset = playback.startAt + n.start;
    if (onset > ahead) break;
    playback.idx++;
    const end = onset + Math.max(.03, n.dur);
    if (end <= now) continue;
    const when = Math.max(onset, now), dur = end - when;
    const vel = n.vel ?? .8;
    // Protect the busy passage only. Leave room for a full chord before
    // switching back, so a single ending voice cannot flip the timbre.
    const load = audioHost.activeVoices.size;
    if (load >= playback.fullVoiceBudget) playback.fastMode = true;
    else if (load <= playback.fullVoiceBudget - playback.polyCap) playback.fastMode = false;
    const voice = playback.fastMode && $('selInstrument')?.value!=='sample'
      ? triggerFastSynth(ctx, audioHost.master, n.midi, when, dur, vel)
      : triggerPianoVoice(ctx, audioHost.master, n.midi, when, dur, vel, true);
    if (voice) audioHost.track(voice);
  }

  if (playback.idx >= playback.seq.length && now > playback.lastEnd + 0.35) {
    stopSequencePlayback(false);
  }
}

async function playSequence(seq) {
  const generation = ++playback.generation;
  const ok = await ensureGestureUnlocked();
  if (generation !== playback.generation || document.hidden) return;
  if (!ok) {
    showGestureGate();
    setStatus('需要用户手势解锁音频：请点击“解锁音频/启用音频”后再播放', null);
    return;
  }
  const ctx = audioHost.ensure();
  if (!ctx || ctx.state !== 'running') {
    showGestureGate();
    setStatus('AudioContext 未运行（可能被系统暂停）。请再次点击“启用音频”。', null);
    return;
  }

  if ($('selInstrument')?.value==='sample') {
    try { await ensurePianoBank(); }
    catch (e) { setStatus('钢琴采样不可用，请重试或选择合成器：'+e.message,null); return; }
    if (generation!==playback.generation || document.hidden) return;
  }
  // stop previous playback + highlights
  stopSequencePlayback(true);

  // Auto-scroll to the piano stage so users can see falling notes before sound starts.
  try {
    $('pianoSection')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
  } catch (e) {}

  // Preprocess dense sequences for smooth playback
  const prep = preparePlaybackSeq(seq || []);
  const prepared = prep.seq;
  if (!prepared.length) return;

  playback.seq = prepared;
  playback.idx = 0;

  // Visual lead time: notes fall first, then hit the keys and sound.
  const lead = PianoRoll.lead;
  const origin = ctx.currentTime;
  const first = seq.reduce((t,n)=>Math.min(t,n.start),Infinity);
  playback.startAt = origin + PianoRoll.intro + lead - first;

  // Polyphony caps protect audio only. Keep every visual event, including long holds.
  startFallAnimation(seq, origin);
  playback.lastEnd = playback.startAt + sequenceEnd(seq) + .9;
  playback.active = true;

  const capped = prep.stats.dropped ? '（已限制同刻复音）' : '';
  setStatus(`预览开始：音符将下落约 ${lead.toFixed(1)}s 后触键发声${capped}`, null);

  playback.timer = setInterval(() => playbackTick(ctx), playback.tickMs);
  playbackTick(ctx);
}

export { playSequence, playback, playbackTick, preparePlaybackSeq, stopSequencePlayback };
