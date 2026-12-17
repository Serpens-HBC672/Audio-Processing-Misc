// Requires ffmpeg, Playwright and Chromium. No user recording or Internet audio is used.
// CHROMIUM=/path QA_VENDOR_MAP=/path/map.json node tests/browser-media-import.cjs
// Optional ELECTRON_CDP=http://127.0.0.1:9222 tests an already-open staged piano:// desktop app instead.
const assert=require('node:assert/strict'), fs=require('node:fs/promises'), os=require('node:os'), http=require('node:http'), path=require('node:path');
const {execFileSync}=require('node:child_process'), {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
(async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'media-piano-')), f=n=>path.join(dir,n);
  const ff=(...args)=>execFileSync('ffmpeg',['-nostdin','-hide_banner','-loglevel','error','-y',...args]);
  let srv,b,ctx;
  try{
    // Two distinct pitched notes plus a video stream; ensure results aren't a success toast for silence.
    ff('-f','lavfi','-i','sine=frequency=440:d=1','-f','lavfi','-i','sine=frequency=523.25:d=1','-filter_complex','[0:a][1:a]concat=n=2:v=0:a=1','-ar','44100',f('two.wav'));
    ff('-f','lavfi','-i','color=c=blue:s=48x48:r=5:d=2','-i',f('two.wav'),'-c:v','mpeg4','-c:a','aac','-shortest',f('two.mp4'));
    ff('-i',f('two.mp4'),'-vn','-c:a','copy','-movflags','+faststart',f('two.m4a'));
    ff('-i',f('two.mp4'),'-an','-c:v','copy',f('no-audio.mp4'));
    ff('-f','lavfi','-i','color=c=blue:s=48x48:r=5:d=2','-i',f('two.wav'),'-c:v','libvpx','-c:a','libopus','-shortest',f('two.webm'));
    ff('-i',f('two.webm'),'-vn','-c:a','copy',f('two.ogg'));
    ff('-i',f('two.wav'),'-c:a','flac',f('two.flac'));ff('-i',f('two.wav'),'-c:a','libmp3lame',f('two.mp3'));
    await fs.writeFile(f('bad.m4a'),Buffer.from('broken media, no audio bytes'));
    await fs.writeFile(f('document.txt'),'ordinary text');
    const vendor=process.env.QA_VENDOR_MAP?JSON.parse(await fs.readFile(process.env.QA_VENDOR_MAP)):{};
    let page;
    if(process.env.ELECTRON_CDP) {
      b=await chromium.connectOverCDP(process.env.ELECTRON_CDP);ctx=b.contexts()[0];page=ctx.pages().find(p=>p.url().startsWith('piano://'));
      assert(page,'staged Electron window must already be open');
    } else {
      const routes=new Map(['/app','/src/keyboard-layout.js','/src/piano-impact.js','/src/piano-roll.js','/src/score-kernel.js','/src/studio.js','/src/studio.css'].map(n=>[n,n==='/app'?path.join(root,'index_optimized_v6.html'):path.join(root,n)]));
      srv=http.createServer(async(req,res)=>{if(!routes.has(req.url)||req.method!=='GET'){res.writeHead(404).end();return;}
        try{res.setHeader('content-type',req.url==='/app'?'text/html; charset=utf-8':req.url.endsWith('.css')?'text/css':'application/javascript');res.end(await fs.readFile(routes.get(req.url)));}catch{res.writeHead(500).end();}});
      await new Promise(r=>srv.listen(0,'127.0.0.1',r));
      b=await chromium.launch({executablePath:process.env.CHROMIUM||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
      ctx=await b.newContext({ignoreHTTPSErrors:true});page=await ctx.newPage();
      await page.route('https://cdn.jsdelivr.net/**',r=>vendor[r.request().url()]?r.fulfill({path:vendor[r.request().url()],contentType:'application/javascript',headers:{'access-control-allow-origin':'*'}}):r.continue());
      await page.goto('http://127.0.0.1:'+srv.address().port+'/app',{waitUntil:'domcontentloaded'});
    }
    const errors=[],uploads=[];page.on('pageerror',e=>errors.push(String(e)));
    page.on('request',r=>{if(r.method()!=='GET'&&r.method()!=='HEAD')uploads.push(r.url());});
    await page.waitForFunction(()=>window.__appReady);
    const choose=async(n)=>page.locator('#fileInput').setInputFiles(f(n));
    const status=re=>page.waitForFunction(r=>new RegExp(r).test(document.querySelector('#status').textContent),re,{timeout:20000});
    // Audio track, not the extension or the presence of video pixels, must determine the result.
    const results=[];
    for(const n of ['two.mp4','two.m4a','two.webm','two.ogg','two.flac','two.mp3','two.wav']){
      if(n==='two.webm') { // same File path as an OS drag; no server upload
        const data=(await fs.readFile(f(n))).toString('base64');
        await page.evaluate(({data,n})=>{const dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],n,{type:'video/webm'}));
          document.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));},{data,n});
      }else await choose(n);
      await page.waitForFunction(name=>document.querySelector('#fileMeta').textContent.startsWith(name),n);
      await status('解码完成');
      assert.equal(await page.locator('#btnAnalyze').isEnabled(),true);
      await page.locator('#selPitchAlgo').selectOption('bp');await page.locator('#btnAnalyze').click();await status('分析完成');
      const stats=JSON.parse(await page.locator('#stats').textContent());
      assert.match(stats.engine,/WASM/);assert(stats.durationSec>1.85&&stats.durationSec<2.2,'expected both audio notes');
      const list=await page.locator('#noteList').textContent();
      assert.match(list,/M\s*69/);assert.match(list,/M\s*72/);
      if(n==='two.mp4'&&!process.env.ELECTRON_CDP) { // Download the actual video-derived MIDI.
        const download=page.waitForEvent('download');await page.locator('#downloadMidi').evaluate(el=>el.click());
        const stream=await (await download).createReadStream();const chunks=[];for await(const c of stream)chunks.push(c);
        const bytes=Buffer.concat(chunks);assert.equal(bytes.toString('ascii',0,4),'MThd');
        await page.locator('#midiInput').setInputFiles({name:'video-transcription.mid',mimeType:'audio/midi',buffer:bytes});
        await status('MIDI 已加载');assert.equal(JSON.parse(await page.locator('#stats').textContent()).notes,2);
        const restored=await page.locator('#noteList').textContent();assert.match(restored,/M\s*69/);assert.match(restored,/M\s*72/);
      }
      results.push([n,stats.durationSec,stats.notes,stats.engine]);
    }
    // A rejected selection must immediately disable analysis of the previously valid file.
    await choose('document.txt');await status('不支持该文件类型');assert(await page.locator('#btnAnalyze').isDisabled());
    await choose('two.m4a');await status('解码完成');assert(await page.locator('#btnAnalyze').isEnabled());
    await choose('no-audio.mp4');await status('没有音轨');assert(await page.locator('#btnAnalyze').isDisabled());
    await choose('bad.m4a');await status('此设备无法读取该媒体的音轨');assert(await page.locator('#btnAnalyze').isDisabled());
    await choose('document.txt');await status('不支持该文件类型');assert(await page.locator('#btnAnalyze').isDisabled());
    await choose('two.mp4');await status('解码完成');assert(await page.locator('#btnAnalyze').isEnabled());
    // Delay only A's native decode callback. Real file B wins even if A settles *after* it.
    for(const failure of [true,false]){
      await page.evaluate(failure=>{
        const p=(window.AudioContext||window.webkitAudioContext).prototype, native=p.decodeAudioData;
        delete window.__releaseOldDecode;
        p.decodeAudioData=function(ab,ok,fail){
          p.decodeAudioData=native;
          return new Promise((resolve,reject)=>{window.__releaseOldDecode=()=>{
            if(failure){fail(new Error('simulated late native error'));reject(new Error('late decode'));return;}
            native.call(this,ab).then(v=>{ok(v);resolve(v);},err=>{fail(err);reject(err);});
          };});
        };
      },failure);
      await choose('two.m4a');await page.waitForFunction(()=>typeof window.__releaseOldDecode==='function');
      if(failure){await choose('two.mp4');await status('解码完成');}
      else {await choose('document.txt');await status('不支持该文件类型');}
      const before=await page.locator('#status').textContent();
      await page.evaluate(()=>window.__releaseOldDecode());await page.waitForTimeout(220);
      assert.equal(await page.locator('#status').textContent(),before,'outdated decode overwrote current status');
      assert.equal(await page.locator('#btnAnalyze').isEnabled(),failure,'outdated decode changed Analyse state');
      assert.equal(await page.locator('#btnDecode').isEnabled(),failure,'outdated finally changed Decode state');
    }
    if(process.env.MEDIA_SOURCE){ // Optional locally supplied real recording. Smoke test, not reference-note accuracy.
      ff('-f','lavfi','-i','color=c=blue:s=48x48:r=5:d=12','-i',process.env.MEDIA_SOURCE,'-map','0:v','-map','1:a:0',
        '-t','12','-c:v','mpeg4','-c:a','aac','-shortest',f('recording.mp4'));
      await choose('recording.mp4');
      await page.waitForFunction(()=>document.querySelector('#fileMeta').textContent.startsWith('recording.mp4'));
      await status('解码完成');await page.locator('#btnAnalyze').click();await status('分析完成');
      const stats=JSON.parse(await page.locator('#stats').textContent());assert(stats.durationSec>0&&stats.notes>0);assert.match(stats.engine,/WASM/);
      results.push(['user-supplied test recording / MP4+AAC',stats.durationSec,stats.notes,stats.engine]);
    }
    assert.deepEqual(errors,[]);assert.deepEqual(uploads,[]);
    console.log(JSON.stringify({runtime:await page.evaluate(()=>navigator.userAgent),results,videoOnly:'explicit no-audio message',corrupt:'codec/damage guidance',unsupported:'rejected',afterFailure:'MP4 decoded again',nonGetRequests:uploads.length}));
  }finally{if(b)await b.close();if(srv)await new Promise(r=>srv.close(r));await fs.rm(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
