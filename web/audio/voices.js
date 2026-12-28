import { pianoRelease } from './duration.js';
import { audioHost } from './host.js';
import { SamplePiano } from './sampler.js';
import { $, clamp, midiToFreq } from '../ui/common.js';

async function ensurePianoBank() {
  const piano=audioHost.samplePiano ??= new SamplePiano(audioHost.ensure());
  if (!piano.loaded) await piano.load();
  return piano;
}

// One tuned oscillator per key, including in dense/offline mode. Cache a
// bounded set of band-limited waveforms, with extra upper partials for bass.
const pianoTimbres = new WeakMap();
function pianoTimbre(ctx, midi, velocity) {
  let bank = pianoTimbres.get(ctx);
  if (!bank) {
    bank = { waves: new Map(), hammer: null };
    pianoTimbres.set(ctx, bank);
  }
  const bass = midi < 48, strength = Math.round(velocity * 7);
  const key = (bass ? 8 : 0) + strength;
  if (!bank.waves.has(key)) {
    const bright = .35 + .65 * strength / 7;
    const partials = bass ? [.36,.27,.22,.17,.14,.11,.08,.05,.03,.02] : [.27,.15,.08,.05,.025];
    const imag = Float32Array.of(0, 1, ...partials.map(x => x * bright));
    bank.waves.set(key, ctx.createPeriodicWave(new Float32Array(imag.length), imag));
  }
  return { bank, wave: bank.waves.get(key) };
}

function hammerBuffer(ctx, bank) {
  if (!bank.hammer) {
    const buffer = ctx.createBuffer(1, Math.round(ctx.sampleRate * .01), ctx.sampleRate);
    const samples = buffer.getChannelData(0);
    let seed = 1;
    for (let i = 0; i < samples.length; i++) {
      seed = Math.imul(1664525, seed) + 1013904223 | 0;
      samples[i] = .075 * (seed / 2147483648) * (1 - i / samples.length) ** 2;
    }
    bank.hammer = buffer;
  }
  return bank.hammer;
}

function triggerSynth(context, destination, midi, when, dur, vel, sustain=false, releaseOverride=null, fast=false) {
  const freq = midiToFreq(midi), v = clamp(vel ?? .8, 0, 1);
  const { bank, wave } = pianoTimbre(context, midi, v);
  const src = context.createOscillator();
  const gain = context.createGain();
  src.setPeriodicWave(wave);
  src.frequency.setValueAtTime(freq, when);

  let filter = null, hammer = null;
  if (!fast) {
    filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.setValueAtTime(.5, when);
    const limit = context.sampleRate * .46;
    filter.frequency.setValueAtTime(Math.min(limit, freq*3 + 1400 + 10500*v*v), when);
    filter.frequency.exponentialRampToValueAtTime(Math.min(limit, freq*(1.8+v) + 220 + 500*v), when + .28);
    hammer = context.createBufferSource();
    hammer.buffer = hammerBuffer(context, bank);
    hammer.connect(filter);
    hammer.start(when);
    src.connect(filter).connect(gain);
  } else src.connect(gain);
  gain.connect(destination);

  const attack = .003, peak = Math.max(.0001, v ** 1.4);
  const rate = .72 * 2 ** ((midi - 21) / 34); // shorter decay in the upper register
  // An interactive press has no scheduled key-up. Stop only at inaudibility
  // or when the matching pointer releases it, whichever comes first.
  const hold = Math.min(Math.max(.03, dur) - attack, Math.log(peak / .00001) / rate);
  const end = when + attack + hold;
  const release = releaseOverride ?? pianoRelease(midi, sustain);
  gain.gain.setValueAtTime(.00001, when);
  gain.gain.linearRampToValueAtTime(peak, when + attack);
  gain.gain.exponentialRampToValueAtTime(Math.max(.00001, peak * Math.exp(-rate*hold)), end);
  gain.gain.exponentialRampToValueAtTime(.00001, end + release);
  const stopAt = end + release + .01;
  src.start(when);
  src.stop(stopAt);
  return { src, gain, filter, hammer, when, stopAt };
}

function triggerFastSynth(context, destination, midi, when, dur, vel) {
  return triggerSynth(context, destination, midi, when, dur, vel, false, .08, true);
}

function triggerPianoVoice(context, destination, midi, when, dur, vel, sustain=false, releaseOverride=null) {
  const instrument = $('selInstrument').value;
  if (instrument === 'sample' && audioHost.samplePiano?.loaded) {
    return audioHost.samplePiano.trigger(context, destination, midi, when, dur, vel, sustain, releaseOverride);
  }
  return triggerSynth(context, destination, midi, when, dur, vel, sustain, releaseOverride);
}

export { ensurePianoBank, triggerFastSynth, triggerPianoVoice, triggerSynth };
