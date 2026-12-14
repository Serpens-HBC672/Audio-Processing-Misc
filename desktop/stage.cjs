const fs = require('node:fs');
const path = require('node:path');
const project = path.dirname(__dirname);
const stage = path.join(__dirname, 'stage');
const modules = path.join(__dirname, 'node_modules');

const vendor = [
  ['@tailwindcss/browser@4', '@tailwindcss/browser', 'dist/index.global.js', 'tailwind.js'],
  ['lamejs@1.2.1/lame.min.js', 'lamejs', 'lame.min.js', 'lame.min.js'],
  ['opensheetmusicdisplay@1.8.9/build/opensheetmusicdisplay.min.js', 'opensheetmusicdisplay', 'build/opensheetmusicdisplay.min.js', 'osmd.js'],
  ['jspdf@2.5.1/dist/jspdf.umd.min.js', 'jspdf', 'dist/jspdf.umd.min.js', 'jspdf.js'],
  ['jszip@3.10.1/dist/jszip.min.js', 'jszip', 'dist/jszip.min.js', 'jszip.js'],
  ['file-saver@2.0.5/dist/FileSaver.min.js', 'file-saver', 'dist/FileSaver.min.js', 'file-saver.js'],
];
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, 'vendor'), { recursive: true });
const notices = path.join(stage, 'licenses');
if (fs.existsSync(path.join(project, 'docs', 'licenses'))) {
  fs.cpSync(path.join(project, 'docs', 'licenses'), notices, { recursive: true });
}
fs.mkdirSync(notices, { recursive: true });
let html = fs.readFileSync(path.join(project, 'index_optimized_v6.html'), 'utf8');
for (const [cdn, pkg, source, local] of vendor) {
  const tag = 'src="https://cdn.jsdelivr.net/npm/' + cdn + '"';
  if (!html.includes(tag)) throw new Error('Expected browser dependency missing: ' + cdn);
  html = html.replace(tag, 'src="./vendor/' + local + '"');
  const dir = path.join(modules, pkg);
  fs.copyFileSync(path.join(dir, source), path.join(stage, 'vendor', local));
  for (const f of fs.readdirSync(dir).filter(f => /^(licen[cs]e|copying|notice)(\.|$)/i.test(f))) {
    fs.copyFileSync(path.join(dir, f), path.join(notices, pkg.replace(/[^\w.-]/g, '_') + '-' + f));
  }
}
html = html.replace('https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js', 'piano://app/vendor/lame.min.js');
html = html.replace('https://tonejs.github.io/audio/salamander/', 'piano://app/unavailable-samples/');
html = html.replace('<option value="sample" selected>真实钢琴采样</option>',
  '<option value="sample" disabled>真实钢琴采样（离线版未包含）</option>');
html = html.replace('<option value="synth">', '<option value="synth" selected>');
html = html.replace('id="btnLoadSamples"', 'id="btnLoadSamples" disabled hidden');
fs.cpSync(path.join(project, 'src'), path.join(stage, 'src'), { recursive: true });
fs.writeFileSync(path.join(stage, 'index.html'), html);
fs.writeFileSync(path.join(stage, 'ABOUT.txt'),
  'Audio Processing Misc Piano. The desktop bundle uses the built-in synthesizer.\n' +
  'The optional online Salamander samples are not distributed in this executable.\n' +
  'Third-party browser notices are in licenses/.\n' +
  'LAME (https://lame.sourceforge.io/) and lamejs 1.2.1 (https://github.com/zhuker/lamejs) provide MP3 encoding.\n' +
  'Unmodified lamejs (LGPL-3.0) is loaded as a separately replaceable JS library.\n');
console.log('Staged offline browser app and pinned dependencies.');
