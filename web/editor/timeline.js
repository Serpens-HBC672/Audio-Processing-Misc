import { history, pushHistory } from './history.js';
import { pcColorForMidi } from '../piano/keyboard.js';
import { hexToRgba } from '../piano/roll.js';
import { session } from '../session.js';
import { $, clamp, midiToName } from '../ui/common.js';
import { refreshResultPanels, updateActionButtons } from '../ui/results.js';

// ---------- Timeline editor (lightweight) ----------
const tl = {
  canvas: $('timelineCanvas'),
  ctx: null,
  zoom: 1,
  scrollX: 0,
  totalW: 0,
  selectedIndex: -1,
  drag: null,
  width: 0, height: 0,
  pxPerSecBase: 130,
  minMidi: 36,
  maxMidi: 84,
  _raf: 0,
};
tl.ctx = tl.canvas.getContext('2d');

function scheduleTimelineDraw() {
  if (tl._raf) return;
  tl._raf = requestAnimationFrame(() => {
    tl._raf = 0;
    redrawTimeline(false); // a resize or scroll must not overwrite an edit in progress
  });
}

function redrawTimeline(syncInspector = true) {
  if(syncInspector && !tl.drag)syncNoteInspector();
  const c = tl.canvas;
  const g = tl.ctx;
  // Keep editing and layout in CSS pixels. Only the drawing buffer scales with DPR.
  const w = c.clientWidth, h = c.clientHeight;
  if (!w || !h) return; // hidden tab: ResizeObserver will redraw when shown
  tl.width = w;
  tl.height = h;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const bw = Math.round(w*dpr), bh = Math.round(h*dpr);
  if (c.width !== bw) c.width = bw;
  if (c.height !== bh) c.height = bh;
  g.setTransform(bw/w, 0, 0, bh/h, 0, 0);
  g.clearRect(0,0,w,h);
  g.fillStyle = 'rgba(2,6,23,0.35)';
  g.fillRect(0,0,w,h);

  const seq = session.noteSeq || [];
  if (!seq.length) {
    g.fillStyle = 'rgba(148,163,184,0.8)';
    g.font = '12px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
    g.fillText('— 无音符结果：请先解码并点击“分析音符” —', 14, 24);
    return;
  }

  // Freeze the pitch grid while moving an outer note. Refit it on release.
  if (tl.drag?.type !== 'move') {
    let lo = 127, hi = 0;
    for (const n of seq) { lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi); }
    tl.minMidi = clamp(lo - 3, 21, 108);
    tl.maxMidi = clamp(hi + 3, 21, 108);
  }
  const maxM = tl.maxMidi;
  const pitchRange = Math.max(12, maxM - tl.minMidi + 1);
  const rowH = tl.drag?.rowH ?? h / pitchRange;

  const pxPerSec = tl.pxPerSecBase * tl.zoom;

  // grid
  g.strokeStyle = 'rgba(255,255,255,0.06)';
  g.lineWidth = 1;
  for (let i=0; i<pitchRange; i++) {
    const y = i*rowH;
    g.beginPath(); g.moveTo(0,y); g.lineTo(w,y); g.stroke();
  }
  // vertical seconds grid
  const duration = seq.reduce((mx,n)=>Math.max(mx, n.start+n.dur), 0);
  const totalW = duration * pxPerSec;
  tl.totalW = totalW;
  const maxScroll = Math.max(0, totalW - w);
  tl.scrollX = clamp(tl.scrollX, 0, maxScroll);
  const startSec = tl.scrollX / pxPerSec;
  const endSec = (tl.scrollX + w) / pxPerSec;
  const stepSec = 1;
  for (let s=Math.floor(startSec); s<=Math.ceil(endSec); s+=stepSec) {
    const x = s*pxPerSec - tl.scrollX;
    g.strokeStyle = (s%4===0) ? 'rgba(160,171,232,0.24)' : 'rgba(255,255,255,0.06)';
    g.beginPath(); g.moveTo(x,0); g.lineTo(x,h); g.stroke();
    if (s%4===0) {
      g.fillStyle = 'rgba(148,163,184,0.7)';
      g.font = '10px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
      g.fillText(`${s}s`, x+3, 12);
    }
  }

  // notes
  for (let i=0; i<seq.length; i++) {
    const n = seq[i];
    const x = n.start * pxPerSec - tl.scrollX;
    const ww = Math.max(2, n.dur * pxPerSec);
    const y = (maxM - n.midi) * rowH;
    if (x+ww < 0 || x > w) continue;

    const sel = (i === tl.selectedIndex);
    g.fillStyle = hexToRgba(pcColorForMidi(n.midi,n.hand),sel?.98:.74);
    g.strokeStyle = sel ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.18)';
    g.lineWidth = sel ? 2 : 1;
    const r = 6;
    roundRect(g, x, y+1, ww, Math.max(4, rowH-2), r);
    g.fill();
    g.stroke();

    if (rowH >= 12 && ww >= 36) {
      g.fillStyle = 'rgba(2,6,23,0.9)';
      g.font = '10px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
      g.fillText(midiToName(n.midi), x+6, y + Math.min(rowH-2, 13));
    }
  }

  // scrollbar hint
  if (totalW > w) {
    const barW = Math.min(w, Math.max(40, w * (w / totalW)));
    const barX = (tl.scrollX / maxScroll) * (w - barW);
    g.fillStyle = 'rgba(255,255,255,0.10)';
    g.fillRect(0, h-8, w, 8);
    g.fillStyle = 'rgba(170,183,253,0.55)';
    g.fillRect(barX, h-8, barW, 8);
  }
}

