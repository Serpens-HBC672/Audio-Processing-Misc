// ---------- Utilities ----------
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const NOTE_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const MIDI_A0 = 21;
const MIDI_C8 = 108;

function midiToFreq(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }
function freqToMidi(freq) { return Math.round(69 + 12 * Math.log2(freq / 440)); }
function midiToName(m) { const name = NOTE_NAMES[m % 12]; const oct = Math.floor(m / 12) - 1; return `${name}${oct}`; }

function median(arr) {
  if (!arr.length) return 0;
  const a = Array.from(arr).sort((x,y)=>x-y);
  const mid = Math.floor(a.length/2);
  return (a.length % 2) ? a[mid] : 0.5*(a[mid-1]+a[mid]);
}

function setStatus(text, pct=null) {
  const status = $('status');
  const transient = pct != null && pct > 20 && pct < 99;
  status.setAttribute('aria-live', transient ? 'off' : 'polite');
  if (status.textContent !== text) status.textContent = text;
  if (pct == null) return;
  $('progress').style.width = `${clamp(pct, 0, 100)}%`;
  $('progress').setAttribute('aria-valuenow', String(Math.round(clamp(pct,0,100))));
}

export { $, NOTE_NAMES, clamp, midiToFreq, midiToName, setStatus };
