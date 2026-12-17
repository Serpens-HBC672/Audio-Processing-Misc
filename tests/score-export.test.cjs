const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname,'../index_optimized_v6.html'),'utf8');
const helpers = html.slice(html.indexOf('function visibleScorePage('), html.indexOf('async function withScoreCanvas('));
const {visibleScorePage, scoreRasterSize} = vm.runInNewContext(helpers+'\n({visibleScorePage,scoreRasterSize})');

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
