import { pianoRelease } from '../audio/duration.js';
import { audioHost, ensureGestureUnlocked, showGestureGate } from '../audio/host.js';
import { stopSequencePlayback } from '../audio/playback.js';
import { ensurePianoBank, triggerPianoVoice } from '../audio/voices.js';
import { contactFx, drawRoll, fall } from './roll.js';
import { $, midiToName, setStatus } from '../ui/common.js';

// ---------- SVG Piano ----------
const pianoSvg = $('pianoSvg');
const keyRects = []; // {midi, x,y,w,h,isBlack}
const keyElementsByMidi = new Map();
const liveKeys = new Map();

function pcColorForMidi(midi, hand) {
  return PianoImpact.color(midi,hand,$('pianoPalette')?.value||'spectrum');
}

function hexToRgb(hex) {
  const h = String(hex || '').replace('#', '').trim();
  const r = parseInt(h.slice(0,2), 16) || 0;
  const g = parseInt(h.slice(2,4), 16) || 0;
  const b = parseInt(h.slice(4,6), 16) || 0;
  return { r, g, b };
}

// SVG keeps pointer capture and hit testing; Canvas owns every visible pixel.
function buildPiano() {
  for (const k of PianoRoll.keys.values()) {
    const rect = document.createElementNS('http://www.w3.org/2000/svg','rect');
    rect.setAttribute('x',k.x);
    rect.setAttribute('y',k.y);
    rect.setAttribute('width',k.w);
    rect.setAttribute('height',k.h);
    rect.dataset.midi = String(k.midi);
    rect.setAttribute('fill','transparent');
    pianoSvg.appendChild(rect);
    keyRects.push(k);
    keyElementsByMidi.set(k.midi,rect);
  }
  drawRoll();
}

function setKeyPressed(midi, pressed, hand) {
  if (pressed) liveKeys.set(midi,pcColorForMidi(midi,hand));
  else liveKeys.delete(midi);
  if (!fall.running) drawRoll();
}

function setLiveNote(midi) {
  $('liveNote').textContent = (midi == null) ? '—' : `${midiToName(midi)} (MIDI ${midi})`;
}

function svgPointFromClient(svg, clientX, clientY) {
  const pt = svg.createSVGPoint();
  pt.x = clientX; pt.y = clientY;
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: 0, y: 0 };
  const inv = ctm.inverse();
  const sp = pt.matrixTransform(inv);
  return { x: sp.x, y: sp.y };
}

function hitTestKey(x, y) {
  for (const k of keyRects.filter(k => k.isBlack)) {
    if (x >= k.x && x <= k.x + k.w && y >= k.y && y <= k.y + k.h) return k.midi;
  }
  for (const k of keyRects.filter(k => !k.isBlack)) {
    if (x >= k.x && x <= k.x + k.w && y >= k.y && y <= k.y + k.h) return k.midi;
  }
  return null;
}

// Scene draws sequence holds on the audio clock. Only manual contacts live here.
const pointerToVoice = new Map();
const pendingPresses = new Map();
const sustainDown = new Set();

function refreshKey(midi) {
  const pressed = sustainDown.has(midi) ||
    Array.from(pointerToVoice.values()).some(p => p.midi === midi);
  setKeyPressed(midi, pressed);
}

function noteOn(pointerId, midi, vel = .9) {
  const ctx = audioHost.ctx;
  if (!audioHost.isReady || ctx?.state !== 'running') return;
  noteOff(pointerId, true);
  const voice = triggerPianoVoice(ctx, audioHost.master, midi, ctx.currentTime, Infinity, vel);
  if (!voice) return;
  voice.interactive = true;
  audioHost.track(voice);
  pointerToVoice.set(pointerId, { midi, voice });
  setLiveNote(midi);
  refreshKey(midi);
  contactFx({midi,vel});
  return voice;
}

function noteOff(pointerId, force = false, expected = null) {
  const press = pointerToVoice.get(pointerId);
  if (!press || (expected && press.voice !== expected)) return;
  pointerToVoice.delete(pointerId);
  const { midi, voice } = press;
  voice.sustained = !force && $('chkSustain').checked;
  if (voice.sustained) sustainDown.add(midi);
  audioHost.release(voice, force ? .06 : pianoRelease(midi, voice.sustained));
  refreshKey(midi);
  setLiveNote(pointerToVoice.values().next().value?.midi ?? null);
}

function panic() {
  pendingPresses.clear();
  stopSequencePlayback(true);
  for (const pid of pointerToVoice.keys()) noteOff(pid, true);
  for (const midi of sustainDown) setKeyPressed(midi, false);
  sustainDown.clear();
  audioHost.stopAllVoices(true);
  setLiveNote(null);
}

function attachPianoEvents() {
  pianoSvg.addEventListener('pointerdown', async (e) => {
    e.preventDefault();
    const id = e.pointerId;
    // 1) 同步捕获指针：此刻指针必然处于活动状态。旧写法在 await（解锁音频）之后才捕获，
    //    触摸/笔的指针此时往往已抬起 → NotFoundError（未处理的 Promise 拒绝）。失败也不影响弹奏。
    try { pianoSvg.setPointerCapture(id); } catch (_) { }
    // 2) 记录等待期间指针是否已抬起，避免 pointerup 早于 noteOn 导致“音卡住不停”
    const press = { released: false };
    pendingPresses.set(id, press);
    try {
      const ok = await ensureGestureUnlocked();
      if (ok && $('selInstrument').value==='sample') await ensurePianoBank();
      if (pendingPresses.get(id) !== press || document.hidden) return;
      if (!ok) { showGestureGate(); return; }
      const { x, y } = svgPointFromClient(pianoSvg, e.clientX, e.clientY);
      const midi = hitTestKey(x, y);
      if (midi != null) {
        const voice = noteOn(id, midi, .95);
        if (voice && press.released) setTimeout(() => noteOff(id, false, voice), 160); // 解锁期间已抬起：给一个短促的音即可
      }
    } catch (err) {
      console.warn('[钢琴发声失败]', err);
      setStatus('钢琴无法发声：' + (err?.message || err), null);
    } finally {
      if (pendingPresses.get(id) === press) pendingPresses.delete(id);
    }
  }, { passive: false });

  pianoSvg.addEventListener('pointermove', (e) => {
    if (!pointerToVoice.has(e.pointerId)) return;
    const { x, y } = svgPointFromClient(pianoSvg, e.clientX, e.clientY);
    const midi = hitTestKey(x, y);
    if (midi == null) return;
    const cur = pointerToVoice.get(e.pointerId)?.midi;
    if (cur !== midi) {
      noteOff(e.pointerId, true);
      noteOn(e.pointerId, midi, 0.9);
    }
  });

  const up = (e) => {
    const pending = pendingPresses.get(e.pointerId);
    if (pending) pending.released = true;
    noteOff(e.pointerId);
  };
  pianoSvg.addEventListener('pointerup', up);
  pianoSvg.addEventListener('pointercancel', up);
  pianoSvg.addEventListener('lostpointercapture', up);
}

// Sustain toggle fix: when turned off, immediately release any sustained-highlight keys

function bindPedal() {
  $('chkSustain').addEventListener('change', () => {
    if (!$('chkSustain').checked) {
      for (const midi of sustainDown) {
        sustainDown.delete(midi);
        refreshKey(midi);
      }
      for (const voice of audioHost.activeVoices) {
        if (voice.sustained) audioHost.release(voice, .06);
      }
    }
  });
}

export { attachPianoEvents, bindPedal, buildPiano, hexToRgb, keyElementsByMidi, liveKeys, noteOff, noteOn, panic, pcColorForMidi };
