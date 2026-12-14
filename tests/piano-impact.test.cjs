const test=require('node:test'),assert=require('node:assert/strict');
const {color,Impact,advance}=require('../src/piano-impact.js');
test('12 different pitch classes; distinct hand colors without a green default',()=>{
  assert.equal(new Set(Array.from({length:12},(_,i)=>color(i))).size,12);
  assert.equal(color(60),color(72));
  assert.notEqual(color(60,'left','hands'),color(60,'right','hands'));
  assert.equal(color(60,'left','hands'),color(71,'left','hands'));
});
test('repeat attacks and simultaneous notes fire once; background or seek does not replay them',()=>{
  const seq=[{midi:60,start:0},{midi:64,start:.2},{midi:60,start:.2},{midi:60,start:.4},{midi:63,start:5}];
  let cursor=0,trace=[];
  for(const t of [-.1,0,.01,.19,.21,.36,4.9,5.01,5.1])cursor=advance(seq,cursor,t,n=>trace.push([n.start,n.midi]));
  assert.deepEqual(trace,[[0,60],[.2,64],[.2,60],[5,63]]);
  assert.equal(cursor,seq.length);
});
test('contact pools are bounded and resolve to an idle renderer',()=>{
  const impact=new Impact({limit:84,random:()=>.5});
  const key={x:10,w:26};
  for(let i=0;i<100;i++)impact.hit(key,200,'#a097ff',1,1);
  assert.equal(impact.count(1),84);assert.equal(impact.count(1.7),0);
  impact.enabled=false; assert.equal(impact.hit(key,200,'#a097ff',1,2),0);
  impact.enabled=true;impact.hit(key,200,'#ffb465',.7,3);
  assert(impact.count(3)>0);impact.reset();assert.equal(impact.count(3),0);
});
