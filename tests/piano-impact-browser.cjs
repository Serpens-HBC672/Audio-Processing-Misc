const {chromium,devices}=require('playwright'),fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
(async()=>{
 const output=path.resolve(process.argv[2]||'/tmp/piano-impact-qa');
 fs.mkdirSync(output,{recursive:true});
 const cfg=JSON.parse(fs.readFileSync(process.env.QA_VENDOR_MAP,'utf8'));
 const url=process.env.PIANO_PAGE||'file://'+process.cwd()+'/index_optimized_v6.html';
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox','--allow-file-access-from-files','--disable-dev-shm-usage','--ignore-certificate-errors','--autoplay-policy=no-user-gesture-required']});
 try{
  for(const [name,device] of [['desktop',{viewport:{width:1360,height:900}}],['mobile',devices['iPhone 13']]]){
   const page=await browser.newPage(device), errors=[];
   page.on('pageerror',e=>errors.push(e.message));
   await page.route('https://cdn.jsdelivr.net/**',r=>cfg[r.request().url()]?r.fulfill({path:cfg[r.request().url()],contentType:'application/javascript',headers:{'access-control-allow-origin':'*'}}):r.continue());
   await page.goto(url,{waitUntil:'domcontentloaded'});
   await page.waitForFunction(()=>window.__appReady);
   await page.evaluate(()=>{
    window._impactStats={frames:[],pixels:0,tints:[],sprites:0,hitCalls:[]};
    const proto=window.PianoImpact.Impact.prototype, oldHit=proto.hit, oldDraw=proto.draw;
    proto.hit=function(k,y,col,vel,t){const x=oldHit.call(this,k,y,col,vel,t);if(x>0)_impactStats.hitCalls.push({x:k.x+k.w/2,y,col,n:x});return x;};
    proto.draw=function(g,t){const now=performance.now(), result=oldDraw.call(this,g,t);if(result)_impactStats.frames.push(performance.now()-now);
      _impactStats.sprites=Math.max(_impactStats.sprites,this.sprites.size);
      return result;};
   });
   await page.locator('#btnDemo').click();
   await page.waitForFunction(()=>_impactStats.hitCalls.length>=3,{},{timeout:10000});
   await page.locator('#pianoSection').screenshot({path:path.join(output,name+'-keys.png')});
   await page.waitForFunction(()=>_impactStats.hitCalls.length===8,{},{timeout:10000});
   const enabled=await page.evaluate(()=>{
     const s=_impactStats,v=s.frames.sort((a,b)=>a-b);
     return {contacts:s.hitCalls.length,colors:new Set(s.hitCalls.map(x=>x.col)).size,p95Ms:+v[Math.floor(.95*(v.length-1))].toFixed(2),sprites:s.sprites,frames:v.length,
        // Lowest-power canvas returns transparent pixels outside stage after stop.
        playbackLabel:document.querySelector('#fallHint').textContent};
   });
   assert(enabled.colors>=6);assert(enabled.frames>8);
   await page.locator('#pianoEffects').uncheck();
   await page.locator('#btnDemo').click();
   await new Promise(r=>setTimeout(r,2500));
   assert.equal(await page.evaluate(()=>_impactStats.hitCalls.length),8);
   // Stop the still-running manual-off demo first. Re-enabling effects in
   // the middle of that demo intentionally reconstructs its live particles;
   // those hits occurred before the OS reduced-motion flag took effect.
   await page.locator('#btnStopPlayback').evaluate(button => button.click());
   await page.locator('#pianoEffects').check();
   await page.emulateMedia({reducedMotion:'reduce'});
   await page.waitForFunction(()=>matchMedia('(prefers-reduced-motion: reduce)').matches);
   await page.locator('#btnDemo').click();
   await page.waitForFunction(()=>document.querySelector('#pianoEffects').disabled);
   assert(await page.locator('#pianoEffects').isChecked());
   await new Promise(r=>setTimeout(r,2500));
   assert.equal(await page.evaluate(()=>_impactStats.hitCalls.length),8);
   assert.deepEqual(errors,[]);
   console.log(JSON.stringify({name,...enabled,toggleOff:true,reducedMotion:true,pageErrors:errors.length}));
   await page.close();
  }
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
