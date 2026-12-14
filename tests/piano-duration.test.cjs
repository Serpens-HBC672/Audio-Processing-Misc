const test=require('node:test');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url'), path=require('node:path');
const load=import(pathToFileURL(path.resolve(__dirname,'../tools/refine-piano-duration.mjs')).href);
const SR=22050, freq=440, start=.12;
function tone({release=null,decay=0,partials=3}={}){
  const pcm=new Float32Array(SR);
  for(let i=0;i<pcm.length;i++){
    const t=i/SR-start;
    if(t<0)continue;
    const amp=Math.min(t/.009,1)*Math.exp(-decay*t)*(release===null?1:Math.exp(-Math.max(0,t-release)/.016));
    for(let h=1;h<=partials;h++)pcm[i]+=.20*amp*Math.sin(2*Math.PI*freq*h*t)/h;
  }
  return pcm;
}
const note=(at,dur,extras={})=>({start:at,dur,midi:69,vel:.7,hand:'right',...extras});

test('two or more decaying partials shorten a synthetic overlong note without altering identity',async()=>{
  const {refineDurations}=await load, n=Object.freeze(note(start,.39));
  const {notes:[out],stats}=refineDurations(tone({release:.17}),SR,[n]);
  assert.ok(Math.abs(out.dur-.17)<.04, 'estimated duration '+out.dur);
  assert.deepEqual({...out,dur:n.dur},n);
  assert.equal(n.dur,.39);assert.equal(stats.acoustic,1);
});

test('no uniform shortening on silence, steady tones, or slow continuous decay',async()=>{
  const {refineDurations}=await load,n=note(start,.5);
  for(const x of [new Float32Array(SR),tone(),tone({decay:2})]){
    const out=refineDurations(x,SR,[n]);
    assert.deepEqual(out.notes,[n]);assert.equal(out.stats.unchanged,1);
  }
});

test('bounds overlaps only for the same key; preserves original note order, starts, count, unrelated notes', async()=>{
  const {refineDurations}=await load;
  const n1=note(.10,.35),n2=note(.31,.10),other=note(.11,.30,{midi:72});
  const out=refineDurations(new Float32Array(SR),SR,[n2,other,n1]);
  assert.deepEqual(out.notes,[n2,other,{...n1,dur:n2.start-n1.start}]);assert.equal(out.stats.reattack,1);
});

test('does not turn a clip cut or a very short event into a guessed release',async()=>{
  const {refineDurations}=await load,n=[note(.9,.21),note(start,.04)];
  assert.deepEqual(refineDurations(tone({release:.025}),SR,n).notes,n);
});

test('empty note sequences work; malformed durations fail rather than silently modifying data',async()=>{
  const {refineDurations}=await load;
  assert.deepEqual(refineDurations(new Float32Array(SR),SR,[]).notes,[]);
  assert.throws(()=>refineDurations(new Float32Array(SR),SR,[note(start,NaN)]),/Invalid note/);
});
