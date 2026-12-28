import { enrichWithChordsIfSparse } from '../analysis/chords.js';
import { analyzerPool } from '../analysis/pool.js';
import { analyzeInWorker, cancelAnalysis, setAnalyzeBusy } from '../analysis/transcribe.js';
import { ensureGestureUnlocked } from '../audio/host.js';
import { playSequence } from '../audio/playback.js';
import { history, pushHistory, redo, undo } from '../editor/history.js';
import { applyBuiltinPreset, getParamsFromUI, loadPresets, refreshPresetSelect, savePresets, setParamsToUI } from '../editor/presets.js';
import { redrawTimeline, tl } from '../editor/timeline.js';
import { humanizeSeq, quantizeSeq } from '../editor/timing.js';
import { doRenderAndExport } from '../export/render.js';
import { resetAudioDownloads } from '../io/downloads.js';
import { session } from '../session.js';
import { $, setStatus } from './common.js';
import { refreshResultPanels, updateActionButtons } from './results.js';

function bindEditorControls() {
  $('cancelAnalysis')?.addEventListener('click', () => {
    cancelAnalysis();
    setStatus('分析已取消；可以重新分析。', 0);
  });
  $('btnAnalyze').addEventListener('click', async () => {
    if (!session.decodedBuffer || session.analyzeBusy) return;
    const expectedRun = ++session.analyzeSeq;
    setAnalyzeBusy(true);
    try {
      setStatus('准备分析…', 20);
      const opts = getParamsFromUI();
      const local = PianoStudio.active;
      if(local) {
        setStatus('在本机提取主旋律…', 30);
      }
      const { seq, chords, meta } = local
        ? await PianoStudio.analyze($('fileInput').files[0])
        : await analyzeInWorker(session.decodedBuffer, opts, expectedRun);
      if(expectedRun!==session.analyzeSeq)return;
      if(local && !seq.length)throw new Error('未检出主旋律，请换个模式或片段。');
      session.chordSeq = chords || [];
      session.noteSeq = meta.algo === 'bp' ? (seq || []) : enrichWithChordsIfSparse((seq || []), session.chordSeq, meta); // Basic Pitch 已是复音，不再补和声
      const enriched = (session.noteSeq.length > (seq || []).length);
      $('renderMeta').textContent = `识别: ${session.noteSeq.length} 音${enriched ? '（含和声补全）' : ''} / 和弦: ${session.chordSeq.length} / 耗时: ${meta.ms}ms`;

      // Save history snapshot
      pushHistory('分析音符');
      // attach meta to current
      history.current.meta = meta;

      refreshResultPanels(meta);
      redrawTimeline();
      updateActionButtons();
      if (session.noteSeq.length) document.dispatchEvent(new CustomEvent('transcription-ready', { detail:'analysis' }));
      setStatus(local ? `分析完成：主旋律草稿 ${seq.length} 音 · ${meta.ms}ms，请试听校对` : `分析完成：识别 ${session.noteSeq.length} 音，和弦 ${session.chordSeq.length}，耗时 ${meta.ms}ms${meta.engine ? '（' + meta.engine + '）' : ''}`, 100);
    } catch (e) {
      if (expectedRun === session.analyzeSeq) {
        analyzerPool.cancel('analyze', '分析失败');
        setStatus('分析失败：' + (e?.message || e), 0);
      }
    } finally {
      if (expectedRun === session.analyzeSeq) setAnalyzeBusy(false);
    }
  });

  $('btnPlayNotes').addEventListener('click', async () => {
    if (!session.noteSeq?.length) return;
    try {
      await playSequence(session.noteSeq);
    } catch (e) {
      setStatus('播放失败：' + (e?.message || e), null);
    }
  });

  $('btnRender').addEventListener('click', async () => {
    if (!session.noteSeq?.length || session.renderBusy) return;
    resetAudioDownloads();
    session.renderBusy = true;
    updateActionButtons();
    const job = session.renderRevision, current = () => job === session.renderRevision;
    try {
      await ensureGestureUnlocked();
      if (current()) await doRenderAndExport(current);
    } catch (e) {
      if (current()) setStatus('渲染/导出失败：' + (e?.message || e), 0);
    } finally {
      if (current()) session.renderBusy = false;
      updateActionButtons();
    }
  });

  $('btnCopyJson').addEventListener('click', async () => {
    if (!session.noteSeq?.length) return;
    const payload = JSON.stringify({ notes: session.noteSeq, chords: session.chordSeq, params: getParamsFromUI() }, null, 2);
    try {
      await navigator.clipboard.writeText(payload);
      setStatus('已复制结果 JSON 到剪贴板', null);
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = payload;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      setStatus('已复制（fallback）', null);
    }
  });

  // View toggles
  $('btnViewWave').addEventListener('click', () => {
    $('waveWrap').classList.remove('hidden');
    $('specWrap').classList.add('hidden');
  });
  $('btnViewSpec').addEventListener('click', () => {
    $('specWrap').classList.remove('hidden');
    $('waveWrap').classList.add('hidden');
  });

  // Undo/redo
  $('btnUndo').addEventListener('click', undo);
  $('btnRedo').addEventListener('click', redo);

  // Presets
  refreshPresetSelect();
  $('btnPresetLoad').addEventListener('click', () => {
    const key = $('selPreset').value;
    if (key.startsWith('builtin_')) {
      applyBuiltinPreset(key);
      setStatus('已加载内置预设（未分析音符）', null);
      return;
    }
    const presets = loadPresets();
    const p = presets[key];
    if (!p) return;
    setParamsToUI(p);
    setStatus(`已加载预设：${key}（未分析音符）`, null);
  });

  $('btnPresetSave').addEventListener('click', () => {
    const name = prompt('请输入预设名称：')?.trim();
    if (!name) return;
    if (name.startsWith('builtin_') || name === '__proto__') {
      setStatus('该名称为内置预设或保留名称，请换一个名称。', 0);
      return;
    }
    const presets = loadPresets();
    presets[name] = getParamsFromUI();
    if (!savePresets(presets)) return;
    refreshPresetSelect();
    $('selPreset').value = name;
    setStatus(`已保存预设：${name}`, null);
  });

  $('btnPresetDel').addEventListener('click', () => {
    const key = $('selPreset').value;
    if (!key || key.startsWith('builtin_')) return;
    const presets = loadPresets();
    if (!presets[key]) return;
    if (!confirm(`删除预设“${key}”？`)) return;
    delete presets[key];
    if (!savePresets(presets)) return;
    refreshPresetSelect();
    setStatus('已删除预设', null);
  });

  // Timeline tools
  $('zoom').addEventListener('input', () => {
    tl.zoom = Number($('zoom').value);
    redrawTimeline();
  });
  for (const id of ['includeMidiDrums', 'selMidiHands']) {
    $(id).addEventListener('change', () => {
      const tracks = $('selMidiTrack');
      if (!tracks.disabled) tracks.dispatchEvent(new Event('change'));
    });
  }
  $('btnQuantize').addEventListener('click', () => quantizeSeq());
  $('btnHumanize').addEventListener('click', () => humanizeSeq(0.012));
}

export { bindEditorControls };
