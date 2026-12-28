import { scoreRasterSize, visibleScorePage } from './geometry.js';
import { JSZip, jsPDF, saveAs, setScoreExportBusy } from './view.js';
import { session } from '../session.js';
import { $, setStatus } from '../ui/common.js';

function getScoreSvgElements() {
  return session.lastScoreXmlText ? Array.from(document.querySelectorAll('#scoreContainer svg')) : [];
}

function getSvgIntrinsicSize(svgEl) {
  // Prefer viewBox (more stable than getBoundingClientRect which depends on CSS scaling)
  const vb = svgEl.viewBox?.baseVal;
  if (vb && vb.width && vb.height) return { w: vb.width, h: vb.height };

  const wAttr = svgEl.getAttribute('width');
  const hAttr = svgEl.getAttribute('height');
  const w = wAttr && !wAttr.endsWith('%') ? parseFloat(wAttr) : 0;
  const h = hAttr && !hAttr.endsWith('%') ? parseFloat(hAttr) : 0;
  if (isFinite(w) && isFinite(h) && w > 0 && h > 0) return { w, h };

  // fallback to layout box
  const rect = svgEl.getBoundingClientRect();
  return { w: Math.max(10, rect.width), h: Math.max(10, rect.height) };
}

async function withScoreCanvas(svgEl, scale, consume) {
  const {w,h} = getSvgIntrinsicSize(svgEl);
  const [width,height] = scoreRasterSize(w,h,scale);
  const page = svgEl.cloneNode(true);
  page.setAttributeNS('http://www.w3.org/2000/xmlns/','xmlns','http://www.w3.org/2000/svg');
  if (!page.hasAttribute('viewBox')) page.setAttribute('viewBox',`0 0 ${w} ${h}`);
  page.setAttribute('width',width);
  page.setAttribute('height',height);
  page.style.width = width+'px';
  page.style.height = height+'px';
  for (const text of page.querySelectorAll('text')) {
    const family = text.style.fontFamily || text.getAttribute('font-family') || 'Times New Roman';
    text.style.fontFamily = family + ', "Noto Serif CJK SC", "Songti SC", serif';
  }
  const source = new XMLSerializer().serializeToString(page);
  const canvas = document.createElement('canvas');
  const url = URL.createObjectURL(new Blob([source], {type:'image/svg+xml;charset=utf-8'}));
  try {
    const image = new Image();
    await new Promise((resolve,reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('SVG 转位图失败（Image 解码失败）'));
      image.src = url;
    });
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', {alpha:false});
    if (!ctx) throw new Error('无法创建琴谱画布');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0,0,width,height);
    ctx.drawImage(image,0,0,width,height);
    return await consume(canvas);
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 0;
  }
}

function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (!blob) reject(new Error('PNG 编码失败')); else resolve(blob);
      }, 'image/png');
    } catch (e) {
      reject(e);
    }
  });
}

function triggerDownloadBlob(blob, filename) {
  // Prefer FileSaver.js when available (more reliable after async awaits)
  if (typeof saveAs === 'function') {
    try { saveAs(blob, filename); return; } catch (e) {}
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // revoke later (allow browser to start download)
  setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 60000);
}

