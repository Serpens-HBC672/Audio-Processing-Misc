import { history } from '../editor/history.js';
import { session } from '../session.js';
import { $, NOTE_NAMES, midiToName } from './common.js';

// ---------- UI: stats panels ----------
function refreshResultPanels(meta = null) {
  const m = meta ?? (history.current?.meta ?? null);
  const stats = {
    ...m,
    notes: session.noteSeq?.length ?? 0,
    chords: session.chordSeq?.length ?? 0,
  };
  const liveCount = $('currentNoteCount');
  const countLabel = `当前 ${stats.notes} 音`;
  if (liveCount && liveCount.textContent !== countLabel) liveCount.textContent = countLabel;
  $('btnExportScoreXml').disabled = stats.notes === 0;
  $('exportMovie').disabled = !stats.notes || $('exportMovie').hasAttribute('aria-busy');
  $('stats').textContent = (session.noteSeq?.length ? JSON.stringify(stats, null, 2) : '—');

  const head = (session.noteSeq || []).slice(0, 60).map(n => {
    const t0 = n.start.toFixed(3).padStart(7,' ');
    const d = n.dur.toFixed(3).padStart(6,' ');
    const v = (n.vel ?? 0.8).toFixed(2);
    return `${t0}s  +${d}s  ${midiToName(n.midi).padEnd(4,' ')} (M${String(n.midi).padStart(3,' ')}) v=${v}`;
  }).join('\n');
  $('noteList').textContent = head || '—';

  const chordHead = (session.chordSeq || []).slice(0, 40).map(c => {
    const t0 = c.start.toFixed(3).padStart(7,' ');
    const d = c.dur.toFixed(3).padStart(6,' ');
    const root = NOTE_NAMES[c.rootPc ?? 0] ?? 'C';
    const name = c.name ?? '';
    const conf = (c.confidence ?? 0).toFixed(2);
    return `${t0}s  +${d}s  ${root}${name.padEnd(4,' ')}  conf=${conf}`;
  }).join('\n');
  $('chordList').textContent = chordHead || '—';

  $('btnCopyJson').disabled = !(session.noteSeq && session.noteSeq.length);
  $('btnQuantize').disabled = !(session.noteSeq && session.noteSeq.length);
  $('btnHumanize').disabled = !(session.noteSeq && session.noteSeq.length);
}

function updateActionButtons() {
  $('btnPlayNotes').disabled = !(session.noteSeq && session.noteSeq.length);
  $('btnRender').disabled = session.renderBusy || !session.noteSeq?.length;
  $('btnAnalyze').disabled = session.analyzeBusy || !session.decodedBuffer;
}

export { refreshResultPanels, updateActionButtons };
