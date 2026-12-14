// CHROMIUM=... QA_VENDOR_MAP=... node tests/piano-fall-browser.cjs [screenshot-dir]
// Real MIDI import + Web Audio playback. Inspect the rendered C4 pixel column,
// not a reimplementation of the animation or a fake playback clock.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { pathToFileURL } = require('node:url');

function sustainedMidi() {
  // 120 BPM at 96 PPQ: a four-second C4 and 128 short notes above it.
  const track = [0, 144, 60, 96];
  for (let i = 0; i < 128; i++) {
    const key = 72 + i % 16;
    track.push(2, 144, key, 80, 4, 128, key, 0);
  }
  track.push(0, 128, 60, 0, 0, 255, 47, 0);
  return Buffer.from([77,84,104,100,0,0,0,6,0,0,0,1,0,96,
    77,84,114,107,0,0,track.length >> 8,track.length & 255,...track]);
}

(async () => {
  const out = process.argv[2];
  if (out) fs.mkdirSync(out, {recursive: true});
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined,
    args: ['--allow-file-access-from-files', '--autoplay-policy=no-user-gesture-required']});
  try {
    const page = await browser.newPage({viewport: {width: 1440, height: 920}, deviceScaleFactor: 2});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    if (process.env.QA_VENDOR_MAP) {
      const vendor = JSON.parse(fs.readFileSync(process.env.QA_VENDOR_MAP, 'utf8'));
      await page.route('https://cdn.jsdelivr.net/**', r => vendor[r.request().url()]
        ? r.fulfill({path:vendor[r.request().url()], contentType:'application/javascript', headers:{'access-control-allow-origin':'*'}}) : r.continue());
    }
    await page.goto(process.env.PIANO_PAGE || pathToFileURL(path.resolve(__dirname,'../index_optimized_v6.html')).href);
    await page.waitForFunction(() => window.__appReady);
    await page.locator('#pianoEffects').uncheck();
    await page.setInputFiles('#midiInput', {name:'hold.mid', mimeType:'audio/midi', buffer:sustainedMidi()});
    await page.waitForFunction(() => !document.querySelector('#btnPlayNotes').disabled);
    await page.evaluate(() => {
      const cv = document.querySelector('#fallCanvas'), ctx = cv.getContext('2d');
      const key = document.querySelector('#pianoSvg rect[data-midi="60"]').getBBox();
      const oldAdvance = PianoImpact.advance, oldGradient = ctx.createLinearGradient;
      const oldDraw = PianoImpact.Impact.prototype.draw;
      const times = [.6, 2.8, 3.6, 4.05];
      let time = -Infinity, gradients = 0;
      window.framesQA = [];
      PianoImpact.advance = function(...args) {
        time = args[2];
        return oldAdvance.apply(this, args);
      };
      ctx.createLinearGradient = function(...args) {
        gradients++;
        return oldGradient.apply(this, args);
      };
      PianoImpact.Impact.prototype.draw = function(...args) {
        const result = oldDraw.apply(this, args);
        if (time >= times[framesQA.length]) {
          const x = Math.floor((key.x + key.width/2) * cv.width / 1800);
          const column = ctx.getImageData(x, 0, 1, cv.height).data;
          const pixels = column.filter((value, i) => i%4 === 3 && value).length;
          const {width, height} = cv.getBoundingClientRect();
          framesQA.push({time, pixels, gradients, bitmap:[cv.width, cv.height],
            target:[Math.round(width*devicePixelRatio), Math.round(height*devicePixelRatio)]});
        }
        return result;
      };
    });
    await page.locator('#btnPlayNotes').click();
    await page.waitForFunction(() => window.framesQA.length >= 1);
    if (out) await page.locator('#pianoInner').screenshot({path:path.join(out,'held.png')});
    // Change CSS stage size without a window resize (e.g. split pane).
    await page.locator('#pianoInner').evaluate(el => { el.style.width = '820px'; });
    if (out) {
      await page.waitForFunction(() => window.framesQA.length >= 2);
      await page.locator('#pianoInner').screenshot({path:path.join(out,'resized.png')});
    }
    await page.waitForFunction(() => window.framesQA.length === 4, null, {timeout:10000});
    if (out) await page.locator('#pianoInner').screenshot({path:path.join(out,'released.png')});
    const samples = await page.evaluate(() => window.framesQA);
    console.log(JSON.stringify(samples));
    const [first, held, tail, end] = samples;
    assert(first.pixels && held.pixels && tail.pixels, 'sustained C4 disappeared before its release');
    assert(held.pixels > tail.pixels && end.pixels === 0, 'C4 must shrink and disappear at note-off');
    for (const s of samples) {
      assert.deepEqual(s.bitmap, s.target);
      // 402 logical units of travel in 1.6s. Allow antialiasing + outline.
      const height = Math.min(412, Math.max(0, 4-s.time) * 402 / 1.6);
      assert(Math.abs(s.pixels - height * s.bitmap[1] / 620) < 4, 'incorrect remaining duration');
    }
    assert(held.bitmap[0] < first.bitmap[0], 'canvas did not follow CSS resize');
    assert(end.gradients <= 34, 'ribbons should reuse gradients across frames');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
