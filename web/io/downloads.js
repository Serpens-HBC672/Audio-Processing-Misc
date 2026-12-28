import { initWaveSurfer } from '../audio/waveform.js';
import { exportMidi, exportMusicXML } from '../export/notation.js';
import { triggerDownloadBlob } from '../score/images.js';
import { updateScoreMeta } from '../score/view.js';
import { session } from '../session.js';
import { $, setStatus } from '../ui/common.js';

function revokeUrl(u) { if (u) { try { URL.revokeObjectURL(u); } catch (e) {} } }

function resetOriginalMedia() {
  // Fully reset audio element to avoid iOS/Chrome "2nd upload stuck" issues.
  const old = $('audioOriginal');
  if (!old) return;

  try { old.pause(); } catch (e) {}
  try { old.currentTime = 0; } catch (e) {}

  // Replace the element node (strongest fix across Safari versions)
  const fresh = old.cloneNode(true);
  try { fresh.removeAttribute('src'); } catch (e) {}
  try { fresh.load(); } catch (e) {}
  old.parentNode.replaceChild(fresh, old);

  // revoke previous object url
  revokeUrl(session.originalObjectUrl);
  session.originalObjectUrl = null;

  // Reset WaveSurfer completely (v7 sometimes gets stuck when reusing media element URLs)
  if (session.wavesurfer) {
    try { session.wavesurfer.destroy(); } catch (e) {}
    session.wavesurfer = null;
  }
  initWaveSurfer();
}

function resetAudioDownloads() {
  ++session.renderRevision;
  session.renderBusy = false;
  revokeUrl(session.lastRenderedWavUrl);
  revokeUrl(session.lastRenderedMp3Url);
  session.lastRenderedWavUrl = session.lastRenderedMp3Url = null;
  for (const id of ['downloadWav','downloadMp3']) {
    const el = $(id);
    el.classList.add('opacity-50','pointer-events-none');
    el.href = '#';
  }
  const audio = $('audioPiano');
  if (audio.hasAttribute('src')) {
    audio.removeAttribute('src');
    audio.load();
  }
}

// Generate MIDI/XML on demand. Rendering audio alone does not invalidate a score.
function refreshSeqExportLinks({ preserveScore = false } = {}) {
  const ready = !!session.noteSeq?.length;
  for (const id of ['downloadMidi','downloadXml']) {
    const el = $(id);
    el.href = '#';
    el.classList.toggle('opacity-50', !ready);
    el.classList.toggle('pointer-events-none', !ready);
    el.setAttribute('aria-disabled', String(!ready));
    el.tabIndex = ready ? 0 : -1;
  }
  if (preserveScore) return;
  ++session.scoreRevision;
  session.lastScoreXmlText = null;
  $('scoreKeyWarning').hidden = true;
  if (session.osmd) session.osmd.clear();
  updateScoreMeta();
}

function bindDownloads() {
  for (const [id,extension,encode] of [
    ['downloadMidi','mid',exportMidi], ['downloadXml','musicxml',exportMusicXML], ['btnExportScoreXml','musicxml',exportMusicXML]
  ]) $(id).addEventListener('click', (e) => {
    e.preventDefault();
    if (!session.noteSeq?.length) return;
    try {
      const tempo = session.activeScoreMeta ? session.midiTempoBpm : 120;
      triggerDownloadBlob(encode(session.noteSeq,tempo), 'piano.' + extension);
    } catch (error) { setStatus('导出失败：' + error.message, 0); }
  });
}

export { bindDownloads, refreshSeqExportLinks, resetAudioDownloads, resetOriginalMedia, revokeUrl };
