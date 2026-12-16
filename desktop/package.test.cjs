const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const staging = path.join(__dirname, 'stage');
test('desktop stage is offline, retains worker/audio dependencies, and defaults to synth', () => {
  execFileSync(process.execPath, [path.join(__dirname, 'stage.cjs')]);
  const html = fs.readFileSync(path.join(staging, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /<script[^>]+src="https?:/i);
  assert.match(html, /id="lamejs-script" src="\.\/vendor\/lame\.min\.js"/);
  assert.doesNotMatch(html, /cdn\.jsdelivr\.net/);
  assert.deepEqual(fs.readdirSync(path.join(staging, 'src')).sort(),
    ['keyboard-layout.js', 'piano-impact.js', 'piano-roll.js', 'score-kernel.js', 'studio.css', 'studio.js']);
  assert.match(html, /value="synth" selected/);
  assert.match(html, /id="btnLoadSamples" disabled hidden/);
  assert.match(html, /value="sample" disabled/);
  assert.match(html, /src="\.\/src\/score-kernel.js"/);
  for (const asset of ['tailwind.js', 'lame.min.js', 'osmd.js', 'jspdf.js', 'jszip.js', 'file-saver.js']) {
    assert(fs.statSync(path.join(staging, 'vendor', asset)).size > 1000);
  }
});

test('the CI smoke driver, path switch and synthetic MP4 stay outside production', () => {
  const manifest = require('./package.json');
  const fixture = 'fixtures/smoke-tone.mp4';
  assert.deepEqual(manifest.build.files, ['main.cjs', 'stage/**']);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'),
    /smoke\.cjs|piano-smoke-result|writeFile/);
  assert.equal(fs.readFileSync(path.join(__dirname, fixture)).toString('ascii', 4, 8), 'ftyp');
});

test('shared roll is reproducible across frame rates, reduced motion and seeks', () => {
  const {createCanvas}=require('@napi-rs/canvas');
  globalThis.PianoKeyLayout = require('../src/keyboard-layout.js');
  globalThis.PianoImpact=require('../src/piano-impact.js');
  require('../src/piano-roll.js');
  const {Scene,eventsFor}=PianoRoll;
  const notes=[
    {midi:60,start:7,dur:5,vel:.65,hand:'left'},
    {midi:61,start:8,dur:.2,vel:.8,hand:'right'},
    {midi:61,start:8.15,dur:.4,vel:.7,hand:'right'}
  ];
  const events=eventsFor(notes,'hands');
  assert(Math.abs(events[0][0]-1.84)<1e-9);
  const target=createCanvas(960,540);
  const scene=new Scene(target,createCanvas);
  scene.setEvents(events);
  const at=(t,effects=true,labels=false)=>{
    scene.draw(t,{effects,labels});
    return Buffer.from(target.data());
  };
  const hit=at(3.1);
  assert(scene.impact.count(3.1)>0);
  const quiet=at(3.1,false);
  assert.equal(scene.impact.count(3.1),0);
  assert(!hit.equals(quiet));
  assert(!quiet.equals(at(3.1,false,true)));
  for(const fps of [24,30,60]) {
    for(let n=0;n<3.1*fps;n++) scene.draw(n/fps);
    assert(hit.equals(at(3.1)), 'same attacks should replay the same sparks');
  }
  assert.deepEqual([...scene.draw(5).keys()],[60]);
  assert.equal(scene.draw(7).size,0);
  assert(hit.equals(at(3.1)));
});
