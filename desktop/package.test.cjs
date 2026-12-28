const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const staging = path.join(__dirname, 'stage');
test('desktop stage is offline, retains worker/audio dependencies, and includes the offline sample bank', () => {
  execFileSync(process.execPath, [path.join(__dirname, 'stage.cjs')]);
  const html = fs.readFileSync(path.join(staging, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /<script[^>]+src="https?:/i);
  assert.match(html, /id="lamejs-script" src="\.\/vendor\/lame\.min\.js"/);
  assert.doesNotMatch(html, /cdn\.jsdelivr\.net/);
  assert.deepEqual(fs.readdirSync(path.join(staging, 'src')).sort(),
    ['analysis.js', 'basic-pitch', 'keyboard-layout.js', 'midi.js', 'piano-impact.js', 'piano-roll.js', 'score-kernel.js', 'studio.css', 'studio.js']);
  assert.match(html, /value="sample" selected/);
  for (const file of require('./web-assets.cjs')) {
    assert.ok(fs.statSync(path.join(staging, file)).size > 0, file);
  }
  assert.match(fs.readFileSync(path.join(staging, 'web/audio/sampler.js'), 'utf8'), /SALAMANDER_BASE = '\.\/samples\/salamander\//);
  assert.equal(fs.readdirSync(path.join(staging,'samples','salamander')).filter(x=>x.endsWith('.mp3')).length,30);
  assert.ok(fs.existsSync(path.join(staging,'licenses','Salamander.txt')));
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

test('song credits render with a moving underline only in banner mode', () => {
  const {createCanvas}=require('@napi-rs/canvas');
  globalThis.PianoKeyLayout=require('../src/keyboard-layout.js');
  globalThis.PianoImpact=require('../src/piano-impact.js');
  require('../src/piano-roll.js');
  const canvas=createCanvas(1280,720), scene=new PianoRoll.Scene(canvas,createCanvas);
  const render=(style,progress,title='一切按计划进行')=>{
    scene.draw(1,{card:{style,title,artist:'钢琴改编'},progress,effects:false});
    return Buffer.from(canvas.data());
  };
  const plain=render('none',0),corner=render('corner',0);
  assert.ok(!plain.equals(corner));
  assert.ok(corner.equals(render('corner',.7)));
  assert.ok(plain.subarray(144*1280*4).equals(corner.subarray(144*1280*4)));
  const banner=render('banner',.25), later=render('banner',.75);
  assert.ok(banner.subarray(0,74*1280*4).equals(later.subarray(0,74*1280*4)));
  assert.ok(banner.subarray(76*1280*4).equals(plain.subarray(76*1280*4)));
  const mid=(74*1280+640)*4;
  assert.notEqual(banner[mid],later[mid]);
  assert.ok(!banner.equals(render('banner',.25,'Love Story')));
});
