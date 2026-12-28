const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const project = path.dirname(__dirname);
const pages = process.argv.includes('--pages');
const stage = pages ? path.join(project, '_site') : path.join(__dirname, 'stage');
const modules = path.join(__dirname, 'node_modules');
const versions = require('./package.json').devDependencies;

const vendor = [
  ['@tailwindcss/browser', 'dist/index.global.js', 'tailwind.js'],
  ['lamejs', 'lame.min.js', 'lame.min.js'],
  ['opensheetmusicdisplay', 'build/opensheetmusicdisplay.min.js', 'osmd.js'],
  ['jspdf', 'dist/jspdf.umd.min.js', 'jspdf.js'],
  ['jszip', 'dist/jszip.min.js', 'jszip.js'],
  ['file-saver', 'dist/FileSaver.min.js', 'file-saver.js'],
];
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, 'vendor'), { recursive: true });
const notices = path.join(stage, 'licenses');
fs.cpSync(path.join(project, 'docs', 'licenses'), notices, { recursive: true });
let html = fs.readFileSync(path.join(project, 'index_optimized_v6.html'), 'utf8');
for (const [pkg, source, local] of vendor) {
  const dir = path.join(modules, pkg);
  const data = fs.readFileSync(path.join(dir, source));
  const hash = createHash('sha384').update(data).digest('base64');
  const url = 'https://cdn.jsdelivr.net/npm/' + pkg + '@' + versions[pkg] + '/' + source;
  const sri = ' integrity="sha384-' + hash + '" crossorigin="anonymous"';
  const tag = 'src="' + url + '"' + sri;
  if (!html.includes(tag)) throw new Error('Browser URL or integrity mismatch: ' + pkg);
  // Verify source bytes above; keep the offline MP3 encoder replaceable.
  html = html.replace(tag, 'src="./vendor/' + local + '"' + (pages ? sri : ''));
  fs.writeFileSync(path.join(stage, 'vendor', local), data);
  for (const f of fs.readdirSync(dir).filter(f => /^(licen[cs]e|copying|notice)(\.|$)/i.test(f))) {
    fs.copyFileSync(path.join(dir, f), path.join(notices, pkg.replace(/[^\w.-]/g, '_') + '-' + f));
  }
}
// Use the same locally served bank for Pages, Studio and packaged Electron.
fs.cpSync(path.join(project,'samples','salamander'),path.join(stage,'samples','salamander'),{recursive:true});
// Includes the module graph, classic worker and lazy Basic Pitch assets.
for (const file of require('./web-assets.cjs')) {
  const src = path.join(project, file), dest = path.join(stage, file);
  fs.mkdirSync(path.dirname(dest), {recursive:true});
  if (file === 'web/audio/sampler.js') {
    const code = fs.readFileSync(src, 'utf8');
    const url = 'https://tonejs.github.io/audio/salamander/';
    if (!code.includes(url)) throw Error('Unexpected sample bank URL');
    fs.writeFileSync(dest, code.replace(url, './samples/salamander/'));
  } else fs.copyFileSync(src, dest);
}
fs.writeFileSync(path.join(stage, 'index.html'), html);
fs.writeFileSync(path.join(stage, 'ABOUT.txt'),
  'Audio Processing Misc Piano. Salamander Grand Piano by Alexander Holm, CC BY 3.0. See licenses/Salamander.txt.\n' +
  'Third-party browser notices are in licenses/.\n' +
  'LAME (https://lame.sourceforge.io/) and lamejs 1.2.1 (https://github.com/zhuker/lamejs) provide MP3 encoding.\n' +
  'Unmodified lamejs (LGPL-3.0) is loaded as a separately replaceable JS library.\n');
console.log('Staged ' + (pages ? 'Pages' : 'offline') + ' app and pinned dependencies.');
