import { getParamsFromUI, setParamsToUI } from './presets.js';
import { redrawTimeline, tl } from './timeline.js';
import { refreshSeqExportLinks, resetAudioDownloads } from '../io/downloads.js';
import { credit } from '../score/view.js';
import { session } from '../session.js';
import { $, setStatus } from '../ui/common.js';
import { refreshResultPanels, updateActionButtons } from '../ui/results.js';

// ---------- Analysis State + Undo/Redo ----------
const history = { past: [], future: [], current: null };
const scoreFields = ['scorePickup','scoreRepeatFrom','scoreRepeatTo'];

function snapshotState(label) {
  return {
    label,
    ts: Date.now(),
    params: getParamsFromUI(),
    scoreMeta: structuredClone(session.activeScoreMeta),
    scoreTitle: session.scoreTitle, scoreComposer: session.scoreComposer, midiTempoBpm: session.midiTempoBpm,
    scoreFields: scoreFields.map(id => $(id).value),
    tracks: Array.from($('selMidiTrack').selectedOptions, o => o.value),
    includeMidiDrums: !!$('includeMidiDrums')?.checked,
    midiHands: $('selMidiHands')?.value || 'auto',
    noteSeq: structuredClone(session.noteSeq || []),
    chordSeq: structuredClone(session.chordSeq || []),
  };
}

function pushHistory(label) {
  if (history.current) history.past.push(history.current);
  if (history.past.length > 40) history.past.shift();
  history.current = snapshotState(label);
  history.future.length = 0;
  updateUndoRedoUI();

  resetAudioDownloads();
  refreshSeqExportLinks();
  updateActionButtons();

  // After edits/import, allow re-rendering score
  if ($('btnScoreRender')) $('btnScoreRender').disabled = !(session.noteSeq && session.noteSeq.length);
}

function applyMidiOptions({ includeMidiDrums = false, midiHands = 'auto' } = {}) {
  if ($('includeMidiDrums')) $('includeMidiDrums').checked = includeMidiDrums;
  if ($('selMidiHands')) $('selMidiHands').value = midiHands;
}

function applyState(st) {
  if (!st) return;
  setParamsToUI(st.params);
  resetAudioDownloads();
  session.activeScoreMeta = structuredClone(st.scoreMeta || null);
  session.midiTempoBpm = st.midiTempoBpm;
  applyMidiOptions(st);
  scoreFields.forEach((id, i) => { $(id).value = st.scoreFields[i]; });
  const select = $('selMidiTrack');
  for (const o of select.options) {
    o.selected = st.tracks.includes(o.value);
    if (o.value === '-1') o.dataset.wasSelected = String(o.selected);
  }
  credit(st.scoreTitle || 'Untitled', st.scoreComposer || '');
  session.noteSeq = structuredClone(st.noteSeq || []);
  tl.selectedIndex=Math.min(tl.selectedIndex, session.noteSeq.length-1);
  $('btnScoreRender').disabled=!session.noteSeq.length;
  refreshSeqExportLinks();
  session.chordSeq = structuredClone(st.chordSeq || []);
  refreshResultPanels();
  redrawTimeline();
  updateActionButtons();
}

function undo() {
  if (!history.past.length) return;
  const prev = history.past.pop();
  if (history.current) history.future.push(history.current);
  history.current = prev;
  applyState(prev);
  updateUndoRedoUI();
  setStatus('已撤销', null);
}

function redo() {
  if (!history.future.length) return;
  const next = history.future.pop();
  if (history.current) history.past.push(history.current);
  history.current = next;
  applyState(next);
  updateUndoRedoUI();
  setStatus('已重做', null);
}

function updateUndoRedoUI() {
  $('btnUndo').disabled = history.past.length === 0;
  $('btnRedo').disabled = history.future.length === 0;
}

export { applyMidiOptions, history, pushHistory, redo, scoreFields, undo, updateUndoRedoUI };