async function exportScoreAsPng(allPages = false) {
  const svgs = getScoreSvgElements();
  if (!svgs.length) return;

  if (session.scoreExportBusy) return;
  const index = allPages ? 0 : visibleScorePage(svgs, $('scoreContainer').parentElement.getBoundingClientRect());
  const revision = session.scoreRevision;
  setScoreExportBusy(true);

  try {
    // Let the browser paint the disabled state + status text
    setStatus(allPages ? '导出 PNG…（打包为 ZIP）' : '导出 PNG…', 72);
    await new Promise(r => setTimeout(r, 0));

    if (!allPages) {
      const blob = await withScoreCanvas(svgs[index], 1.25, canvasToPngBlob);
      if (revision !== session.scoreRevision) return;
      triggerDownloadBlob(blob, `score_page_${index+1}.png`);
      setStatus(`PNG 导出完成（第 ${index+1} 页）`, 78);
      return;
    }

    // All pages: ZIP to avoid multiple-download popup blockers.
    if (!JSZip) {
      throw new Error('JSZip 未加载：无法将多页 PNG 打包。请改用“当前页 PNG”或检查网络。');
    }

    const zip = new JSZip();
    const folder = zip.folder('score_png') || zip;

    for (let i = 0; i < svgs.length; i++) {
      if (revision !== session.scoreRevision) return;
      setStatus(`生成 PNG…（${i + 1}/${svgs.length}）`, 72 + 6 * ((i + 1) / svgs.length));
      await new Promise(r => setTimeout(r, 0));

      const blob = await withScoreCanvas(svgs[i], 1.2, canvasToPngBlob);
      folder.file(`score_page_${i + 1}.png`, blob);

      // yield a little more to keep UI responsive on mobile
      await new Promise(r => setTimeout(r, 30));
    }

    if (revision !== session.scoreRevision) return;
    setStatus('打包 ZIP…', 79);
    await new Promise(r => setTimeout(r, 0));
    const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 4 } }, (meta) => {
      // meta.percent: 0..100
      if (revision === session.scoreRevision) setStatus(`打包 ZIP… ${Math.round(meta.percent)}%`, 79 + 6 * (meta.percent / 100));
    });

    if (revision !== session.scoreRevision) return;
    triggerDownloadBlob(zipBlob, 'score_png.zip');
    setStatus('PNG 导出完成（ZIP）', 86);
  } catch (error) {
    if (revision === session.scoreRevision) throw error;
  } finally {
    setScoreExportBusy(false);
  }
}

async function exportScoreAsPdf() {
  const svgs = getScoreSvgElements();
  if (!svgs.length) return;

  if (!jsPDF) {
    setStatus('jsPDF 未加载，无法导出 PDF', null);
    return;
  }

  if (session.scoreExportBusy) return;
  const revision = session.scoreRevision;
  setScoreExportBusy(true);

  try {
    setStatus(`导出多页 PDF…（${svgs.length} 页）`, 72);
    await new Promise(r => setTimeout(r, 0));

    const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const margin = 24;

    for (let i = 0; i < svgs.length; i++) {
      if (revision !== session.scoreRevision) return;
      if (i > 0) pdf.addPage();

      // Reduce scale a bit (PDF doesn't need huge raster)
      await withScoreCanvas(svgs[i], 1.1, canvas => {
        const ratio = Math.min((pageW-margin*2)/canvas.width, (pageH-margin*2)/canvas.height);
        const outW = canvas.width*ratio, outH = canvas.height*ratio;
        pdf.addImage(canvas, 'PNG', (pageW-outW)/2, (pageH-outH)/2, outW, outH, undefined, 'FAST');
      });

      if (revision !== session.scoreRevision) return;
      setStatus(`导出多页 PDF…（${i + 1}/${svgs.length}）`, 72 + 10 * ((i + 1) / svgs.length));
      await new Promise(r => setTimeout(r, 0));
    }

    // Build Blob and download (more reliable than pdf.save in some mobile browsers)
    if (revision !== session.scoreRevision) return;
    setStatus('生成 PDF 文件…', 84);
    await new Promise(r => setTimeout(r, 0));

    if (revision !== session.scoreRevision) return;
    const pdfBlob = pdf.output('blob');
    triggerDownloadBlob(pdfBlob, 'score.pdf');
    setStatus('PDF 导出完成', 90);
  } catch (error) {
    if (revision === session.scoreRevision) throw error;
  } finally {
    setScoreExportBusy(false);
  }
}

export { exportScoreAsPdf, exportScoreAsPng, triggerDownloadBlob };
