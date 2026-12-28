const assets = new Set(require('../desktop/web-assets.cjs'));
// CHROMIUM=... [QA_SALAMANDER_DIR=...] node tests/piano-playback-browser.cjs
// No network. Optional QA_SALAMANDER_DIR is a private local bank, never bundled.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

async function main() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || '/usr/bin/chromium',
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required']
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      window.rejections = [];
      addEventListener('unhandledrejection', e => window.rejections.push(String(e.reason)));
    });
    // Expose only to this in-memory test page; no test hooks ship with the app.
    const html = fs.readFileSync('index_optimized_v6.html', 'utf8')
      .replace(/<script [^>]*src="https:[^"]+"[^>]*><\/script>/g, '');
    const samples = process.env.QA_SALAMANDER_DIR;
    await page.route('**/*', r => {
      const url = new URL(r.request().url());
      if (url.host === 'piano.invalid') {
        if (url.pathname === '/') return r.fulfill({body: html, contentType: 'text/html'});
        if (assets.has(url.pathname.slice(1))) return r.fulfill({path:path.join(__dirname,'..',url.pathname)});
      } else if (samples && url.host === 'tonejs.github.io' && /^\/audio\/salamander\/[ACDF]s?\d\.mp3$/.test(url.pathname)) {
        return r.fulfill({path: path.join(samples, path.basename(url.pathname)), headers: {'Access-Control-Allow-Origin': '*'}});
      }
      return r.abort();
    });
    await page.goto('https://piano.invalid/');
    assert.deepEqual(errors, []);
    await page.waitForFunction(() => window.__appReady, null, {timeout: 5000});
    await page.evaluate(async () => {
      const {session} = await import('./web/session.js');
      window.qa = {getWave: () => session.wavesurfer};
      for (const name of ['audio/host','audio/playback','audio/voices','export/render',
                          'piano/keyboard','piano/roll','io/media']) {
        Object.assign(window.qa, await import('./web/' + name + '.js'));
      }
    });

    const results = await page.evaluate(async () => {
      const results = [], sr = 48000;
      for (const synth of [qa.triggerSynth, qa.triggerFastSynth]) {
        const ctx = new OfflineAudioContext(1, sr * 2, sr);
        synth(ctx, ctx.destination, 69, 0, .8, .8);
        const data = (await ctx.startRendering()).getChannelData(0);
        const harmonic = hz => {
          let c = 0, s = 0;
          for (let i = .3*sr; i < .8*sr; i++) {
            const a = i * 2 * Math.PI * hz / sr;
            c += data[i]*Math.cos(a);
            s += data[i]*Math.sin(a);
          }
          return Math.hypot(c,s) * 4 / sr;
        };
        const crossings = [];
        for (let i = .3*sr; i < .8*sr; i++) {
          if (data[i] < 0 && data[i+1] >= 0) crossings.push(i - data[i]/(data[i+1]-data[i]));
        }
        const hz = (crossings.length-1)*sr/(crossings.at(-1)-crossings[0]);
        const rms = t => Math.sqrt(data.subarray(Math.round(t*sr), Math.round((t+.05)*sr))
          .reduce((sum,v) => sum+v*v,0) / (sr * .05));
        let step = 0;
        for (let i = .795*sr; i < .81*sr; i++) step = Math.max(step, Math.abs(data[i]-data[i-1]));
        results.push({engine: synth.name, hz, h2: harmonic(880)/harmonic(440), step,
          attack: rms(.05), held: rms(.7), released: rms(1.1)});
      }
      return results;
    });
    console.log(results);
    for (const r of results) {
      assert(Math.abs(r.hz - 440) < .05, 'A4 must remain in tune');
      assert(r.h2 > .05 && r.h2 < .6, 'not a sine or a dominant octave');
      assert(r.step < .035 && r.attack > 2*r.held && r.held > .01 && r.released < .0001);
    }
    const seq = [{midi: 60, start: 0, dur: 2}, {midi: 62, start: .1, dur: .1}];
    const offline = await page.evaluate(async seq => {
      const audio = await qa.renderSequenceOffline(seq, 24000);
      const silence = await qa.renderSequenceOffline(seq, 24000, () => false);
      return {duration: audio.duration, cancelled: silence === null};
    }, seq);
    assert.equal(offline.duration, 3.2);
    assert(offline.cancelled);
    assert(await page.evaluate(() => qa.ensureGestureUnlocked()));
    await page.evaluate(() => {
      const first = qa.noteOn(1, 69);
      window.held = qa.noteOn(1, 69);
      qa.noteOff(1, false, first); // stale pointer callback
      qa.noteOn(2, 69);
      qa.noteOff(2);
    });
    await page.waitForTimeout(750);
    const held = await page.evaluate(() => {
      const result = [qa.audioHost.activeVoices.has(window.held),
        qa.keyElementsByMidi.get(69).classList.contains('key-pressed-white')];
      qa.noteOff(1);
      result.push(qa.audioHost.activeVoices.has(window.held));
      return result;
    });
    assert.deepEqual(held, [true,true,true]);
    await page.waitForFunction(() => !qa.audioHost.activeVoices.size, null, {timeout: 2000});
    await page.evaluate(async () => {
      await qa.playSequence([{midi:60,start:0,dur:.05}, {midi:60,start:0,dur:2}]);
    });
    await page.waitForFunction(() => qa.audioHost.ctx.currentTime - qa.playback.startAt >= .15);
    assert(await page.evaluate(() => qa.scene.visible.filter(e=>e[2]===60).length === 1 &&
      qa.keyElementsByMidi.get(60).classList.contains('key-pressed-white')));
    const hidden = await page.evaluate(async seq => {
      await qa.playSequence(seq);
      const length = qa.playback.lastEnd - qa.playback.startAt;
      qa.playback.startAt = qa.audioHost.ctx.currentTime - 5;
      qa.playbackTick(qa.audioHost.ctx);
      const backlog = qa.audioHost.activeVoices.size;
      Object.defineProperty(document, 'hidden', {value: true, configurable: true});
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
      window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted: true}));
      return {length, backlog, timer: qa.playback.timer, active: qa.playback.active, state: qa.audioHost.ctx.state};
    }, seq);
    assert(Math.abs(hidden.length - 2.9) < 1e-5);
    assert.equal(hidden.backlog, 0);
    assert.equal(hidden.timer, null);
    assert.equal(hidden.active, false);
    assert.equal(hidden.state, 'running');
    await page.evaluate(async seq => {
      await qa.playSequence(seq);
      document.getElementById('btnDisposeAudio').click();
    }, seq);
    await page.waitForFunction(() => !qa.audioHost.ctx && !qa.playback.timer, null, {timeout: 2000});
    // Bind a local WAV to one context, dispose it, and prove the replacement
    // still drives real analyser samples after pressing Play Original.
    const rate = 24000, bytes = Buffer.alloc(44 + rate * 4);
    bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
    bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate*2, 28);
    bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
    bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
    for (let i = 0; i < rate * 2; i++) bytes.writeInt16LE(10000*Math.sin(i*440*2*Math.PI/rate), 44+2*i);
    const rebound = await page.evaluate(async wav => {
      const file = new File([Uint8Array.from(atob(wav), c => c.charCodeAt(0))], 'test.wav', {type: 'audio/wav'});
      await qa.decodeSelectedFile(file, 'wav', () => true);
      const old = document.getElementById('audioOriginal');
      await qa.ensureGestureUnlocked();
      await old.play();
      await qa.audioHost.dispose();
      const replacement = document.getElementById('audioOriginal');
      document.getElementById('btnPlayOriginal').click();
      return replacement !== old && qa.getWave().a === replacement;
    }, bytes.toString('base64'));
    assert(rebound);
    await page.waitForFunction(() => {
      const a = qa.audioHost.analyser;
      if (!a || qa.audioHost.mediaEl !== document.getElementById('audioOriginal')) return false;
      const data = new Float32Array(a.fftSize);
      a.getFloatTimeDomainData(data);
      return data.some(x => Math.abs(x) > .05);
    }, null, {timeout: 4000});
    await page.evaluate(async () => {
      const url = document.getElementById('audioOriginal').src;
      await qa.audioHost.dispose();
      URL.revokeObjectURL(url);
    });
    if (samples) {
      await page.evaluate(() => {
        document.getElementById('btnLoadSamples').click();
        document.getElementById('btnLoadSamples').click();
      });
      await page.waitForFunction(() => qa.audioHost.samplePiano?.loaded, null, {timeout: 10000});
      const bank = await page.evaluate(async () => {
        const piano = qa.audioHost.samplePiano;
        const ctx = new OfflineAudioContext(1, 48000, 48000);
        piano.trigger(ctx, ctx.destination, 27, 0, .4, .8);
        const data = (await ctx.startRendering()).getChannelData(0);
        return {size: piano.buffers.size, peak: data.reduce((max,x) => Math.max(max, Math.abs(x)),0)};
      });
      assert.equal(bank.size, 30);
      assert(bank.peak > .01);
      console.log(bank);
    }
    await page.waitForTimeout(100);
    assert.deepEqual(await page.evaluate(() => window.rejections), []);
    assert.deepEqual(errors, []);
    console.log('WebAudio release, hold, overlap, expiry, bfcache, dispose and original-track reconnect checks passed.');
  } finally { await browser.close(); }
}
main().catch(e => { console.error(e); process.exitCode=1; });
