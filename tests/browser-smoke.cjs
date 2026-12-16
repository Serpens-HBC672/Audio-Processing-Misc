/* End-to-end check; npm install --no-save playwright then install Chromium or set CHROMIUM. */
const {chromium, devices}=require('playwright');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
(async()=>{
 const base=process.argv[2], files=process.argv[3];
 const ScoreKernel=require('../src/score-kernel.js');
 const vendor=process.env.QA_VENDOR_MAP ? JSON.parse(fs.readFileSync(process.env.QA_VENDOR_MAP,'utf8')) : {};
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox','--allow-file-access-from-files','--disable-dev-shm-usage','--ignore-certificate-errors']});
 try{
  for(const [name,device] of [['desktop',{viewport:{width:1440,height:900}}],['mobile',devices['iPhone 13']]]){
   const ctx=await browser.newContext({...device,acceptDownloads:true,ignoreHTTPSErrors:true}); const page=await ctx.newPage();
   const errors=[],failed=[];page.on('pageerror',e=>errors.push(e.message));page.on('requestfailed',r=>failed.push([r.url(),r.failure().errorText]));
   await page.route('https://cdn.jsdelivr.net/**',r=>vendor[r.request().url()]?r.fulfill({path:vendor[r.request().url()],contentType:'application/javascript',headers:{'access-control-allow-origin':'*'}}):r.continue());
   await page.goto(base,{waitUntil:'domcontentloaded',timeout:25000});
   await page.waitForFunction(()=>globalThis.__appReady===true,null,{timeout:20000});
   assert.equal(await page.locator('#fileInput').getAttribute('accept').then(x=>x.includes('.wav')),true);
   await page.locator('#fileInput').setInputFiles(path.join(files,name==='desktop'?'solo.wav':'mix.mp3'));
   await page.waitForFunction(()=>document.getElementById('status').textContent.includes('解码完成'),{},{timeout:20000});
   await page.locator('#selPitchAlgo').selectOption('bp');
   await page.evaluate(()=>{window.__long=[];window.__gap=[];let prev=performance.now();
    setInterval(()=>{let now=performance.now();window.__gap.push(now-prev);prev=now;},20);
    try{new PerformanceObserver(l=>window.__long.push(...l.getEntries().map(e=>e.duration))).observe({type:'longtask'});}catch{}
   });
   await page.locator('#btnAnalyze').click();
   await page.waitForFunction(()=>document.getElementById('status').textContent.includes('分析完成'),{},{timeout:25000});
   const stats=JSON.parse(await page.locator('#stats').textContent());
   assert(stats.notes>0);assert(stats.engine.includes('WASM'));
   const peak=await page.evaluate(()=>({long:window.__long,maxInterval:Math.round(Math.max(0,...window.__gap)),viewport:[innerWidth,document.documentElement.scrollWidth]}));
   assert.equal(peak.viewport[0],peak.viewport[1],'horizontal page overflow');
   if(await page.locator('[role=tab]').count()){
     await page.locator('[role=tab][aria-selected=true]').focus();
     await page.keyboard.press('ArrowRight'); assert(await page.locator('[role=tab][aria-selected=true]').evaluate(e=>e===document.activeElement));
   }
   await page.getByRole('tab',{name:/时间轴/}).click();
   await page.locator('#noteNext').click();await page.locator('#noteHand').selectOption('left');
   assert.equal(await page.locator('#noteHand').inputValue(),'left');
   await page.screenshot({path:path.join(files,'editor-'+name+'.png')});
   const requested=page.waitForEvent('download');
   await page.locator('#downloadXml').evaluate(node=>node.click());
   const downloaded=await requested; await downloaded.saveAs(path.join(files,'browser-'+name+'.musicxml'));
   assert(fs.readFileSync(path.join(files,'browser-'+name+'.musicxml'),'utf8').includes('<staves>2</staves>'));
   const tab=page.getByRole('tab',{name:/琴谱/});await tab.click();
   await page.locator('#btnScoreRender').click();
   await page.waitForFunction(()=>document.querySelectorAll('#scoreContainer svg').length>0,{},{timeout:15000});
   for(const [id,name,magic] of [['btnExportScorePng','score.png','89504e470d0a1a0a'],['btnExportScorePdf','score.pdf','25504446']]){
     const pending=page.waitForEvent('download',{timeout:20000});
     await page.locator('#'+id).click();
     const out=await pending;
     await out.saveAs(path.join(files,'browser-'+(device.isMobile?'mobile':'desktop')+'-'+name));
     assert(fs.readFileSync(path.join(files,'browser-'+(device.isMobile?'mobile':'desktop')+'-'+name)).toString('hex').startsWith(magic));
   }
   await page.locator('#midiInput').setInputFiles(path.join(files,'metadata.mid'));
   await page.waitForFunction(()=>document.getElementById('status').textContent.includes('MIDI 已加载'),{},{timeout:16000});
   await page.locator('#scoreRepeatFrom').evaluate(el=>el.closest('details').open=true);
   await page.locator('#scoreRepeatFrom').fill('1');await page.locator('#scoreRepeatTo').fill('2');
   await page.locator('#scoreRepeatTo').press('Tab');
   const xmlReq=page.waitForEvent('download');await page.locator('#downloadXml').evaluate(e=>e.click());
   const xmlDl=await xmlReq,xmlPath=path.join(files,'metadata-'+name+'.musicxml');await xmlDl.saveAs(xmlPath);
   const xml=fs.readFileSync(xmlPath,'utf8');
   for(const k of ['<beats>6</beats>','<beat-type>8</beat-type>','<fifths>2</fifths>','<mode>minor</mode>','repeat direction="forward"','repeat direction="backward"','<sound tempo="100"'])assert(xml.includes(k),k);
   const midReq=page.waitForEvent('download');await page.locator('#downloadMidi').evaluate(e=>e.click());
   const midDl=await midReq,midPath=path.join(files,'roundtrip-'+name+'.mid');await midDl.saveAs(midPath);
   const roundTrip=ScoreKernel.readMidiMeta(fs.readFileSync(midPath));
   assert(roundTrip.meters.some(e=>e.beats===6&&e.unit===8));assert(roundTrip.keys.some(e=>e.fifths===2&&e.mode==='minor'));
   assert(roundTrip.tempos.some(e=>Math.abs(e.bpm-100)<0.05));
   const screenshot=await page.screenshot({path:path.join(files,'browser-'+name+'.png')});
   console.log(JSON.stringify({name,stats,peak,errors,failed,screenshotBytes:screenshot.length}));
   assert.equal(errors.length,0);
   await ctx.close();
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
