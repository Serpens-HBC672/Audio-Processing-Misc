const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.resolve(__dirname,'../src/studio.js'),'utf8');
function studio({local=true,partial=false,post}={}){
  const requests=[],nodes={};
  if(!partial){
    for(const name of ['studioBox','studioRoute','studioSeconds','transcriptionOptions',
      'studioHint','studioLimit','btnAnalyze'])nodes[name]={};
    nodes.studioRoute.value='instrument';
    Object.assign(nodes.studioSeconds,{value:'5',valueAsNumber:5,validity:{valid:true}});
  }
  const window={pianoFileKind:async()=>'wav'};
  const document={documentElement:{dataset:{}},getElementById:id=>nodes[id],querySelector:()=>local};
  const fetch=async(url,options)=>{
    requests.push(url);
    if(url==='/api/studio')return {ok:true,json:async()=>({vocals:false})};
    return post(options);
  };
  vm.runInNewContext(source,{window,document,location:{protocol:'http:',hostname:'127.0.0.1'},
    fetch,AbortController,DOMException});
  return {api:window.PianoStudio,requests};
}
test('no local request from static pages or incomplete studio controls',async()=>{
  for(const opts of [{local:false},{partial:true}]){
    const {api,requests}=studio(opts);
    assert.equal(api.active,false);
    assert.doesNotThrow(()=>api.movie({}));
    await assert.rejects(api.analyze({}),/不可用/);
    assert.deepEqual(requests,[]);
  }
});
test('a response decoded after cancellation cannot replace the newer result',async()=>{
  let done,started;
  const decoding=new Promise(resolve=>{started=resolve;});
  const slow=new Promise(resolve=>{done=resolve;});
  let n=0;
  const {api}=studio({post:()=>({ok:true,json:async()=>{
    if(n++===0){started();return slow;}
    return {notes:['new'],meta:{}};
  }})});
  const first=api.analyze({});
  await decoding;
  const current=await api.analyze({});
  done({notes:['old'],meta:{}});
  await assert.rejects(first,{name:'AbortError'});
  assert.equal(current.seq[0],'new');
});
test('keyboard layout has finite 88-key columns; degenerate inputs fail before division',()=>{
  const {columns}=require('../src/keyboard-layout.js');
  const {keys,whiteW,blackW}=columns(21,108,1800);
  assert.equal(keys.size,88);
  assert.equal(whiteW,1800/52);
  assert.equal(blackW,.6*whiteW);
  assert.ok([...keys.values()].every(k=>Number.isFinite(k.cx)&&k.width>0));
  for(const args of [[61,61,500],[64,60,500],[0,128,500],[60,63,0],[60,63,Infinity]]){
    assert.throws(()=>columns(...args),RangeError);
  }
});
test('hand palette accepts only own color names',()=>{
  const {color}=require('../src/piano-impact.js');
  for(const side of ['toString','constructor','__proto__','other']){
    assert.equal(color(60,side,'hands'),color(60,'raw','hands'));
  }
  assert.notEqual(color(60,'left','hands'),color(60,'right','hands'));
});
