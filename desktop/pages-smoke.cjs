// Serve only the Pages artifact under a repository path, never the source tree.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');

const prefix = '/Audio-Processing-Misc/';
const assets = new Set(require('./web-assets.cjs'));
const types = { '.bin': 'application/octet-stream', '.json': 'application/json', '.wasm': 'application/wasm', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const file = req.url.slice(prefix.length) || 'index.html';
  if (req.url.startsWith(prefix) && (assets.has(file) || /^(?:index\.html|vendor\/[\w.-]+\.js)$/.test(file))) {
    const target = path.resolve(__dirname, '../_site', file);
    if (fs.existsSync(target)) {
      res.setHeader('Content-Type', types[path.extname(file)]);
      res.end(fs.readFileSync(target));
      return;
    }
  }
  res.writeHead(404).end();
});

async function smoke() {
  const browser = await chromium.launch(process.env.CHROMIUM ?
    { executablePath: process.env.CHROMIUM } : { channel: 'chrome' });
  try {
    const page = await browser.newPage();
    const base = 'http://127.0.0.1:' + server.address().port + prefix;
    const errors = [], loaded = new Set();
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', req => errors.push('failed: ' + req.url()));
    page.on('response', response => {
      if (response.status() !== 200) errors.push(response.status() + ' ' + response.url());
      else loaded.add(response.url());
    });
    await page.route('**/*', route => route.request().url().startsWith(base) ?
      route.continue() : route.abort());
    await page.goto(base, { waitUntil: 'load', timeout: 20000 });
    await page.waitForFunction(() => window.__appReady, null, {timeout:10000});
    assert(loaded.has(base+'web/main.js'));
    assert(!loaded.has(base+'src/basic-pitch/weights.bin'), 'model should be lazy');
    await page.evaluate(async () => {
      const {bpNetPayload} = await import('./web/analysis/basic-pitch.js');
      const {analyzerPool} = await import('./web/analysis/pool.js');
      const net = await bpNetPayload();
      const result = await analyzerPool.run('bpwin', {
        net, audio:new Float32Array(43844), base:0, w0:0, w1:1
      });
      if (result.notes.length !== 1 || !result.notes[0].length) throw Error('No worker output');
    });
    assert.deepEqual(errors, []);
    for (const file of ['studio.css', 'score-kernel.js', 'keyboard-layout.js', 'piano-impact.js', 'piano-roll.js', 'studio.js']) {
      assert(loaded.has(base + 'src/' + file), 'missing: ' + file);
    }
    assert(await page.evaluate(() => Boolean(window.__appReady && window.ScoreKernel &&
      window.PianoKeyLayout && window.PianoImpact && window.PianoRoll && window.PianoStudio && !window.PianoStudio.active &&
      window.opensheetmusicdisplay && window.lamejs && window.saveAs && window.jspdf && window.JSZip &&
      document.querySelector('#btnLoadSamples:not([disabled])'))), 'Pages startup failed');
    console.log('Pages OK: __appReady and ' + loaded.size + ' local responses at ' + prefix);
  } finally {
    await browser.close();
  }
}
server.listen(0, '127.0.0.1', () => {
  smoke().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
});
