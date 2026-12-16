// The public title can be installed long before the renderer is initialized.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { setImmediate: tick } = require('node:timers/promises');

function start() {
  const app = new EventEmitter();
  const load = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const calls = [];
  const noop = () => {};
  Object.assign(app, {
    whenReady: () => Promise.resolve(),
    quit: () => calls.push('quit'),
    exit: code => calls.push('exit:' + code),
  });
  class BrowserWindow {
    constructor(options) {
      calls.push(options.show === false ? 'hidden' : 'visible');
      this.webContents = {
        on: noop, setWindowOpenHandler: noop,
        executeJavaScript(expression) { calls.push(expression); return ready.promise; },
      };
    }
    loadURL(url) { calls.push(url); return load.promise; }
    show() { calls.push('show'); }
  }
  const electron = {
    app, BrowserWindow, protocol: { registerSchemesAsPrivileged: noop, handle: noop },
    session: { defaultSession: {
      setPermissionRequestHandler: noop, setPermissionCheckHandler: noop, webRequest: { onBeforeRequest: noop },
    } },
  };
  const desktop = path.join(__dirname, '../desktop');
  vm.runInNewContext(fs.readFileSync(path.join(desktop, 'main.cjs'), 'utf8'), {
    __dirname: desktop, console: { error: noop }, require: id => id === 'electron' ? electron : require(id),
  });
  return { app, calls, load, ready };
}

test('the first visible window is ready to close normally, never just titled', async () => {
  const { app, calls, load, ready } = start();
  await tick();
  assert.deepEqual(calls, ['hidden', 'piano://app/index.html']);
  load.resolve();
  await tick();
  assert.equal(calls.at(-1), 'window.__appReady === true');
  ready.resolve(true);
  await tick();
  assert.equal(calls.at(-1), 'show');
  app.emit('window-all-closed');
  assert.deepEqual(calls.slice(3), ['show', 'quit']);
});

test('a failed navigation or uninitialized renderer is still a startup failure', async () => {
  for (const mode of ['navigation', 'renderer']) {
    const { calls, load, ready } = start();
    await tick();
    if (mode === 'navigation') load.reject(new Error('load failed'));
    else { load.resolve(); ready.resolve(false); }
    await tick();
    assert.equal(calls.at(-1), 'exit:1');
    assert(!calls.includes('show'));
  }
});
