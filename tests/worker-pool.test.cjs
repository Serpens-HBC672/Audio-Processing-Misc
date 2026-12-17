const test = require('node:test'), assert = require('node:assert/strict');
const html = require('node:fs').readFileSync('index_optimized_v6.html','utf8');
const code = html.slice(html.indexOf('class WorkerPool {'),html.indexOf('const analyzerPool = new WorkerPool'));

function fixture(navigator={hardwareConcurrency:2}) {
  const timers=new Set(), workers=[];
  class Worker {
    constructor(){ workers.push(this); }
    postMessage(message){ if(message.fail) throw Error('clone'); this.message=message; }
    done(){ this.onmessage({data:{id:this.message.id,type:'done',result:42}}); }
    terminate(){ this.dead=true; }
  }
  const pool = require('node:vm').runInNewContext(code+'\nnew WorkerPool("")', {
    navigator, Worker, Blob, URL, revokeUrl:url=>URL.revokeObjectURL(url),
    setTimeout(fn,ms){ assert.equal(ms,30000); timers.add(fn); return fn; },
    clearTimeout(fn){ timers.delete(fn); }
  });
  return {pool,workers,timers};
}

test('model payload is shared only after success and only until worker expiry',async()=>{
  const {pool,workers,timers}=fixture();
  const payload=Object.freeze({net:{key:'bp2'}});
  const a=pool.run('bpwin',payload);
  assert.equal(workers[0].message.net,payload.net);
  workers[0].done(); await a;
  const b=pool.run('bpwin',payload);
  assert.equal(timers.size,0);
  assert.equal(workers[0].message.net,undefined);
  workers[0].done(); await b;
  assert.equal(timers.size,1);
  for(const expire of timers) expire();
  assert(workers[0].dead);
  const c=pool.run('bpwin',payload);
  assert.equal(workers[1].message.net,payload.net);
  workers[1].done(); await c;
  pool.terminate(); assert.equal(timers.size,0);
});

test('unreadable messages replace the worker and resume the queue',async()=>{
  const {pool,workers}=fixture();
  const bad=pool.run('pitch',{}), next=pool.run('pitch',{});
  workers[0].onmessageerror({});
  await assert.rejects(bad,/Worker/);
  assert(workers[0].dead);
  workers[1].done(); assert.equal(await next,42);
  await assert.rejects(pool.run('pitch',{fail:true}),/clone/);
  assert(workers[1].dead);
  pool.terminate();
});

test('termination rejects running and waiting jobs and caps desktop-mode iPad workers',async()=>{
  const {pool,workers}=fixture({hardwareConcurrency:10,platform:'MacIntel',maxTouchPoints:5});
  assert.equal(pool.size,3);
  const jobs=Array.from({length:5},()=>pool.run('pitch',{}));
  pool.terminate(); pool.terminate();
  await Promise.all(jobs.map(p=>assert.rejects(p,/已终止/)));
  assert.equal(workers.length,3);
  assert(workers.every(w=>w.dead));
  await assert.rejects(pool.run('pitch',{}),/Worker/);
});
