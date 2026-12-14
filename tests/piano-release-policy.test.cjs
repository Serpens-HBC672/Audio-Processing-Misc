// Exercise the page's release paths and real preview scheduler without network or wall-clock delays.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../index_optimized_v6.html'), 'utf8');
const section = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
const {AudioHost, pianoRelease} = vm.runInNewContext(
  section('class AudioHost', 'const audioHost = new AudioHost') +
  section('function pianoRelease(', 'const pianoTimbres') + '\n({AudioHost, pianoRelease})', {clamp});

test('all 88 keys ring out longer in the bass, with or without pedal', () => {
  for (const sustain of [false, true]) {
    for (let midi = 21; midi <= 108; midi++) {
      const tail = pianoRelease(midi, sustain);
      assert.ok(tail > 0 && Number.isFinite(tail));
      if (midi > 21) assert.ok(tail < pianoRelease(midi - 1, sustain));
      if (sustain) assert.ok(tail > pianoRelease(midi, false));
    }
    assert.equal(pianoRelease(0, sustain), pianoRelease(21, sustain));
    assert.equal(pianoRelease(127, sustain), pianoRelease(108, sustain));
  }
});

function heldVoice(host, gain) {
  const stops = [];
  const src = {stop: at => stops.push(at), disconnect() {}};
  const voice = {src, gain: {gain}, when: 1, stopAt: Infinity, stops};
  host.track(voice);
  return voice;
}

test('release anchors a positive ramp even without cancelAndHoldAtTime', () => {
  const host = new AudioHost();
  host.ctx = {currentTime: 2, state: 'running'};
  for (const value of [0, -1, NaN, Infinity, .4]) {
    const events = [];
    const voice = heldVoice(host, {
      value, cancelScheduledValues: t => events.push(['cancel', t]),
      cancelAndHoldAtTime: value === 0 ? () => events.push(['held-zero']) : undefined,
      setValueAtTime: (v, t) => events.push(['set', v, t]),
      exponentialRampToValueAtTime: (v, t) => events.push(['ramp', v, t])
    });
    host.release(voice, .25);
    assert.deepEqual(events, [['cancel', 2], ['set', value === .4 ? .4 : .00001, 2], ['ramp', .00001, 2.25]]);
    assert.deepEqual(voice.stops, [2.26]);
    assert.ok(host.activeVoices.has(voice));
    voice.src.onended();
    assert.equal(host.activeVoices.size, 0);
  }
});

test('one broken envelope cannot keep a voice alive or prevent other stops', () => {
  const host = new AudioHost();
  host.ctx = {currentTime: 2, state: 'running'};
  const fail = () => { throw Error('automation failed'); };
  const broken = [
    heldVoice(host, {value: .3, cancelAndHoldAtTime: fail}),
    heldVoice(host, {value: .3, cancelAndHoldAtTime() {}, exponentialRampToValueAtTime: fail}),
    heldVoice(host, {value: 0, cancelScheduledValues: fail})
  ];
  const good = heldVoice(host, {value: .3, cancelAndHoldAtTime() {}, exponentialRampToValueAtTime() {}});
  good.stopAt = 2.01;
  host.stopAllVoices();
  for (const voice of broken) {
    assert.deepEqual(voice.stops, [2]);
    assert.equal(voice.src.onended, null);
  }
  assert.deepEqual(good.stops, [2.01]); // never postpone an earlier stop
  assert.deepEqual([...host.activeVoices], [good]);
});

// Advance the real scheduler by its own tick interval. Only the audio clock,
// voice lifetimes (sample envelopes) and UI are simulated, not mode selection.
async function preview(seq) {
  const ctx = {state: 'running', currentTime: 0};
  const host = new AudioHost();
  host.ctx = ctx;
  host.master = {};
  const modes = [];
  const trigger = fast => (_, dest, midi, when, dur, vel, sustain) => {
    modes.push(fast);
    const stopAt = when + dur + (fast ? .08 : pianoRelease(midi, sustain)) + .01;
    return {src: {stop() {}, disconnect() {}}, stopAt, when};
  };
  const noop = () => {};
  const {playSequence, playback, playbackTick, preparePlaybackSeq} = vm.runInNewContext(
    section('function sequenceEnd(', '// ---------- Offline render') +
    section('const seqHighlightTimers', '// ---------- Timeline editor') +
    '\n({playSequence, playback, playbackTick, preparePlaybackSeq})', {
      audioHost: host, triggerFastSynth: trigger(true), triggerPianoVoice: trigger(false),
      ensureGestureUnlocked: async () => true, document: {hidden: false}, $: noop,
      setInterval: noop, clearInterval: noop, setTimeout: noop, clearTimeout: noop,
      sequenceKeys: new Map(), fall: {}, startFallAnimation: noop, stopFallAnimation: noop,
      setStatus: noop
    });
  await playSequence(seq);
  const {stats} = preparePlaybackSeq(seq);
  for (let i = 0; playback.idx < playback.seq.length; i++) {
    assert.ok(i < 20000, 'preview must advance');
    ctx.currentTime = i * playback.tickMs / 1000;
    for (const v of host.activeVoices) if (v.stopAt <= ctx.currentTime) v.src.onended();
    playbackTick(ctx);
  }
  assert.equal(modes.length, stats.kept);
  return {modes, stats};
}

test('a burst and sustained overload get protection; the quiet ending gets its original instrument back', async () => {
  const seq = Array.from({length: 400}, (_, i) => ({start: i * .01, midi: 45 + i % 24, dur: 4}));
  for (let i = 0; i < 20; i++) seq.push({start: 5, midi: 50 + i, dur: .3});
  seq.push({start: 12, midi: 60, dur: .5});
  const {modes, stats} = await preview(seq);
  assert.equal(stats.dropped, 6); // unchanged 14-note/10 ms guard
  assert.ok(modes.slice(0, 14).every(fast => !fast));
  assert.ok(modes.slice(100, 400).every(Boolean));
  assert.equal(modes.at(-1), false);
});

test('checked-in MIDI: a high average rate no longer replaces the instrument for the whole song', async t => {
  const dir = path.join(__dirname, 'assets/MIDI');
  const {MiniMidi, midiToNoteSeq} = vm.runInNewContext(
    section('class MiniMidi {', 'const Midi = MiniMidi;') +
    section('function midiToNoteSeq(', '// ---------- Utilities') + '\n({MiniMidi, midiToNoteSeq})',
    {TextDecoder, TextEncoder, clamp, $: () => ({checked: false, value: 'auto'})});
  const files = [
    'Love Story - Taylor Swift.midi',
    'Love Story - Taylor Swift - Solo Piano.mid',
    'Crust King Khann - Christopher Larkin (Silksong).mid',
    'Hollow Knight_ Silksong OST - Widow.mid',
    'Strive - Christopher Larkin (Silksong).mid'
  ];
  for (const file of files) {
    const seq = midiToNoteSeq(new MiniMidi(fs.readFileSync(path.join(dir, file))));
    const {modes, stats} = await preview(seq);
    const fast = modes.filter(Boolean).length;
    t.diagnostic(file + ': ' + fast + '/' + stats.kept + ' lightweight, ' + stats.dropped + ' capped');
    assert.ok(fast < stats.kept / 2, file);
    if (file.includes('Solo Piano')) assert.equal(fast, 0, file);
    if (file.startsWith('Love Story')) assert.ok(fast < stats.kept * .05, file);
    if (file.startsWith('Crust')) assert.ok(fast > 0, file);
  }
});
