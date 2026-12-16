const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');

function wav() {
  const sampleRate = 22050;
  const n = sampleRate;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sampleRate, 24); b.writeUInt32LE(sampleRate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const envelope = Math.min(1, i / 440, (n - i) / 440);
    b.writeInt16LE(Math.round(13000 * envelope * Math.sin(2 * Math.PI * 440 * i / sampleRate)), 44 + 2 * i);
  }
  return b.toString('base64');
}

async function run(win, resultPath) {
  const wc = win.webContents;
  const prefs = wc.getLastWebPreferences();
  assert(prefs.sandbox && prefs.contextIsolation && !prefs.nodeIntegration);
  const mp4 = (await fs.readFile(path.join(__dirname, 'fixtures', 'smoke-tone.mp4'))).toString('base64');
  const result = await wc.executeJavaScript(`(async () => {
    const get = id => document.getElementById(id);
    const wait = async (condition, label) => {
      for (let i = 0; i < 240; i++) { if (condition()) return; await new Promise(r => setTimeout(r, 100)); }
      throw Error(label + ': ' + get('status')?.textContent);
    };
    await wait(() => window.__appReady, 'application startup');
    if (!window.opensheetmusicdisplay || !window.jspdf || !window.JSZip || !window.lamejs || !window.saveAs)
      throw Error('one or more bundled browser dependencies failed');
    if (typeof window.require !== 'undefined') throw Error('renderer unexpectedly exposes Node');
    const transcribe = async (file, type, encoded) => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(encoded), c => c.charCodeAt(0))], file, { type }));
      get('fileInput').files = data.files;
      get('fileInput').dispatchEvent(new Event('change', { bubbles: true }));
      await wait(() => get('fileMeta').textContent.includes(file), file + ' selected');
      await wait(() => !get('btnAnalyze').disabled, file + ' decode');
      get('selPitchAlgo').value = 'yin';
      get('selPitchAlgo').dispatchEvent(new Event('change', { bubbles: true }));
      get('btnAnalyze').click();
      let stats;
      await wait(() => {
        try { stats = JSON.parse(get('stats').textContent); }
        catch { return false; }
        return stats.algo === 'yin' && Number.isInteger(stats.notes) && stats.notes > 0;
      }, 'YIN of ' + file);
      return stats;
    };
    const importedMp4 = await transcribe('smoke-tone.mp4', 'video/mp4', '${mp4}');
    if (get('currentNoteCount').textContent !== '当前 ' + importedMp4.notes + ' 音')
      throw Error('MP4 note count differs from visible count');
    const stats = await transcribe('smoke-440.wav', 'audio/wav', '${wav()}');
    if (get('currentNoteCount').textContent !== '当前 ' + stats.notes + ' 音')
      throw Error('visible note count differs from transcription stats');
    get('btnScoreRender').click();
    await wait(() => document.querySelector('#scoreContainer svg') && !get('btnExportScorePdf').disabled, 'score SVG');
    return { notes: stats.notes, mp4Notes: importedMp4.notes, liveCountVerified: true, scoreSvg: true };
  })()`, true);

  const exported = {};
  for (const [id, ext, magic] of [
    ['btnExportScoreXml', 'musicxml', '3c3f786d6c'],
    ['btnExportScorePng', 'png', '89504e470d0a1a0a'],
    ['btnExportScorePdf', 'pdf', '255044462d'],
  ]) {
    const target = path.join(path.dirname(resultPath), 'piano-smoke.' + ext);
    await fs.rm(target, { force: true });
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { wc.session.removeListener('will-download', download); reject(new Error(ext + ' not downloaded')); }, 25000);
      function download(_event, item) {
        item.setSavePath(target);
        item.once('done', (_doneEvent, state) => {
          clearTimeout(timeout);
          if (state === 'completed') resolve();
          else reject(new Error(ext + ' download ' + state));
        });
      }
      wc.session.once('will-download', download);
      wc.executeJavaScript(`document.getElementById('${id}').click()`, true).catch(error => {
        clearTimeout(timeout); wc.session.removeListener('will-download', download); reject(error);
      });
    });
    const file = await fs.readFile(target);
    assert(file.length > 512 && file.subarray(0, magic.length / 2).toString('hex') === magic, ext + ' export content');
    exported[ext] = file.length;
  }
  await fs.writeFile(resultPath, JSON.stringify({ ok: true, ...result, exports: exported, platform: process.platform, arch: process.arch }, null, 2));
}
// CI-only launcher. Exercise the packaged ASAR using the matching pinned
// Electron runtime. Neither this script nor its fixture is shipped in the EXE.
const { app } = require('electron');
const archive = path.join(__dirname, 'dist', 'win-unpacked', 'resources', 'app.asar');
const output = path.join(__dirname, 'dist', 'windows-smoke.json');
const deadline = setTimeout(() => {
  console.error('No packaged smoke result after 140s');
  app.exit(1);
}, 140000);
app.once('browser-window-created', (_, win) => {
  win.webContents.once('did-finish-load', async () => {
    try {
      assert.equal(win.webContents.getURL(), 'piano://app/index.html');
      await run(win, output);
      clearTimeout(deadline);
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
});
require(path.join(archive, 'main.cjs'));
