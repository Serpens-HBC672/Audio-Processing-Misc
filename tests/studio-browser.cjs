// CHROMIUM=... node tests/studio-browser.cjs /tmp/studio-check [own-song.mp3 own-band.wav]
// The project is staged first and its loopback service is spawned in this test.
const {spawn,execFileSync}=require('node:child_process');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.dirname(__dirname), output=path.resolve(process.argv[2]||'studio-check');
const save=file=>path.join(output,file);
const file = key => path.join(root,key);
const midi=()=>{
  // Original 2-bar fixture. Short gap, chords, black keys, a sustained final chord.
  const track = [0,255,88,4,4,2,24,8,0,255,89,2,0,0,0,255,81,3,7,161,32];
  for(const [i,chord] of [[48,60,64,67],[69],[72],[70],[41,60,65,69],[62],[43,59,67],[48,60,64,72]].entries()){
    for(const m of chord)track.push(0,144,m,85);
    chord.forEach((m,j)=>track.push(j?0:96,128,m,0));
  }
  track.push(0,255,47,0);
  return Buffer.from([77,84,104,100,0,0,0,6,0,0,0,1,0,96,77,84,114,107,0,0,track.length>>8,track.length&255,...track]);
};
function checkMovie(file,height,fps){
  const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries',
    'stream=codec_type,codec_name,width,height,avg_frame_rate,duration,nb_frames,channels,sample_rate','-of','json',file]));
  const [v,a]=probe.streams;
  assert.equal(probe.streams.length,2);
  assert.deepEqual([a.channels,a.sample_rate],[2,"44100"]);
  assert.deepEqual([v.codec_name,v.height,v.width,v.avg_frame_rate,a.codec_name],['h264',height,height*16/9,fps+'/1','aac']);
  assert.equal(+v.nb_frames,Math.ceil((1.84+4+.68)*fps));
  assert(Math.abs(a.duration-v.duration)<.03);
  const raw=execFileSync('ffmpeg',['-v','error','-i',file,'-vn','-f','f32le','-ac','1','-ar','44100','pipe:1'],{maxBuffer:2*1024*1024});
  const samples=new Float32Array(raw.buffer,raw.byteOffset,raw.length/4);
  const energy=(start,end)=>Math.sqrt(samples.subarray(Math.round(start*44100),Math.round(end*44100))
    .reduce((ss,y)=>ss+y*y,0)/((end-start)*44100));
  const levels=[[0,1.75],[1.85,2.3],[5.84,6],[6.4,6.5]].map(p=>energy(...p));
  assert(levels[0]<1e-5 && levels[1]>.03 && levels[2]>.002 && levels[3]<1e-4,'missing lead, notes or release');
  console.log(JSON.stringify({file,bytes:fs.statSync(file).size,...probe,levels}));
}
async function run(){
  fs.mkdirSync(output,{recursive:true});
  execFileSync(process.execPath,[file('desktop/stage.cjs')]);
  const server=spawn(process.env.PYTHON||'python',[file('tools/studio.py'),'--port','0'],{stdio:['ignore','pipe','inherit']});
  let browser,page;
  try{
    const [text]=await once(server.stdout,'data');
    const url=text.toString().trim();
    assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/);
    browser=await chromium.launch({executablePath:process.env.CHROMIUM||undefined,args:['--disable-dev-shm-usage']});
    page=await browser.newPage({viewport:{width:1440,height:940},acceptDownloads:true,colorScheme:'light'});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{
      if (m.text().includes('回退主线程')) errors.push(m.text());
      if (m.type()==='error') console.error('browser:', m.text().slice(0,200));
    });
    page.setDefaultTimeout(10000);
    const el=id=>page.locator('#'+id);
    const shot=name=>page.screenshot({path:save(name+'.png')});
    const dl=async (id,name)=>{
      const request=page.waitForEvent('download',{timeout:60000});
      await el(id).click();const item=await request;await item.saveAs(save(name));
    };
    await page.goto(url);
    await page.waitForFunction(()=>window.__appReady);
    if(process.env.AXE_PATH){
      await page.addScriptTag({path:path.resolve(process.env.AXE_PATH)});
      for(const theme of ['light','dark']){
        for(const i of [0,1,2,3]){
          await el('work-tab-'+i).click();
          await page.waitForTimeout(300); // wait for the tab reveal animation
          const violations=await page.evaluate(async()=>{
            const run=await axe.run(document,{runOnly:{type:'tag',
              values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
            return run.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]);
          });
          console.log('axe',theme,i,violations);
          assert.deepEqual(violations,[]);
        }
        await el('themeToggle').click();
      }
    }
    await page.waitForFunction(()=>document.fonts.status==='loaded');
    await el('pickMidi').focus();
    assert(await el('pickMidi').evaluate(e=>e===document.activeElement));
    fs.writeFileSync(save('studio.mid'),midi());
    const chooser=page.waitForEvent('filechooser');
    await el('pickMidi').press('Enter');
    await (await chooser).setFiles({name:'studio.mid',mimeType:'audio/midi',buffer:midi()});
    await page.waitForFunction(()=>document.getElementById('status').textContent.includes('MIDI 已加载'));
    await page.getByRole('tab',{name:/琴谱/}).click();
    await el('pieceTitle').fill('小小练习曲 & A');
    await el('pieceComposer').fill('原创示例 <Demo>');
    await el('pieceComposer').press('Tab');
    assert(await el('btnExportScorePdf').isDisabled(),'stale score can still be exported');
    await el('btnScoreRender').click();
    await el('scoreContainer').locator('svg').first().waitFor();
    await page.waitForFunction(()=>document.querySelector("#scoreContainer").textContent.includes("原创示例") && !document.querySelector("#btnExportScorePdf").disabled);
    const svg=await el('scoreContainer').textContent();
    console.log('SVG:',svg.slice(0,180));
    assert(svg.includes('小小练习曲')&&svg.includes('原创示例'),'credits missing from score');
    await dl('btnExportScoreXml','studio.musicxml');
    const xml=fs.readFileSync(save('studio.musicxml'),'utf8');
    assert(xml.includes('<creator type="composer">原创示例 &lt;Demo&gt;</creator>'));
    assert(xml.includes('<work-title>小小练习曲 &amp; A</work-title>'));
    assert(xml.includes('<staves>2</staves>'));
    await dl('btnExportScorePdf','studio.pdf');await dl('btnExportScorePng','studio.png');
    await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}));
    await shot('light');await el('themeToggle').click();await shot('dark');
    await el('btnPlayNotes').click();
    await page.waitForFunction(()=>document.querySelector('.key-pressed-white,.key-pressed-black'));
    await el('pianoSection').screenshot({path:save('piano.png')});
    await el('btnStopPlayback').click();
    await el('btnRender').click();
    await page.waitForFunction(()=>document.querySelector('#downloadMp3').href.startsWith('blob:'));
    const encoders = await Promise.all(page.workers().map(w=>w.evaluate(()=>Boolean(self.lamejs))));
    assert(encoders.includes(true), 'local MP3 encoder was not loaded by a worker');
    await el('rollStyle').selectOption('banner');
    await el('rollTitle').fill('小小练习曲');
    await el('rollArtist').fill('原创示例');
    const started = page.waitForRequest(req=>req.url().endsWith('/api/movie'));
    await el('movieHeight').selectOption('1080');
    await el('movieFps').selectOption('60');
    await el('exportMovie').click();
    await started;
    await el('cancelMovie').click();
    await page.waitForFunction(()=>document.querySelector('#movieStatus').textContent.includes('已取消'));
    await el('cancelMovie').waitFor({state:'detached'});
    // Allow the loopback disconnect monitor to reap the encoder before retrying.
    await page.waitForTimeout(750);
    for(const [h,fps] of [[720,30],[540,24],[1080,60]]){
      const name='movie-'+h+'.mp4';
      await el('movieHeight').selectOption(String(h));await el('movieFps').selectOption(String(fps));
      await dl('exportMovie',name);
      checkMovie(save(name),h,fps);
    }
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.waitForFunction(()=>document.querySelector('#pianoEffects').disabled);
    assert(await el('motionHint').textContent());
    // Inspect the real export request without paying for two extra encodes.
    const settings=[];
    await page.route('**/api/movie',async route=>{
      const body=route.request().postDataBuffer();
      const header=JSON.parse(body.subarray(0,body.indexOf(10)).toString());
      assert.equal(header.instrument,'sample');
      assert.equal(header.card.title,'小小练习曲');
      assert.equal(header.card.style,'banner');
      settings.push(header);
      await route.fulfill({status:400,json:{error:'test intercept'}});
    });
    for (const reduce of [true,false]) {
      await page.emulateMedia({reducedMotion:reduce?'reduce':'no-preference'});
      await page.waitForFunction(v=>document.querySelector('#pianoEffects').disabled===v,reduce);
      await el('exportMovie').click();
      await page.waitForFunction(()=>!document.querySelector('#exportMovie').disabled);
      assert.equal(settings.at(-1).particles,!reduce);
      assert.equal(settings.at(-1).labels,await el('chkLabels').isChecked());
    }
    await page.unroute('**/api/movie');
    await page.emulateMedia({reducedMotion:'reduce'});
    const tab=page.getByRole('tab',{name:/琴谱/});await tab.focus();await page.keyboard.press('ArrowLeft');
    assert(await page.getByRole('tab',{name:/时间轴/}).evaluate(e=>e===document.activeElement && e.getAttribute('aria-selected')==='true'));
    assert(await tab.evaluate(e=>getComputedStyle(e).transitionDuration==='0s'));
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    for(const media of process.argv.slice(3)){
      await el('fileInput').setInputFiles(media);
      await page.waitForFunction(()=>document.getElementById('status').textContent.includes('解码完成'));
      await el('studioRoute').selectOption('instrument');
      await el('btnAnalyze').click();
      await page.waitForFunction(()=>document.getElementById('status').textContent.includes('分析完成：主旋律草稿'));
      const stats=JSON.parse(await el('stats').textContent());
      assert.equal(stats.method,'path');assert(stats.notes>0);
      console.log(path.extname(media),stats);
      await dl('downloadMidi','lead-'+path.extname(media).slice(1)+'.mid');
    }
    assert.deepEqual(errors,[]);
    console.log('PASS',browser.version());
  }catch(e){if(page){console.error(await page.locator('#status,#movieStatus').allTextContents());await page.screenshot({path:save('failed.png')});}throw e;}
  finally{if(browser)await browser.close();server.kill();}
}
run().catch(e=>{console.error(e);process.exitCode=1});
