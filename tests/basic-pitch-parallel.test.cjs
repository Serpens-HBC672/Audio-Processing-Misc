const test = require('node:test');
const assert = require('node:assert/strict');
const analysis = require('../src/analysis.cjs');
const basic = import('../tools/basic-pitch.mjs');

function stereo(n, sample, offset = 0) {
  const bytes = Buffer.alloc(n * 8 + offset).subarray(offset);
  const channels = [new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    const [a, b] = sample(i);
    channels[0][i] = a;
    channels[1][i] = b;
    bytes.writeFloatLE(a, 8*i);
    bytes.writeFloatLE(b, 8*i+4);
  }
  return {bytes, channels};
}

test('interleaved PCM matches prepTask for stereo, phase cancellation and unaligned input', async () => {
  const {downmix} = await basic;
  for (const [k, offset] of [[1, 0], [0, 0], [-.4, 0], [-1, 0], [-1.05, 1], [-.95, 0], [.75, 1]]) {
    const {bytes, channels} = stereo(25177, i => {
      const v = Math.sin(i*.01) * .7;
      return [v, k*v];
    }, offset);
    const expected = analysis.TASKS.prep({chs:channels, sr:22050,
      opts:{targetSr:22050, algo:'bp'}}).res.samples;
    assert.deepEqual(downmix(bytes), expected);
    assert.deepEqual(downmix(bytes, true), expected);
  }
  assert.deepEqual(downmix(Buffer.alloc(8)), new Float32Array(1));
  assert.throws(() => downmix(Buffer.alloc(9)), /stereo/);
});

test('short clips, CPU and memory constraints cap Basic Pitch threads', async () => {
  const {threadCount} = await basic;
  const long = 22050 * 600, free = 2**30;
  assert.equal(threadCount(22050*10, '4', 8, free), 1);
  assert.equal(threadCount(long, '1', 8, free), 1);
  assert.equal(threadCount(long, '12', 2, free), 2);
  assert.equal(threadCount(long, '12', 32, free), 8);
  assert.equal(threadCount(long, '4', 8, 64*2**20), 1);
  for (const bad of ['0', '-1', '1.5', '2x']) assert.throws(() => threadCount(long, bad), /PIANO_THREADS/);
});

test('single and multi-threaded inference match full overlapping windows and global note decoding', async t => {
  const {transcribePCM} = await basic;
  // Repeated isolated A4 test pulse with a tail that crosses window boundaries.
  const n = 22050*13 + 287;
  const {bytes, channels} = stereo(n, i => {
    const v = Math.sin(i * Math.PI * 2 * 440 / 22050) * .4 * Math.exp(-(i % 14153) / 4300);
    return [v, v*.85];
  });
  const opts = {onset:.5, frame:.3, minLen:11, melodia:true};
  const one = await transcribePCM(bytes, opts, true, '1');
  assert.equal(one.threads, 1);
  const audio = analysis.TASKS.prep({chs:channels, sr:22050,
    opts:{targetSr:22050, algo:'bp'}}).res.samples;
  const raw = analysis.TASKS.bpwin({audio, base:0, w0:0, w1:analysis.bpWindowCount(n)}).res;
  const reference = analysis.TASKS.bpnotes({...raw, len:n, opts, playable:true}).res;
  assert.ok(reference.seq.some(note => note.midi === 69));
  assert.deepEqual(one.result, reference);
  const many = await transcribePCM(bytes, opts, true, '2');
  t.diagnostic('effective threads: ' + many.threads);
  assert.equal(one.engine, many.engine);
  assert.deepEqual(many.result, reference);
});
