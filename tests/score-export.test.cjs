const test = require('node:test');
const assert = require('node:assert/strict');
const loadModule = require('./load-browser-module.cjs');
const { visibleScorePage, scoreRasterSize } = loadModule('score/geometry');

test('current-page PNG follows the most visible score page, not the first page',()=>{
  const pages=[-700,100,900].map(top=>({getBoundingClientRect:()=>({top,bottom:top+780})}));
  assert.equal(visibleScorePage(pages,{top:0,bottom:520}),1);
  assert.equal(visibleScorePage(pages,{top:820,bottom:1340}),2);
});

test('score rasterization bounds both pixel count and edge length while retaining aspect ratio',()=>{
  for (const [w,h] of [[900,1273],[8000,12000],[20000,1000]]) {
    const [width,height]=scoreRasterSize(w,h,1.25);
    assert.ok(width*height<=8*1024*1024);
    assert.ok(Math.max(width,height)<=4096);
    assert.ok(Math.abs((width/height)/(w/h)-1)<.01);
  }
  assert.equal(scoreRasterSize(900,1200,1.25)[0],1125);
});
