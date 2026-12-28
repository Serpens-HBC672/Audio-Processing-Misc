const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const assets = new Set(require('../desktop/web-assets.cjs'));
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

test('the HTML entry contains markup only and every local import is staged', () => {
  const html = read('index_optimized_v6.html');
  assert.doesNotMatch(html, /<style\b|\sstyle\s*=|\son\w+\s*=|<script\b(?![^>]*\bsrc=)/i);
  assert.match(html, /<script type="module" src="\.\/web\/main\.js"><\/script>/);
  for (const [,file] of html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)) {
    assert(assets.has(file), file);
  }
  for (const name of assets) {
    assert(fs.existsSync(path.join(__dirname, '..', name)), name);
    if (!name.startsWith('web/') || !name.endsWith('.js')) continue;
    for (const [,from] of read(name).matchAll(/^import (?:.*? from )?['"]([^'"]+)['"]/gm)) {
      const file = path.posix.join(path.posix.dirname(name), from);
      assert(assets.has(file), name + ' imports missing ' + file);
    }
  }
});

test('CLI and browser use the same Basic Pitch graph, weights and WASM kernels', () => {
  const model = require('../src/basic-pitch.cjs');
  assert.deepEqual(model.spec, JSON.parse(read('src/basic-pitch/graph.json')));
  const expected = {
    w: 'e5c8133a4cfb8dc4c39470bdd0627fe188ab2491c2240ce7f7b5279ee617a336',
    simd: '65be1e6997c080df541c8e59586bdb3fb936abfcab9ebd8f885260fe94b66cea',
    scalar: 'dea5f2d8b76cd2a9c25f621fb0fe1297fe650c4ed0cddf62c7c9f6637591ceaf'
  };
  for (const [key,sha] of Object.entries(expected)) {
    const bytes = new Uint8Array(model[key]);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha, key);
    if (key !== 'w') assert(WebAssembly.validate(bytes), key);
  }
  assert.equal(require('../src/analysis.cjs'), require('../src/analysis.js'));
});
