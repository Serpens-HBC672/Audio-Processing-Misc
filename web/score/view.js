import { exportMusicXML } from '../export/notation.js';
import { session } from '../session.js';
import { $, setStatus } from '../ui/common.js';

// Sheet music libs (UMD)
const OSMDLib = window.opensheetmusicdisplay;
const jsPDF = window.jspdf?.jsPDF || window.jsPDF;
const JSZip = window.JSZip;
const saveAs = window.saveAs;








function credit(title, composer='') {
  $('pieceTitle').value = session.scoreTitle = title;
  $('pieceComposer').value = session.scoreComposer = composer;
}
function deriveTitleFromFilename(name) {
  if (!name) return 'Untitled';
  return String(name).replace(/\.(mid|midi|mp3|wav|flac|ogg|oga|opus|mp4|m4a|webm)$/i, '').trim() || 'Untitled';
}

function escapeXml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function ensureOSMD() {
  if (session.osmd) return session.osmd;
  if (!OSMDLib?.OpenSheetMusicDisplay) return null;
  session.osmd = new OSMDLib.OpenSheetMusicDisplay('scoreContainer', {
    backend: 'svg',
    // Render like real printed sheet music (title + A4 pages)
    autoResize: true,
    pageFormat: 'A4_P',
    // More compact spacing so one A4 page doesn't end up with only 1–2 systems
    drawingParameters: 'compacttight',
    drawTitle: true, drawComposer: true, stretchLastSystemLine: true,
  });
  return session.osmd;
}


function setScoreExportBusy(busy) {
  session.scoreExportBusy = busy;
  for (const id of ['btnScoreFit','scoreZoom','selScoreExportRange']) $(id).disabled = busy;
  $('btnScoreRender').disabled = busy || !session.noteSeq?.length;
  updateScoreMeta();
}
function updateScoreMeta() {
  const svgs = session.lastScoreXmlText ? Array.from(document.querySelectorAll('#scoreContainer svg')) : [];
  $('scoreMeta').textContent = svgs.length ? `页数：${svgs.length}` : '—';

  // Enable exports only when score exists
  $('btnExportScorePng').disabled = session.scoreExportBusy || svgs.length === 0;
  $('btnExportScorePdf').disabled = session.scoreExportBusy || svgs.length === 0;

  // Enable preview only when we have notes to play
  const hasNotes = !!(typeof session.noteSeq !== 'undefined' && session.noteSeq && session.noteSeq.length);
  $('btnScorePreview').disabled = !(svgs.length && hasNotes);
}


async function renderScoreFromXml(xmlText) {
  const revision = ++session.scoreRevision;
  try {
    const inst = ensureOSMD();
    if (!inst) {
      setStatus('琴谱渲染库未加载（OpenSheetMusicDisplay）', null);
      return;
    }
    session.lastScoreXmlText = null;
    updateScoreMeta();
    // The shared MusicXML stores the change at its timed cursor.
    // OSMD 1.8.9 can instead draw a mid-measure signature over the first beat.
    $('scoreKeyWarning').hidden = !xmlText.split('</measure>').some(bar => {
      const firstNote = bar.indexOf('<note>');
      return firstNote >= 0 && bar.indexOf('<attributes><key>', firstNote) >= 0;
    });
    $('btnScoreRender').disabled = false;
    setStatus('生成琴谱中…', 65);
    await inst.load(xmlText);
    if(revision !== session.scoreRevision)return;
    // Apply zoom (default is small to fit more measures per A4 page)
    const z = Number($('scoreZoom')?.value || 0.5);
    try { inst.Zoom = z; } catch (e) { try { inst.setZoom(z); } catch (e2) {} }
    inst.render();
    session.lastScoreXmlText = xmlText;
    updateScoreMeta();
    setStatus(`琴谱已生成（缩放 ${z.toFixed(2)}，可导出 PNG/PDF）`, 100);
    return true;
  } catch (e) {
    if (revision === session.scoreRevision) setStatus('琴谱渲染失败：' + (e?.message || e), 0);
  }
}

async function renderScoreFromCurrentSeq() {
  if (!session.noteSeq?.length) {
    setStatus('没有音符可生成琴谱（请先加载 MIDI 或分析音频）', null);
    return;
  }
  const revision = ++session.scoreRevision;
  // Use current midiTempoBpm when available, otherwise fallback 120.
  const tempo = Number(session.midiTempoBpm) || 120;
  try {
    const xmlBlob = exportMusicXML(session.noteSeq, tempo);
    const xmlText = await xmlBlob.text();
    if (revision === session.scoreRevision) return renderScoreFromXml(xmlText);
  } catch(error) { if (revision === session.scoreRevision) setStatus('谱面设置不适用：'+error.message,0); }
}

export { JSZip, credit, deriveTitleFromFilename, ensureOSMD, jsPDF, renderScoreFromCurrentSeq, renderScoreFromXml, saveAs, setScoreExportBusy, updateScoreMeta };
