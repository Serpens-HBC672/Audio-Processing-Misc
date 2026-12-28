// Spotify Basic Pitch, Apache-2.0. See docs/licenses and docs/model-redistribution.md.
// Both runtimes use the same model and WASM kernels, without a Base64 round trip.
const fs = require('node:fs');
const path = require('node:path');
const read = file => {
  const bytes = fs.readFileSync(path.join(__dirname, 'basic-pitch', file));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};
module.exports = {
  spec: require('./basic-pitch/graph.json'),
  w: read('weights.bin'),
  simd: read('simd.wasm'),
  scalar: read('scalar.wasm'),
};
