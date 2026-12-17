const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const html = fs.readFileSync('index_optimized_v6.html', 'utf8').replace(/\r/g, '');
const worker = vm.createContext({postMessage(){}, performance});
vm.runInContext(html.match(/const WORKER_SRC = `\n([\s\S]*?)\n`;/)[1], worker);

// Exercise the actual frame path (including analysis window and DC removal).
function detect(algo, sr, samples, minFreq = 55) {
  const data = worker.TASKS.pitch({algo, sr, samples, nF:1, hop:samples.length,
    frameSize:samples.length, minFreq, maxFreq:1400, yinThr:0.12, rms:[0.3], thr:0.02}).res;
  return {midi:data.midi[0], confidence:data.conf[0], hz:worker.OUT[0]};
}
function tone(sr, n, hz, count=1) {
  return Float32Array.from({length:n}, (_, i) => {
    let sample = 0.1;
    for (let h=1; h<=count; h++) sample += (0.8/count) * Math.sin(2*Math.PI*h*hz*i/sr);
    return sample;
  });
}

test('YIN retains a 55 Hz bass note with DC offset and rejects silent or constant frames', () => {
  const r = detect('yin', 11025, tone(11025, 1024, 55));
  assert.equal(r.midi, 33);
  assert(Math.abs(r.hz - 55) < 0.01 && r.confidence > 0.99);
  for (const level of [0, 0.2]) {
    assert.equal(detect('yin', 11025, new Float32Array(1024).fill(level), 10).midi, 0);
    assert.equal(worker.Y_k, 512, 'search no more than half a frame');
  }
});

test('HPS chooses the 110 Hz fundamental rather than its second harmonic', () => {
  const r = detect('fft', 11025, tone(11025, 2048, 110, 8));
  assert.equal(r.midi, 45);
  assert(Math.abs(r.hz - 110) < 0.2 && r.confidence > 0.85);
});

test('HPS follows a single partial above sr/8 and a low sine at the fast preset', () => {
  for (const midi of [45, 69, 85, 88]) {
    const hz = 440 * 2 ** ((midi-69)/12);
    const r = detect('fft', 8000, tone(8000, 1024, hz), 80);
    assert.equal(r.midi, midi);
    assert(Math.abs(r.hz - hz) < 0.2);
  }
});

test('HPS does not turn deterministic broadband noise into confident pitches', () => {
  let seed = 23;
  const random = () => (seed = (1664525*seed + 1013904223) >>> 0) / 2147483648 - 1;
  for (let i=0; i<100; i++) {
    const r = detect('fft', 8000, Float32Array.from({length:1024}, random), 80);
    assert.equal(r.midi, 0);
    assert.equal(r.confidence, 0);
  }
});
