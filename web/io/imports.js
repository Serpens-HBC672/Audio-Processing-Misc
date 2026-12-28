import { cancelAnalysis } from '../analysis/transcribe.js';
import { audioHost, ensureGestureUnlocked, showGestureGate } from '../audio/host.js';
import { stopSequencePlayback } from '../audio/playback.js';
import { startSpectrum, stopSpectrum } from '../audio/waveform.js';
import { applyMidiOptions, history, pushHistory, scoreFields, updateUndoRedoUI } from '../editor/history.js';
import { redrawTimeline, tl } from '../editor/timeline.js';
import { refreshSeqExportLinks, resetAudioDownloads, resetOriginalMedia } from './downloads.js';
import { decodeSelectedFile, detectFileKind, isMediaKind, rejectFileSelection } from './media.js';
import { getSelectedMidiTrackIndices, midiFileSignature, midiToNoteSeq, parseMidiFile, populateMidiTrackSelect } from './midi.js';
import { credit, deriveTitleFromFilename, renderScoreFromCurrentSeq } from '../score/view.js';
import { session } from '../session.js';
import { $, setStatus } from '../ui/common.js';
import { refreshResultPanels, updateActionButtons } from '../ui/results.js';

function beginLoad(input, file) {
  const selection = ++session.audioLoadId;
  session.decodedBuffer = null;
  cancelAnalysis();
  stopSequencePlayback(true);
  $('btnPlayOriginal').disabled = true;
  return () => selection === session.audioLoadId && input.files?.[0] === file;
}

function clearImportedState() {
  stopSpectrum();
  resetOriginalMedia();
  resetAudioDownloads();
  session.noteSeq = [];
  session.chordSeq = [];
  session.activeScoreMeta = session.lastMidiObj = session.lastMidiFileSig = null;
  session.midiTempoBpm = 120;
  applyMidiOptions();
  credit('Untitled');
  for (const id of scoreFields) $(id).value = '';
  $('selMidiTrack').disabled = true;
  $('selMidiTrack').innerHTML = '<option value="-1" selected>全部轨道</option>';
  $('btnScoreRender').disabled = true;
  $('renderMeta').textContent = '—';
  tl.selectedIndex = -1;
  tl.drag = null;
  tl.scrollX = 0;
  history.past.length = history.future.length = 0;
  history.current = null;
  updateUndoRedoUI();
  refreshSeqExportLinks();
  refreshResultPanels();
  updateActionButtons();
  redrawTimeline();
}

function noMidiNotes() {
  return $('includeMidiDrums') && !$('includeMidiDrums').checked
    ? '未找到可导入音符；如需鼓音请勾选包含第 10 通道。'
    : '未找到可导入音符，请检查轨道选择。';
}

