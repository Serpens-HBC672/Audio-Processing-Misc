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
if (!pages) {
  html = html.replace('https://tonejs.github.io/audio/salamander/', 'piano://app/unavailable-samples/');
  html = html.replace('<option value="sample" selected>真实钢琴采样</option>',
    '<option value="sample" disabled>真实钢琴采样（离线版未包含）</option>');
  html = html.replace('<option value="synth">', '<option value="synth" selected>');
  html = html.replace('id="btnLoadSamples"', 'id="btnLoadSamples" disabled hidden');
}
// Copy only the front-end files referenced by the entry point, not CLI modules.
fs.mkdirSync(path.join(stage, 'src'));
for (const [, file] of html.matchAll(/(?:src|href)="\.\/src\/([\w.-]+\.(?:js|css))"/g)) {
  fs.copyFileSync(path.join(project, 'src', file), path.join(stage, 'src', file));
}
fs.writeFileSync(path.join(stage, 'index.html'), html);
fs.writeFileSync(path.join(stage, 'ABOUT.txt'),
  'Audio Processing Misc Piano. The optional online Salamander samples are not bundled.\n' +
  'Third-party browser notices are in licenses/.\n' +
  'LAME (https://lame.sourceforge.io/) and lamejs 1.2.1 (https://github.com/zhuker/lamejs) provide MP3 encoding.\n' +
  'Unmodified lamejs (LGPL-3.0) is loaded as a separately replaceable JS library.\n');
console.log('Staged ' + (pages ? 'Pages' : 'offline') + ' app and pinned dependencies.');
