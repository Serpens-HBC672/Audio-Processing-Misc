// The browser surface shared by desktop, Pages and local test servers.
// Never serve the entire repository, optional models, or CLI-only sources.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const files = [
  'src/score-kernel.js', 'src/keyboard-layout.js', 'src/piano-impact.js',
  'src/piano-roll.js', 'src/studio.js', 'src/studio.css', 'src/midi.js',
  'src/analysis.js', 'src/basic-pitch/graph.json', 'src/basic-pitch/weights.bin',
  'src/basic-pitch/simd.wasm', 'src/basic-pitch/scalar.wasm',
];
function collect(dir) {
  for (const entry of fs.readdirSync(path.join(root, dir), {withFileTypes:true})) {
    const name = dir + '/' + entry.name;
    if (entry.isDirectory()) collect(name);
    else if (entry.isFile() && /\.(js|css)$/.test(name)) files.push(name);
  }
}
collect('web');
module.exports = files.sort();
