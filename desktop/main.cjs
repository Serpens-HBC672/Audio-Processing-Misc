const fs = require('node:fs/promises');
const path = require('node:path');
const { app, BrowserWindow, protocol, session } = require('electron');

protocol.registerSchemesAsPrivileged([{
  scheme: 'piano',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}]);
const stage = path.join(__dirname, 'stage');
const smoke = process.argv.find(arg => arg.startsWith('--piano-smoke-result='))?.slice('--piano-smoke-result='.length);
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };
const csp = [
  "default-src 'none'", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "media-src 'self' blob: data:", "font-src 'self' data:", "worker-src 'self' blob:",
  "connect-src 'self' blob:", "object-src 'none'", "frame-src 'none'", "base-uri 'none'",
].join('; ');
let win;

app.whenReady().then(async () => {
  protocol.handle('piano', async request => {
    try {
      const url = new URL(request.url);
      if (request.method !== 'GET' || url.host !== 'app' || url.username || url.password) return new Response('', { status: 404 });
      const pathname = decodeURIComponent(url.pathname);
      if (pathname.includes('\\') || pathname.includes('\0')) return new Response('', { status: 404 });
      const target = path.resolve(stage, '.' + pathname);
      const relative = path.relative(stage, target);
      if (relative.startsWith('..') || path.isAbsolute(relative)) return new Response('', { status: 404 });
      const headers = { 'Content-Type': mime[path.extname(target)] || 'application/octet-stream',
        'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff' };
      return new Response(await fs.readFile(target), { headers });
    } catch { return new Response('', { status: 404 }); }
  });
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, callback) => callback({ cancel: true }));
  win = new BrowserWindow({
    width: 1260, height: 890, minWidth: 480, minHeight: 560, show: !smoke,
    autoHideMenuBar: true, backgroundColor: '#101323',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      backgroundThrottling: !smoke },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  await win.loadURL('piano://app/index.html');
  if (smoke) {
    await require('./smoke.cjs').run(win, smoke);
    app.exit(0);
  }
}).catch(async error => {
  console.error(error);
  if (smoke) await fs.writeFile(smoke, JSON.stringify({ ok: false, error: String(error.stack || error) })).catch(() => {});
  app.exit(1);
});
app.on('window-all-closed', () => app.quit());
