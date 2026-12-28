import { playSequence } from '../audio/playback.js';
import { pushHistory, scoreFields } from '../editor/history.js';
import { refreshSeqExportLinks } from '../io/downloads.js';
import { exportScoreAsPdf, exportScoreAsPng } from '../score/images.js';
import { ensureOSMD, renderScoreFromCurrentSeq, renderScoreFromXml, updateScoreMeta } from '../score/view.js';
import { session } from '../session.js';
import { $, clamp, setStatus } from './common.js';

function bindScoreControls() {
  for (const id of scoreFields) {
    $(id).addEventListener('change', () => {
      if (session.noteSeq.length) pushHistory('更新谱面设置');
      else refreshSeqExportLinks();
      setStatus('谱面设置已更新，请重新渲染。');
    });
  }
  $('btnScoreRender').addEventListener('click', async () => {
    await renderScoreFromCurrentSeq();
  });

  $('btnScorePreview').addEventListener('click', async () => {
    if (!session.noteSeq?.length) return;
    try {
      await playSequence(session.noteSeq);
    } catch (e) {
      setStatus('琴谱试听失败：' + (e?.message || e), null);
    }
  });

  $('scoreZoom').addEventListener('input', async () => {
    const inst = ensureOSMD();
    if (!inst || !session.lastScoreXmlText) return;
    const z = Number($('scoreZoom').value);
    try { inst.Zoom = z; } catch (e) { try { inst.setZoom(z); } catch (e2) {} }
    try { inst.render(); } catch (e) { await renderScoreFromXml(session.lastScoreXmlText); }
    updateScoreMeta();
  });

  $('btnScoreFit').addEventListener('click', () => {
    if (!session.lastScoreXmlText || session.scoreExportBusy) return;
    const container = $('scoreContainer'), slider = $('scoreZoom');
    const style = getComputedStyle(container);
    const width = container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (width <= 0) return;
    // A4 at 96 CSS pixels/inch. OSMD changes layout with zoom; never feed the
    // current rendered page width back into the next zoom calculation.
    slider.value = String(clamp(width / (210*96/25.4), Number(slider.min), Number(slider.max)));
    slider.dispatchEvent(new Event('input'));
  });

  $('btnExportScorePng').addEventListener('click', async () => {
    try {
      const mode = $('selScoreExportRange')?.value || 'current';
      const all = (mode === 'all');
      await exportScoreAsPng(all);
    } catch (e) {
      setStatus('导出 PNG 失败：' + (e?.message || e), null);
    }
  });

  $('btnExportScorePdf').addEventListener('click', async () => {
    try {
      await exportScoreAsPdf();
    } catch (e) {
      setStatus('导出 PDF 失败：' + (e?.message || e), null);
    }
  });
}

export { bindScoreControls };
