import { $ } from '../ui/common.js';

const Midi = window.PianoMidi.MiniMidi;

function midiFileSignature(file) {
  return file ? `${file.name}|${file.size}|${file.lastModified}` : '';
}

async function parseMidiFile(file, current) {
  const ab = await file.arrayBuffer();
  if (!current()) return null;
  const midi = new Midi(ab);
  try { midi.scoreMeta = ScoreKernel.readMidiMeta(ab); }
  catch (error) {
    console.warn('谱面元数据读取失败，使用 MIDI 头信息', error);
    midi.scoreMeta = ScoreKernel.normalizeMeta(midi.header);
    midi.metaWarning = '；已按音轨速度和拍号读取，部分乐谱元数据不可用';
  }
  // Commit the cache and tempo only after the caller rechecks the load token.
  return midi;
}

function populateMidiTrackSelect(midi) {
  const sel = $('selMidiTrack');
  sel.innerHTML = '';

  const optAll = document.createElement('option');
  optAll.value = '-1';
  optAll.textContent = '全部轨道';
  optAll.selected = true;
  sel.appendChild(optAll);

  midi.tracks.forEach((t, i) => {
    const opt = document.createElement('option');
    const name = (t.name && t.name.trim()) ? t.name.trim() : `Track ${i + 1}`;
    opt.value = String(i);
    const drums = t.notes.filter(n => n.channel === 9).length;
    const label = drums ? `，第 10 通道鼓音 ${drums}` : '';
    const repaired = t.shortened ? `，未闭合组限长 ${t.shortened}` : '';
    opt.textContent = `${i + 1}: ${name}（${t.notes.length} 音${label}${repaired}）`;
    sel.appendChild(opt);
  });
  sel.disabled = false;
}

function normalizeMidiTrackSelection(sel) {
  // A multiple select reports the new selection, not which option changed.
  // Use the previous "all" state to distinguish adding All from adding a track.
  const tracks = Array.from(sel.options).filter(o => o.value !== '-1');
  const all = sel.querySelector('option[value="-1"]');
  if (!all) return;
  const count = tracks.filter(o => o.selected).length;
  const choseAll = all.selected && all.dataset.wasSelected === 'false';
  all.selected = choseAll || count === 0 || count === tracks.length;
  if (all.selected) for (const o of tracks) o.selected = false;
  all.dataset.wasSelected = String(all.selected);
}

function getSelectedMidiTrackIndices() {
  const sel = $('selMidiTrack');
  if (!sel) return [-1];
  normalizeMidiTrackSelection(sel);
  const selected = Array.from(sel.selectedOptions).map(o => Number(o.value)).filter(v => Number.isFinite(v));
  if (!selected.length) return [-1];
  if (selected.includes(-1)) return [-1];
  // de-dup + sort
  return Array.from(new Set(selected)).sort((a,b)=>a-b);
}

function midiToNoteSeq(midi, trackSel) {
  return window.PianoMidi.midiToNoteSeq(midi, trackSel, {
    includeDrums: $('includeMidiDrums').checked,
    hands: $('selMidiHands').value,
  });
}

export { Midi, getSelectedMidiTrackIndices, midiFileSignature, midiToNoteSeq, parseMidiFile, populateMidiTrackSelect };
