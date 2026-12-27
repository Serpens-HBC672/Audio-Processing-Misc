const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
function midiToNoteSeq(midi, trackSel = [-1], options = {}) {
      const seq = [];
      const includeDrums = options.includeDrums ?? false;
      const mode = options.hands ?? 'auto';
      const trackIndices = Array.isArray(trackSel) ? trackSel : [Number(trackSel)];
      const tracks = trackIndices.includes(-1) ? midi.tracks : trackIndices.map(i => midi.tracks[i]).filter(Boolean);
      const melodic = tracks.filter(t => t.notes.some(n => n.channel !== 9));
      const hands = new Map();
      if (melodic.length === 2 && mode !== 'none') {
        const [first, second] = melodic;
        let hand = mode;
        if (mode === 'auto' && first.piano && second.piano) {
          const hint = t => /左手|\b(left|lh)\b/i.test(t.name) ? 'left' :
            /右手|\b(right|rh)\b/i.test(t.name) ? 'right' : null;
          const average = t => {
            const notes = t.notes.filter(n => n.channel !== 9);
            return notes.reduce((sum,n) => sum+n.midi,0) / notes.length;
          };
          const a = hint(first), b = hint(second);
          if (a !== b) hand = a || (b === 'right' ? 'left' : 'right');
          else if (!a) hand = average(first) >= average(second) ? 'right' : 'left';
        }
        if (hand === 'left' || hand === 'right') {
          hands.set(first, hand);
          hands.set(second, hand === 'right' ? 'left' : 'right');
        }
      }
      for (const t of tracks) {
        for (const n of t.notes) {
          if (n.channel === 9 && !includeDrums) continue;
          if (options.strictPiano && (n.midi<21 || n.midi>108 || n.duration<=0)) continue;
          const m = clamp(Math.round(n.midi), 21, 108);
          const start = Math.max(0, Number(n.time) || 0);
          const dur = options.strictPiano ? n.duration : Math.max(0.03, Number.isFinite(n.duration) ? n.duration : 0.12);
          const vel = options.strictPiano ? n.velocity : clamp(Number(n.velocity ?? 0.8), 0.05, 1);
          const note = {midi:m, start, dur, vel, channel:n.channel};
          if (n.channel !== 9 && hands.has(t)) note.hand = hands.get(t);
          seq.push(note);
        }
      }
      seq.sort((a,b)=>a.start-b.start || a.midi-b.midi);
      return seq;
    }
module.exports = midiToNoteSeq;