function roundRect(g, x, y, w, h, r) {
  const rr = Math.min(r, w/2, h/2);
  g.beginPath();
  g.moveTo(x+rr, y);
  g.arcTo(x+w, y, x+w, y+h, rr);
  g.arcTo(x+w, y+h, x, y+h, rr);
  g.arcTo(x, y+h, x, y, rr);
  g.arcTo(x, y, x+w, y, rr);
  g.closePath();
}

function timelineRowHeight() {
  return tl.height / Math.max(12, tl.maxMidi - tl.minMidi + 1);
}

function timelineHitTest(px, py, tolerance = 0) {
  const seq = session.noteSeq || [];
  const pxPerSec = tl.pxPerSecBase * tl.zoom;
  const rowH = timelineRowHeight();
  let best = -1, distance = Infinity;
  // Prefer an exact hit, then the nearest note; topmost wins ties.
  for (let i=seq.length-1; i>=0; i--) {
    const n = seq[i];
    const x = n.start * pxPerSec - tl.scrollX;
    const ww = Math.max(2, n.dur * pxPerSec);
    if (x+ww < 0 || x > tl.width) continue;
    const y = (tl.maxMidi - n.midi) * rowH + 1;
    const hh = Math.max(4, rowH-2);
    const dx = Math.max(x-px, px-x-ww, 0), dy = Math.max(y-py, py-y-hh, 0);
    const d = dx*dx + dy*dy;
    if (d === 0) return i;
    if (d <= tolerance*tolerance && d < distance) { best=i; distance=d; }
  }
  return best;
}

function clientToCanvas(e, canvas) {
  const r = canvas.getBoundingClientRect();
  return {x: e.clientX - r.left - canvas.clientLeft, y: e.clientY - r.top - canvas.clientTop};
}

function canvasToTimePitch(x, y) {
  const pxPerSec = tl.pxPerSecBase * tl.zoom;
  const time = (x + tl.scrollX) / pxPerSec;
  const midi = tl.maxMidi - Math.floor(y / timelineRowHeight());
  return { time: clamp(time, 0, 9999), midi: clamp(midi, 21, 108) };
}