function bindImports() {
  for (const midi of [false, true]) {
    const input = $(midi ? 'midiInput' : 'fileInput');
    const meta = $(midi ? 'midiMeta' : 'fileMeta');
    const button = $(midi ? 'btnLoadMidi' : 'btnDecode');
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return;
      const current = beginLoad(input, file);
      $('btnDecode').disabled = $('btnLoadMidi').disabled = true;
      $(midi ? 'fileInput' : 'midiInput').value = '';
      $('fileMeta').textContent = '未选择文件';
      $('midiMeta').textContent = '未选择 MIDI';
      $('fileMeta').dataset.state = $('midiMeta').dataset.state = 'empty';
      clearImportedState();
      setStatus('检查文件…', 0);
      const kind = await detectFileKind(file);
      if (!current()) return;
      if (midi ? kind !== 'midi' : !isMediaKind(kind)) {
        const reason = midi
          ? (isMediaKind(kind) ? `这是音频或视频：${file.name}。请使用「选择音频或视频」，不是「选择 MIDI」。` : `文件不是 MIDI：${file.name}。请上传 .mid/.midi。`)
          : (kind === 'midi' ? `检测到 MIDI 文件：${file.name}。请使用「选择 MIDI」。` : `不支持该文件类型：${file.name}。请选择 MP3、WAV、FLAC、Ogg、MP4/M4A 或 WebM。`);
        rejectFileSelection(input, meta, reason);
        return;
      }
      meta.textContent = `${file.name} (${(file.size/1024/1024).toFixed(2)} MB)`;
      button.disabled = false;
      button.click();
    });
  }

  $('btnLoadMidi').addEventListener('click', async () => {
    const input = $('midiInput'), file = input.files?.[0];
    if (!file || $('btnLoadMidi').disabled) return;
    const current = beginLoad(input, file);
    $('btnLoadMidi').disabled = true;
    $('midiMeta').dataset.state = 'loading';
    try {
      const kind = await detectFileKind(file);
      if (!current()) return;
      if (kind !== 'midi') throw new Error('文件不是 MIDI，请重新选择 .mid/.midi。');
      credit(deriveTitleFromFilename(file.name));
      setStatus('解析 MIDI…', 8);

      const sig = midiFileSignature(file);
      if (!session.lastMidiObj || sig !== session.lastMidiFileSig) {
        const midi = await parseMidiFile(file, current);
        if (!current()) return;
        session.lastMidiObj = midi;
        session.lastMidiFileSig = sig;
        const tempo = midi.header?.tempos?.[0]?.bpm || midi.header?.tempo;
        session.midiTempoBpm = Number.isFinite(tempo) && tempo > 0 ? tempo : 120;
        $('scoreZoom').value = '0.85';
        populateMidiTrackSelect(midi);
      }
      $('selMidiTrack').disabled = false;

      // Build note sequence from selected tracks (multi-select)
      const trackSel = getSelectedMidiTrackIndices();
      session.activeScoreMeta = session.lastMidiObj.scoreMeta;
      session.noteSeq = midiToNoteSeq(session.lastMidiObj, trackSel);
      session.chordSeq = [];

      // Meta for panels/history
      const durationSec = session.noteSeq.reduce((mx,n)=>Math.max(mx, n.start + n.dur), 0);
      const meta = {
        source: 'midi',
        durationSec: Number(durationSec.toFixed(3)),
        tempoBpm: Number((session.midiTempoBpm || 120).toFixed(2)),
        notes: session.noteSeq.length,
      };

      pushHistory('加载 MIDI');
      history.current.meta = meta;
      $('renderMeta').textContent = `MIDI：导入 ${session.noteSeq.length} 音 / tempo ${meta.tempoBpm} BPM`;

      refreshResultPanels(meta);
      redrawTimeline();
      updateActionButtons();
      $('midiMeta').dataset.state = 'loaded';
      if (session.noteSeq.length) {
        document.dispatchEvent(new CustomEvent('transcription-ready', { detail:'midi' }));
        const notes = session.noteSeq;
        const rendered = await renderScoreFromCurrentSeq();
        // The MIDI remains editable, but keep any score failure (or newer status) visible.
        if (!rendered || !current() || notes !== session.noteSeq) return;
      }
      setStatus((meta.notes ? `MIDI 已加载：导入 ${meta.notes} 音` : noMidiNotes()) + (session.lastMidiObj.metaWarning || ''), 100);
    } catch (e) {
      if (current()) {
        $('midiMeta').dataset.state = 'error';
        setStatus('加载 MIDI 失败：' + (e?.message || e), 0);
      }
    } finally {
      if (current()) $('btnLoadMidi').disabled = false;
    }
  });
  $('selMidiTrack').addEventListener('change', async () => {
    if (!session.lastMidiObj || $('selMidiTrack').disabled) return;
    // Normalize multi-select rules and rebuild sequence
    const trackSel = getSelectedMidiTrackIndices();
    session.activeScoreMeta = session.lastMidiObj.scoreMeta;
    session.noteSeq = midiToNoteSeq(session.lastMidiObj, trackSel);
    session.chordSeq = [];
    pushHistory('更新 MIDI 轨道选择');
    refreshResultPanels({ source: 'midi', durationSec: session.noteSeq.reduce((mx,n)=>Math.max(mx, n.start + n.dur), 0), tempoBpm: session.midiTempoBpm, notes: session.noteSeq.length });
    redrawTimeline();
    updateActionButtons();
    if (session.noteSeq.length) await renderScoreFromCurrentSeq();
    else setStatus(noMidiNotes(), 0);
  });
  $('btnDecode').addEventListener('click', async () => {
    const input = $('fileInput'), file = input.files?.[0];
    if (!file || $('btnDecode').disabled) return;
    const current = beginLoad(input, file);
    $('btnDecode').disabled = true;
    $('fileMeta').dataset.state = 'loading';
    try {
      // A manual re-decode of the same file must also invalidate old results.
      if (session.originalObjectUrl || history.current) clearImportedState();
      credit(deriveTitleFromFilename(file.name));
      const kind = await detectFileKind(file);
      if (!current()) return;
      if (!isMediaKind(kind)) throw new Error('无法解码该文件类型，请改选本机可解码的音频或视频。');
      await decodeSelectedFile(file, kind, current);
      if (current()) $('fileMeta').dataset.state = 'loaded';
    } catch (error) {
      if (current()) {
        $('fileMeta').dataset.state = 'error';
        setStatus('❌ 解码失败: ' + (error?.message || error), 0);
      }
    } finally {
      if (current()) $('btnDecode').disabled = false;
    }
  });

  $('btnPlayOriginal').addEventListener('click', async () => {
    const a = $('audioOriginal');
    try {
      if (!await ensureGestureUnlocked()) { showGestureGate(); return; }
      if (a !== $('audioOriginal')) return;
      if (audioHost.mediaEl !== a) {
        audioHost.attachMediaElementForSpectrum(a);
        startSpectrum();
      }
      // if stuck/not loaded, force reload
      if (a.readyState === 0 || !isFinite(a.duration)) {
        try { a.load(); } catch (e) {}
      }
      await a.play();
    } catch (e) {
      // iOS Safari can get into a stuck state: re-assign src then load
      try {
        if (session.originalObjectUrl && a === $('audioOriginal')) {
          a.pause();
          a.src = session.originalObjectUrl;
          a.load();
          if (!await ensureGestureUnlocked()) { showGestureGate(); return; }
          if (a === $('audioOriginal')) await a.play();
          return;
        }
      } catch (e2) {}
      showGestureGate();
    }
  });
}

export { bindImports };
