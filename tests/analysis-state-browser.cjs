// CHROMIUM=/path/to/chromium QA_VENDOR_MAP=/path/to/map.json node tests/analysis-state-browser.cjs
// Synthetic inputs only. Hold precise asynchronous boundaries, not a guessed CPU-dependent delay.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');
const vendor = process.env.QA_VENDOR_MAP ? JSON.parse(fs.readFileSync(process.env.QA_VENDOR_MAP)) : {};
const app = pathToFileURL(path.resolve(__dirname, '../index_optimized_v6.html')).href;

function wav(name) {
  const rate = 22050, data = Buffer.alloc(44 + rate * 2);
  data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(data.length - 44, 40);
  for (let i = 0; i < rate; i++) data.writeInt16LE(Math.round(14000 * Math.sin(880 * Math.PI * i / rate)), 44 + 2 * i);
  return {name, mimeType:'audio/wav', buffer:data};
}

function midi(name) {
  const chunk = (kind, bytes) => Buffer.concat([Buffer.from(kind), Buffer.from([0,0,0,bytes.length,...bytes])]);
  const notes = key => [0,144,key,90,131,96,128,key,0,0,255,47,0];
  return {name, mimeType:'audio/midi', buffer:Buffer.concat([
    chunk('MThd',[0,1,0,2,1,224]),
    chunk('MTrk',[0,255,81,3,9,39,192,...notes(60)]), // 100 bpm
    chunk('MTrk',notes(72))
  ])};
}

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM || undefined,
    args:['--no-sandbox','--allow-file-access-from-files','--disable-dev-shm-usage']});
  try {
    const page = await browser.newPage({ignoreHTTPSErrors:true});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('https://cdn.jsdelivr.net/**', route => {
      const file = vendor[route.request().url()];
      return file ? route.fulfill({path:file, contentType:'application/javascript', headers:{'access-control-allow-origin':'*'}}) : route.continue();
    });
    await page.addInitScript(() => {
      window.rejections = [];
      if (new URLSearchParams(location.search).has('legacy')) delete window.onpagehide;
      window.cleanupCount = 0;
      window.closes = 0;
      const close = AudioContext.prototype.close;
      AudioContext.prototype.close = function () { ++closes; return close.call(this); };
      window.revoked = [];
      window.addEventListener('unhandledrejection', e => rejections.push(String(e.reason)));
      const add = window.addEventListener;
      window.addEventListener = function (type, ...rest) {
        if (type === 'beforeunload' || type === 'pagehide') cleanupCount++;
        return add.call(this, type, ...rest);
      };
      const revoke = URL.revokeObjectURL;
      URL.revokeObjectURL = url => { revoked.push(url); revoke.call(URL, url); };
      Object.defineProperty(navigator, 'hardwareConcurrency', {value:4});
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (data, ...rest) {
        if (window.hold && ['bpwin','pitch','chord'].includes(data.type)) {
          hold.push(data.type);
          return;
        }
        return post.call(this, data, ...rest);
      };
    });
    const el = id => page.locator('#' + id);
    const click = id => el(id).evaluate(button => button.click());
    const status = text => page.waitForFunction(needle => document.getElementById('status').textContent.includes(needle), text, {timeout:15000});
    const load = async (suffix = '') => {
      await page.goto(app + suffix, {waitUntil:'domcontentloaded'});
      await page.waitForFunction(() => window.__appReady);
    };
    const audio = async name => { await el('fileInput').setInputFiles(wav(name)); await status('解码完成'); };
    const assertIdle = async enabled => {
      assert.equal(await el('btnAnalyze').isEnabled(), enabled);
      assert.equal(await el('btnAnalyze').getAttribute('aria-busy'), 'false');
      assert.equal(await el('btnAnalyze').evaluate(b => b.classList.contains('busy')), false);
      assert(await el('cancelAnalysis').isDisabled());
    };
    const start = async algo => {
      await el('selPitchAlgo').selectOption(algo);
      await page.evaluate(() => { window.hold = []; document.getElementById('chkChord').checked = true; });
      await click('btnAnalyze');
      await page.waitForFunction(type => hold.includes(type) && hold.includes('chord'), algo === 'bp' ? 'bpwin' : 'pitch');
      assert(await el('btnAnalyze').isDisabled());
      // Status writers from elsewhere must not control analysis state.
      await el('status').evaluate(s => s.textContent = '预设保存失败');
      assert.equal(await el('btnAnalyze').getAttribute('aria-busy'), 'true');
    };

    await load('?legacy');
    const cold = await page.evaluate(() => {
      window.dispatchEvent(new Event('beforeunload')); // No AudioContext, no clicks.
      return [cleanupCount, revoked.length];
    });
    assert.deepEqual(cold, [1,0], 'the external analysis worker must not allocate a blob URL on a cold start');
    await load();
    await audio('first.wav');
    assert.deepEqual(await page.evaluate(() => {
      const url = document.getElementById('audioOriginal').src;
      window.dispatchEvent(new Event('beforeunload'));
      window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true}));
      window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}));
      return [cleanupCount, revoked.includes(url), closes];
    }), [1,false,0], 'a BFCache round trip must keep the audio graph and blob URLs');
    for (const algo of ['bp','yin']) {
      await start(algo);
      await click('cancelAnalysis');
      await assertIdle(true);
      assert.match(await el('status').textContent(), /分析已取消/);
    }
    await start('bp');
    await audio('second.wav');
    await assertIdle(true);
    await start('yin');
    await click('btnDecode'); // Manual re-decode must also cancel old analysis.
    await status('解码完成');
    await assertIdle(true);
    await start('bp');
    await el('midiInput').setInputFiles(midi('two.mid'));
    await status('MIDI 已加载');
    await assertIdle(false);
    assert.equal(JSON.parse(await el('stats').textContent()).notes, 2);
    await el('selMidiTrack').selectOption(['0']);
    await el('selMidiTrack').selectOption(['0','-1']);
    assert.deepEqual(await el('selMidiTrack').evaluate(s => [...s.selectedOptions].map(o => o.value)), ['-1']);
    const hasMidiOptions = await el('includeMidiDrums').count();
    if (hasMidiOptions) {
      await click('includeMidiDrums');
      await el('selMidiHands').selectOption('left');
      await click('btnUndo');
      assert(await el('includeMidiDrums').isChecked());
      assert.equal(await el('selMidiHands').inputValue(), 'auto');
      await click('btnRedo');
      assert.equal(await el('selMidiHands').inputValue(), 'left');
    }
    await el('midiInput').setInputFiles(midi('two.mid'));
    await status('MIDI 已加载');
    if (hasMidiOptions) {
      assert.equal(await el('includeMidiDrums').isChecked(), false);
      assert.equal(await el('selMidiHands').inputValue(), 'auto');
    }
    assert(await el('selMidiTrack').isEnabled());
    assert(await el('btnUndo').isDisabled());

    // Delay the whole file read, not header detection. Deliver stale bytes after a new WAV.
    await page.evaluate(() => {
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = function () {
        if (this.name !== 'slow.mid') return read.call(this);
        return new Promise(resolve => { window.finishMidi = () => read.call(this).then(resolve); });
      };
    });
    await el('midiInput').setInputFiles(midi('slow.mid'));
    await page.waitForFunction(() => !!window.finishMidi);
    await audio('third.wav');
    await page.evaluate(() => finishMidi());
    await assertIdle(true);
    assert(await el('selMidiTrack').isDisabled());
    assert(await el('btnLoadMidi').isDisabled());
    assert.equal(await el('midiInput').inputValue(), '');
    assert.equal(await el('pieceTitle').inputValue(), 'third');
    assert.equal(await el('stats').textContent(), '—');
    assert.match(await el('status').textContent(), /解码完成/);
    await page.evaluate(() => { window.hold = null; });
    await el('selPitchAlgo').selectOption('bp');
    await click('btnAnalyze');
    await status('分析完成');
    await assertIdle(true);
    assert.match(await el('noteList').textContent(), /M\s*69/);

    await el('fileInput').setInputFiles({name:'wrong.txt',mimeType:'text/plain',buffer:Buffer.from('plain')});
    await status('不支持该文件类型');
    await assertIdle(false);
    assert.equal(await el('fileMeta').getAttribute('data-state'), 'error');
    assert.equal(await page.locator('.dz-file').textContent(), '');
    assert(await el('btnUndo').isDisabled());

    // A static file cannot upload. Exercise cancellation on a marked, mocked
    // loopback page rather than bypassing that guard in the production module.
    await assert.rejects(page.evaluate(()=>PianoStudio.analyze(new File(['test'],'static.wav'))),/不可用/);
    const studio = await browser.newPage();
    await studio.route('**/*', route => route.fulfill({contentType:'text/html',body:
      '<meta name="piano-studio" content="local"><div id="studioBox">' +
      '<select id="studioRoute"><option value="instrument">Lead</option></select>' +
      '<input id="studioSeconds" type="number" value="5"><div id="transcriptionOptions"></div>' +
      '<div id="studioHint"></div><div id="studioLimit"></div><button id="btnAnalyze"></button></div>'}));
    await studio.goto('http://127.0.0.1:8765/');
    await studio.evaluate(() => {
      window.fetch = async () => ({json:async()=>({vocals:false})});
      window.pianoFileKind = async () => 'wav';
    });
    await studio.addScriptTag({path:path.resolve(__dirname,'../src/studio.js')});
    assert.deepEqual(await studio.evaluate(async () => {
      const real = window.fetch;
      const aborted = [];
      try {
        window.fetch = (_, {signal, body}) => new Promise((_, reject) => {
          signal.addEventListener('abort', () => {
            aborted.push(body.name); reject(new DOMException('aborted','AbortError'));
          }, {once:true});
          window.requestStarted();
        });
        const run = name => PianoStudio.analyze(new File(['test'], name)).catch(e => e.name);
        let started = new Promise(resolve => { window.requestStarted = resolve; });
        const first = run('one.wav');
        await Promise.race([first,started]);
        started = new Promise(resolve => { window.requestStarted = resolve; });
        const second = run('two.wav');
        await Promise.race([second,started]);
        PianoStudio.abort();
        return [await first, await second, ...aborted];
      } finally { window.fetch = real; }
    }), ['AbortError','AbortError','one.wav','two.wav']);
    await studio.close();

    await el('midiInput').setInputFiles(midi('score.mid'));
    await status('MIDI 已加载');
    const change = (id, value) => el(id).evaluate((node, val) => {
      node.value = val; node.dispatchEvent(new Event('change', {bubbles:true}));
    }, value);
    await change('scorePickup', '0.5');
    await change('scoreRepeatFrom', '1'); // incomplete repeat must not break audio rendering
    await click('btnRender');
    await status('完成：已生成 WAV');
    assert.match(await el('downloadWav').getAttribute('href'), /^blob:/);
    assert.equal(await el('downloadMidi').getAttribute('href'), '#');
    await click('btnUndo');
    assert.equal(await el('downloadWav').getAttribute('href'), '#');
    assert.equal(await el('downloadMp3').getAttribute('href'), '#');
    assert.equal(await el('scoreRepeatFrom').inputValue(), '');
    assert.equal(await el('scorePickup').inputValue(), '0.5');
    await click('btnRedo');
    assert.equal(await el('scoreRepeatFrom').inputValue(), '1');
    assert.equal(await page.evaluate(() => {
      const title = document.getElementById('pieceTitle');
      for (let i = 0; i < 45; i++) {
        title.value = 'title ' + i;
        title.dispatchEvent(new Event('input')); title.dispatchEvent(new Event('change'));
      }
      const undo = document.getElementById('btnUndo');
      let steps = 0;
      while (!undo.disabled && steps < 50) { undo.click(); ++steps; }
      return steps;
    }), 40);
    assert.deepEqual(await page.evaluate(() => {
      const save = document.getElementById('btnPresetSave');
      const status = document.getElementById('status');
      const realPrompt = window.prompt;
      const realSet = Storage.prototype.setItem;
      try {
        window.prompt = () => 'builtin_shadow';
        save.click();
        const reserved = status.textContent.includes('保留名称');
        window.prompt = () => 'storage_full';
        Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
        save.click();
        return [reserved, status.textContent.includes('无法保存预设')];
      } finally { window.prompt = realPrompt; Storage.prototype.setItem = realSet; }
    }), [true,true]);
    await audio('exit.wav');
    assert.equal(await page.evaluate(() => {
      const url = document.getElementById('audioOriginal').src;
      window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:false}));
      return cleanupCount === 1 && revoked.includes(url) && closes === 1;
    }), true);
    assert.deepEqual(await page.evaluate(() => rejections), []);
    assert.deepEqual(errors, []);
    console.log('PASS: cold/warm teardown, BFCache lifecycle, both chord cancellations, file and manual re-decode races, stale MIDI, retry, local AbortController, on-demand score/audio export and bounded undo');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