function syncNoteInspector() {
  const n=session.noteSeq?.[tl.selectedIndex];
  for(const [id,key] of [['noteHand','hand'],['noteStart','start'],['noteDur','dur'],['noteMidi','midi']]){
    const el=$(id); if(!el)continue;
    el.disabled=!n;
    el.value=n?(key==='start'||key==='dur'?n[key].toFixed(3):n[key]??''):'';
  }
  const count=session.noteSeq?.length || 0;
  $('noteBack').disabled=!count; $('noteNext').disabled=!count;
  $('noteRemove').disabled=!n;
  const message=n ? `已选第 ${tl.selectedIndex+1} / ${count} 个音符：${midiToName(n.midi)}。`
    : count ? `共 ${count} 个音符，尚未选中。` : '当前没有音符。';
  if ($('noteSelection').textContent !== message) $('noteSelection').textContent=message;
}
function attachTimelineEvents() {
  const c = tl.canvas;
  if (window.ResizeObserver) new ResizeObserver(scheduleTimelineDraw).observe(c);
  window.addEventListener('resize', scheduleTimelineDraw);
  $('timelineMode').addEventListener('change',()=>{
    c.classList.toggle('touch-edit',$('timelineMode').value==='edit');
  });
  for (const [id,delta] of [['noteBack',-1],['noteNext',1]]) $(id).addEventListener('click',()=>{
    if (!session.noteSeq.length) return;
    tl.selectedIndex=clamp(tl.selectedIndex+delta,0,session.noteSeq.length-1);
    const note=session.noteSeq[tl.selectedIndex], left=note.start*tl.pxPerSecBase*tl.zoom;
    if(left<tl.scrollX||left>=tl.scrollX+tl.width)tl.scrollX=Math.max(0,left-tl.width*.15);
    redrawTimeline();
  });
  for (const [id,key] of [['noteHand','hand'],['noteStart','start'],['noteDur','dur'],['noteMidi','midi']])
    $(id).addEventListener('change', () => {
      const n=session.noteSeq?.[tl.selectedIndex], el=$(id); if(!n)return;
      if (key==='hand') { if(el.value)n.hand=el.value;else delete n.hand; }
      else { const v=el.valueAsNumber;if(!Number.isFinite(v)||v<+el.min||v>+el.max){syncNoteInspector();return;}
        n[key]=key==='midi'?Math.round(v):v; }
      session.noteSeq.sort((a,b)=>a.start-b.start||a.midi-b.midi);
      tl.selectedIndex=session.noteSeq.indexOf(n);
      pushHistory('编辑音符');refreshResultPanels();redrawTimeline();
    });

  function commitNoteList(label) {
    pushHistory(label);
    refreshResultPanels();
    redrawTimeline();
    updateActionButtons();
  }
  function insertNote(start, midi, dur = 0.25, hand) {
    if (!history.current) pushHistory('空时间轴');
    const n = {start: clamp(start,0,9999), midi, dur, vel:0.8};
    if (hand) n.hand=hand;
    session.noteSeq.push(n);
    session.noteSeq.sort((a,b)=>a.start-b.start || a.midi-b.midi);
    tl.selectedIndex=session.noteSeq.indexOf(n);
    const left=n.start*tl.pxPerSecBase*tl.zoom;
    if (left<tl.scrollX || left>=tl.scrollX+tl.width) tl.scrollX=Math.max(0,left-tl.width*.15);
    commitNoteList('新增音符');
  }
  function removeSelectedNote() {
    if (!session.noteSeq?.[tl.selectedIndex]) return false;
    session.noteSeq.splice(tl.selectedIndex,1);
    tl.selectedIndex=Math.min(tl.selectedIndex, session.noteSeq.length-1);
    commitNoteList('删除音符');
    return true;
  }
  $('noteAdd').addEventListener('click',()=>{
    const n=session.noteSeq?.[tl.selectedIndex];
    insertNote(n ? n.start+n.dur : tl.scrollX/(tl.pxPerSecBase*tl.zoom),
      n?.midi ?? 60, n?.dur ?? 0.25, n?.hand);
  });
  $('noteRemove').addEventListener('click',()=>{
    if(removeSelectedNote() && !session.noteSeq.length) $('noteAdd').focus({preventScroll:true});
  });
  // Safari/Chromium can emit a legacy MouseEvent for a touchscreen double tap.
  let lastCanvasPointerType='';
  c.addEventListener('pointerdown', (e) => {
    if (tl.drag) return;
    lastCanvasPointerType=e.pointerType;
    if (tl.width !== c.clientWidth || tl.height !== c.clientHeight) redrawTimeline();
    if (!session.noteSeq?.length) return;
    if(e.pointerType!=='touch') c.focus({preventScroll:true});
    try { c.setPointerCapture(e.pointerId); } catch (_) { } // 指针已失效（如触摸抬起/合成事件）时不应抛错
    const {x,y} = clientToCanvas(e, c);
    const browse=e.pointerType==='touch'&&$('timelineMode').value!=='edit';
    const idx = browse ? -1 : timelineHitTest(x, y, e.pointerType==='touch' ? 14 : 0);
    if (!browse) tl.selectedIndex = idx;
    if (idx >= 0) {
      const n = session.noteSeq[idx];
      tl.drag = { type: 'move', pointerId:e.pointerId, note:n, rowH:timelineRowHeight(),
        startX: x, startY: y, baseStart: n.start, baseMidi: n.midi };
    } else {
      // start scroll drag
      tl.drag = { type: 'scroll', pointerId:e.pointerId, startX: x, startScroll: tl.scrollX };
    }
    redrawTimeline();
  });

  c.addEventListener('pointermove', (e) => {
    const drag = tl.drag;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const {x,y} = clientToCanvas(e, c);
    const dx = x - drag.startX;
    if (drag.type === 'move') {
      const dt = dx / (tl.pxPerSecBase * tl.zoom);
      const dMidi = Math.round((drag.startY-y) / drag.rowH);
      drag.note.start = Math.max(0, drag.baseStart + dt);
      drag.note.midi = clamp(drag.baseMidi + dMidi, 21, 108);
    } else {
      tl.scrollX = clamp(drag.startScroll - dx, 0, 1e9);
    }
    scheduleTimelineDraw();
  });

  c.addEventListener('pointerup', (e) => {
    const drag = tl.drag;
    if (!drag || e.pointerId !== drag.pointerId) return;
    tl.drag = null;
    const n = drag.note;
    if (n && session.noteSeq.includes(n) && (n.start!==drag.baseStart || n.midi!==drag.baseMidi)) {
      session.noteSeq.sort((a,b)=>a.start-b.start||a.midi-b.midi);
      tl.selectedIndex=session.noteSeq.indexOf(n);
      commitNoteList('编辑音符');
    } else {
      syncNoteInspector();
    }
  });

  function cancelDrag(e) {
    const drag = tl.drag;
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (drag.note) {
      drag.note.start = drag.baseStart;
      drag.note.midi = drag.baseMidi;
    }
    tl.drag=null;redrawTimeline();
  }
  c.addEventListener('pointercancel', cancelDrag);
  c.addEventListener('lostpointercapture', cancelDrag);
  c.addEventListener('dblclick', (e) => {
    const fromTouch=e.pointerType==='touch' || e.sourceCapabilities?.firesTouchEvents || lastCanvasPointerType==='touch';
    if (fromTouch && $('timelineMode').value!=='edit') return;
    const {x,y} = clientToCanvas(e, c);
    const {time, midi} = canvasToTimePitch(x, y);
    insertNote(time, midi);
  });

  // Never edit a hidden selection from another workspace tab or a form field.
  c.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && removeSelectedNote()) e.preventDefault();
  });

  // wheel scroll timeline
  c.addEventListener('wheel', (e) => {
    if (!session.noteSeq?.length) return;
    e.preventDefault();
    tl.scrollX = clamp(tl.scrollX + (e.deltaX || e.deltaY) * 0.9, 0, 1e9);
    scheduleTimelineDraw();
  }, { passive: false });
}

export { attachTimelineEvents, redrawTimeline, tl };
