// Isolate timers, Worker and Web Audio in unit tests. Browser smoke tests load
// the native module graph. A missing injected dependency should fail the test.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
module.exports = function loadBrowserModule(name, dependencies = {}) {
  const filename = path.resolve(__dirname, '../web', name + '.js');
  const source = fs.readFileSync(filename, 'utf8')
    .replace(/^import .*;$/gm, '')
    .replace(/^export \{ (.+) \};$/m, '({ $1 })');
  return vm.runInNewContext("'use strict';\n" + source, dependencies, {filename});
};
