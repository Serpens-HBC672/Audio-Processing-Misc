import { clamp } from '../ui/common.js';

function pianoRelease(midi, sustain) {
  // Bass strings ring out longer than the treble, with or without pedal.
  const bass = clamp((108 - midi) / 87, 0, 1);
  return sustain ? .75 + .38 * bass : .10 + .08 * bass;
}

// The last onset need not be the last release, especially across tracks.
function sequenceEnd(seq) {
  return seq.reduce((end, n) => Math.max(end, n.start + n.dur), 0);
}

export { pianoRelease, sequenceEnd };
