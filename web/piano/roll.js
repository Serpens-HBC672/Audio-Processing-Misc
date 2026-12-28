import { audioHost } from '../audio/host.js';
import { redrawTimeline } from '../editor/timeline.js';
import { hexToRgb, keyElementsByMidi, liveKeys, pcColorForMidi } from './keyboard.js';
import { $, clamp } from '../ui/common.js';

// ---------- Shared piano roll ----------
const fall = {canvas:$('fallCanvas'), raf:0, running:false, seq:[], lastHint:-Infinity};
const scene = new PianoRoll.Scene(fall.canvas);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const coarsePointer = matchMedia('(pointer: coarse)');
const effectEnabled = () => !reduceMotion.matches && $('pianoEffects').checked;
const liveImpact = new PianoImpact.Impact();
let lastKeys = new Map();
function rollCard() {
  const clean=id=>$(id).value.replace(/[\u0000-\u001f\u007f]/g,' ').trim();
  return {style:$('rollStyle').value,title:clean('rollTitle'),artist:clean('rollArtist')};
}

function drawRoll(now=performance.now()) {
  const time = fall.running ? Math.max(0,audioHost.ctx.currentTime-fall.origin) : 0;
  const held = scene.draw(time,{effects:effectEnabled(), labels:$('chkLabels').checked, live:liveKeys, card:rollCard()});
  for (const p of lastKeys.keys()) {
    if (!held.has(p)) keyElementsByMidi.get(p)?.removeAttribute('class');
  }
  for (const p of held.keys()) {
    if (!lastKeys.has(p)) keyElementsByMidi.get(p)?.setAttribute('class',
      PianoRoll.keys.get(p).isBlack?'key-pressed-black':'key-pressed-white');
  }
  lastKeys = held;
  if (fall.running && now-fall.lastHint>=160) {
    fall.lastHint=now;
    $('fallHint').textContent = '预落 1.6 秒 · '+Math.max(0,time-PianoRoll.intro-PianoRoll.lead).toFixed(1)+' 秒';
  }
  return liveImpact.draw(scene.g,now/1000);
}
function animateRoll(now) {
  fall.raf=0;
  if (document.hidden) return;
  const step=1000/(coarsePointer.matches?45:60);
  if (now-fall.lastFrame>=step-.5) {
    fall.lastFrame=now;
    if (!drawRoll(now) && !fall.running) return;
  }
  fall.raf=requestAnimationFrame(animateRoll);
}
function requestRoll() {
  fall.lastFrame=-Infinity;
  if (!fall.raf) fall.raf=requestAnimationFrame(animateRoll);
}
function syncImpact() {
  liveImpact.enabled=effectEnabled();
  if (!liveImpact.enabled) liveImpact.reset();
  $('pianoEffects').disabled=reduceMotion.matches;
  $('motionHint').textContent=reduceMotion.matches?'系统已减少动效 · 预览和视频均关闭光效':'';
  requestRoll();
}
function contactFx(note) {
  if (!effectEnabled()||document.hidden) return;
  liveImpact.hit(PianoRoll.keys.get(note.midi),PianoRoll.rail,
    pcColorForMidi(note.midi,note.hand),note.vel,performance.now()/1000);
  requestRoll();
}
function updateRollEvents() {
  scene.setEvents(PianoRoll.eventsFor(fall.seq,$('pianoPalette').value));
  requestRoll();
}

function startFallAnimation(seq, origin) {
  // File previews may observe a new system preference before its change event.
  if ($('pianoEffects').disabled !== reduceMotion.matches) syncImpact();
  fall.running=true;
  fall.seq=seq;
  fall.origin=origin;
  fall.lastHint=-Infinity;
  updateRollEvents();
}
function stopFallAnimation() {
  fall.running=false;
  fall.seq=[];
  liveImpact.reset();
  updateRollEvents();
  drawRoll();
  $('fallHint').textContent='—';
}

function hexToRgba(hex, a) {
  const h = String(hex || '').replace('#', '');
  const {r,g,b}=hexToRgb(h);
  return `rgba(${r},${g},${b},${clamp(a, 0, 1)})`;
}

// Match the export aspect ratio. Bound the backing store on HiDPI displays.
function resizeRoll() {
  const px=fall.canvas.clientWidth*(window.devicePixelRatio||1);
  const w=px>1440?1920:px>1000?1280:960;
  if (w!==fall.canvas.width) {
    fall.canvas.width=w;
    fall.canvas.height=w*9/16;
    requestRoll();
  }
}

function bindRoll() {
  for (const id of ['rollStyle','rollTitle','rollArtist']) {
    $(id).addEventListener('input',requestRoll);
  }
  $('pianoEffects').addEventListener('change',syncImpact);
  reduceMotion.addEventListener?.('change',syncImpact);
  $('pianoPalette').addEventListener('change',()=>{liveImpact.reset();updateRollEvents();redrawTimeline();});
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden) liveImpact.reset();
    else requestRoll();
  });
  syncImpact();
  if (window.ResizeObserver) new ResizeObserver(resizeRoll).observe(fall.canvas);
  window.addEventListener('resize', resizeRoll);
  resizeRoll();
}

export { bindRoll, contactFx, drawRoll, effectEnabled, fall, hexToRgba, requestRoll, rollCard, scene, startFallAnimation, stopFallAnimation };
