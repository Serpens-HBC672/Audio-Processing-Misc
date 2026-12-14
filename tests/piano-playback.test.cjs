// Test the actual page module, without contacting a CDN or decoding an entire bank.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const html = fs.readFileSync('index_optimized_v6.html', 'utf8');
const section = (start, end) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));
const ok = {ok: true, arrayBuffer: async () => new ArrayBuffer(16)};
const makePiano = (fetch, decodeAudioData, schedule = setTimeout) => {
  const SamplePiano = vm.runInNewContext(
    section('const SALAMANDER_BASE', 'function pianoRelease') + '\nSamplePiano',
    {fetch, AbortController, DOMException, setTimeout: schedule, clearTimeout});
  return new SamplePiano({decodeAudioData});
};

test('sample bank uses Salamander sharp names, a shared Promise and at most four downloads', async () => {
  const urls = [], progress = [];
  let active = 0, peak = 0;
  const piano = makePiano(async url => {
    urls.push(url);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    --active;
    return ok;
  }, (bytes, resolve) => resolve({length: 16}));
  const first = piano.load(p => progress.push(p));
  assert.equal(piano.load(), first);
  assert.equal(piano.loaded, false);
  await first;
  assert.equal(peak, 4);
  assert.equal(new Set(urls).size, 30);
  assert(urls.every(x => /^https:\/\/tonejs\.github\.io\/audio\/salamander\/[ACDF]s?\d\.mp3$/.test(x)));
  for (const name of ['Ds1', 'Fs1', 'Ds7', 'Fs7']) assert(urls.some(x => x.endsWith('/'+name+'.mp3')));
  assert.deepEqual(progress, Array.from({length: 30}, (_, i) => (i + 1) / 30));
  assert.equal(piano.buffers.size, 30);
  assert.equal(piano.loaded, true);
  await piano.load();
  assert.equal(urls.length, 30);
});

test('a partial bank is never committed; HTTP and dual callback/Promise failures can be retried', async () => {
  let mode = '404';
  const piano = makePiano(async url => mode === '404' && url.endsWith('/Ds1.mp3') ? {status: 404} : ok,
    (bytes, resolve, reject) => {
      if (mode === 'corrupt') {
        const error = Error('bad audio');
        reject(error);
        return Promise.reject(error);
      }
      return Promise.resolve({length: 16});
    });
  await assert.rejects(piano.load(), /404/);
  mode = 'corrupt';
  await assert.rejects(piano.load(), /bad audio/);
  assert.equal(piano.loaded, false);
  assert.equal(piano.buffers.size, 0);
  mode = 'ok';
  await piano.load();
  assert.equal(piano.buffers.size, 30);
});

test('dispose cancels in-flight decoding without publishing late results', async () => {
  const callbacks = [], progress = [];
  const piano = makePiano(async () => ok, (_, resolve) => { callbacks.push(resolve); });
  const loading = piano.load(p => progress.push(p));
  await new Promise(r => setImmediate(r));
  assert.equal(callbacks.length, 4);
  piano.dispose();
  await assert.rejects(loading, {name: 'AbortError'});
  callbacks.forEach(resolve => resolve({length: 16}));
  await new Promise(r => setImmediate(r));
  assert.equal(piano.buffers.size, 0);
  assert.equal(piano.loaded, false);
  assert.deepEqual(progress, []);
});

test('one timeout aborts the rest of the sample pool', async () => {
  const signals = [];
  const piano = makePiano((_, {signal}) => {
    signals.push(signal);
    return new Promise(() => {});
  }, null, callback => setTimeout(callback, 5));
  await assert.rejects(piano.load(), /超时/);
  assert.equal(signals.length, 4);
  assert(signals.every(signal => signal.aborted));
  assert.equal(piano.loading, null);
});

test('sequence duration includes notes held beyond the final onset', () => {
  const sequenceEnd = vm.runInNewContext(section('function sequenceEnd(', '// ---------- Offline render')+'\nsequenceEnd');
  assert.equal(sequenceEnd([{start: 0, dur: 4.1}, {start: 1, dur: .1}]), 4.1);
});
