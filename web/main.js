import './ui/runtime-errors.js';
import { analyzerPool } from './analysis/pool.js';
import { audioHost } from './audio/host.js';
import { initWaveSurfer } from './audio/waveform.js';
import { updateUndoRedoUI } from './editor/history.js';
import { attachTimelineEvents, redrawTimeline } from './editor/timeline.js';
import { bindDownloads, revokeUrl } from './io/downloads.js';
import { bindImports } from './io/imports.js';
import { attachPianoEvents, bindPedal, buildPiano, panic } from './piano/keyboard.js';
import { bindRoll } from './piano/roll.js';
import { session } from './session.js';
import { setStatus } from './ui/common.js';
import { bindEditorControls } from './ui/editor-controls.js';
import { bindPlayerControls } from './ui/player-controls.js';
import { refreshResultPanels, updateActionButtons } from './ui/results.js';
import { bindScoreControls } from './ui/score-controls.js';

// beforeunload can run before a canceled navigation or a BFCache freeze.
// Register one exit handler, using the older event only without pagehide.
function releasePage() {
  ++session.audioLoadId;
  ++session.renderRevision;
  ++session.scoreRevision;
  ++session.analyzeSeq;
  PianoStudio.abort();
  // dispose() calls panic() -> stopSequencePlayback(true), stops spectrum
  // and closes a live AudioContext. Do not recreate the media node on exit.
  audioHost.dispose({ exiting:true }).catch(e => console.warn('[清理]', e));
  analyzerPool.terminate();
  for (const url of [session.originalObjectUrl,session.lastRenderedWavUrl,session.lastRenderedMp3Url]) revokeUrl(url);
  session.wavesurfer?.destroy();
}
if ('onpagehide' in window) {
  window.addEventListener('pagehide', e => {
    if (e.persisted) panic();
    else releasePage();
  });
} else {
  window.addEventListener('beforeunload', releasePage, { once:true });
}

bindPedal();
bindRoll();
bindDownloads();
bindPlayerControls();
bindImports();
bindScoreControls();
bindEditorControls();

// Initialize only after all controls have been bound.
buildPiano();
attachPianoEvents();
attachTimelineEvents();
initWaveSurfer();

updateUndoRedoUI();
updateActionButtons();
refreshResultPanels();
redrawTimeline();

setStatus('就绪：拖入歌曲、带音轨的视频或 MIDI开始。', 0);
window.__appReady = true; if (window.__flushPicks) window.__flushPicks();
