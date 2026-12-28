import { clamp } from '../ui/common.js';

// ---------- Post: chord accompaniment enrichment (only when notes are too sparse) ----------
const CHORD_INTERVALS = {
  maj: [0,4,7],
  min: [0,3,7],
  dim: [0,3,6],
  aug: [0,4,8],
  maj7: [0,4,7,11],
  '7': [0,4,7,10],
  min7: [0,3,7,10],
  m7b5: [0,3,6,10],
  dim7: [0,3,6,9]
};

function enrichWithChordsIfSparse(seq, chords, meta) {
  if (!seq?.length || !chords?.length || !meta?.durationSec) return seq;
  const density = seq.length / Math.max(1e-6, meta.durationSec);
  if (density >= 2.5) return seq; // not sparse

  // Pick a musically reasonable register to avoid "全是低音": root around C3..B3.
  // Then place 3rd/5th(/7th) around C4..B4.
  const added = [];
  for (const c of chords) {
    if (!c || c.name == null || c.rootPc == null) continue;
    const ints = CHORD_INTERVALS[c.name];
    if (!ints) continue;

    const rootMidi = 48 + (c.rootPc % 12); // C3 base
    const start = Math.max(0, c.start);
    const dur = Math.max(0.12, c.dur);

    // Root (slightly stronger)
    added.push({ midi: clamp(rootMidi, 21, 108), start, dur, vel: 0.40 });

    // Other tones one octave up to keep it brighter
    for (let i = 1; i < ints.length; i++) {
      const m = rootMidi + 12 + ints[i];
      added.push({ midi: clamp(m, 21, 108), start, dur, vel: 0.28 });
    }
  }

  if (!added.length) return seq;

  const out = seq.concat(added);
  out.sort((a,b)=>a.start-b.start || a.midi-b.midi);
  return out;
}

export { enrichWithChordsIfSparse };
