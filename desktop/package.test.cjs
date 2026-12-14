const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const staging = path.join(__dirname, 'stage');
test('desktop stage is offline, retains worker/audio dependencies, and defaults to synth', () => {
  execFileSync(process.execPath, [path.join(__dirname, 'stage.cjs')]);
  const html = fs.readFileSync(path.join(staging, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /<script[^>]+src="https?:/i);
  assert.match(html, /piano:\/\/app\/vendor\/lame.min.js/);
  assert.match(html, /value="synth" selected/);
  assert.match(html, /id="btnLoadSamples" disabled hidden/);
  assert.match(html, /value="sample" disabled/);
  assert.match(html, /src="\.\/src\/score-kernel.js"/);
  for (const asset of ['tailwind.js', 'lame.min.js', 'osmd.js', 'jspdf.js', 'jszip.js', 'file-saver.js']) {
    assert(fs.statSync(path.join(staging, 'vendor', asset)).size > 1000);
  }
});

test('portable smoke includes a local synthetic MP4 fixture', () => {
  const manifest = require('./package.json');
  const fixture = 'fixtures/smoke-tone.mp4';
  assert(manifest.build.files.includes(fixture));
  assert.equal(fs.readFileSync(path.join(__dirname, fixture)).toString('ascii', 4, 8), 'ftyp');
});
