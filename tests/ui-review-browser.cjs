const assets = new Set(require('../desktop/web-assets.cjs'));
// CHROMIUM=/path/to/chrome node tests/ui-review-browser.cjs
// No network. Inject probes only into the in-memory test page, never the shipped app.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '..');
const midi = Buffer.from('4d546864000000060000000100604d54726b0000001400903c6030803c00609040603080400000ff2f00','hex');

async function run() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: ['--no-sandbox','--autoplay-policy=no-user-gesture-required']
  });
  try {
    const page = await browser.newPage({viewport:{width:390,height:780},hasTouch:true,deviceScaleFactor:2});
    const errors = [];
    page.on('pageerror',e=>errors.push(e.message));
    const html = fs.readFileSync(process.env.QA_HTML || path.join(root,'index_optimized_v6.html'),'utf8')
      .replace(/<script [^>]*src="https:[^"]+"[^>]*><\/script>/g,'');
    await page.route('**/*',route=>{
      const u = new URL(route.request().url());
      if(u.host==='piano.invalid') {
        if(u.pathname==='/') return route.fulfill({body:html,contentType:'text/html'});
        if (assets.has(u.pathname.slice(1))) return route.fulfill({path:path.join(__dirname,'..',u.pathname)});
      }
      return route.abort();
    });
    await page.goto('https://piano.invalid/');
    await page.waitForFunction(()=>window.__appReady,null,{timeout:5000});
    await page.evaluate(async () => {
      const {session} = await import('./web/session.js');
      const {tl,redrawTimeline} = await import('./web/editor/timeline.js');
      const {quantizeSeq} = await import('./web/editor/timing.js');
      const {SamplePiano} = await import('./web/audio/sampler.js');
      window.qa = {
        tl, redrawTimeline, quantizeSeq, SamplePiano, get notes(){return session.noteSeq;},
        reset(notes){session.noteSeq=notes;tl.selectedIndex=tl.scrollX=0;tl.drag=null;redrawTimeline();},
        failScore(){session.osmd={clear(){},load:async()=>{throw Error('test renderer');}};}
      };
    });
    const report = {};
    for(const [name,pattern] of [['missing',/渲染库未加载/], ['failed',/渲染失败：test renderer/]]) {
      if(name==='failed') await page.evaluate(()=>qa.failScore());
      await page.locator('#midiInput').setInputFiles({name:name+'.mid',mimeType:'audio/midi',buffer:midi});
      await page.waitForFunction(()=>document.querySelector('#midiMeta').dataset.state==='loaded'
        && !document.querySelector('#btnLoadMidi').disabled,null,{timeout:5000});
      report[name] = pattern.test(await page.locator('#status').textContent())
        && (await page.evaluate(()=>qa.notes.length))===2;
    }

    // Advance a real SamplePiano.load() one sample, block the remaining workers, then retry.
    await page.evaluate(()=>{
      let calls=0;
      const slow = new Promise(resolve=>{qa.finish=()=>resolve({length:1});});
      qa.SamplePiano.prototype.fetchSample=async()=>++calls===1 ? {length:1} : slow;
      document.querySelector('#btnLoadSamples').click();
    });
    await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('%'),null,{timeout:5000});
    report.progress = await page.evaluate(async()=>{
      const progress=()=>[statusText(),document.querySelector('#progress').style.width].join(':');
      const statusText=()=>document.querySelector('#status').textContent;
      const before=progress();
      document.querySelector('#btnLoadSamples').click();
      await new Promise(requestAnimationFrame);
      const after=progress();
      qa.finish();
      return before===after;
    });
    await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('采样加载完成'),null,{timeout:5000});

    await page.getByRole('tab',{name:/时间轴/}).click();
    Object.assign(report,await page.evaluate(async()=>{
      const {tl,reset}=qa, c=tl.canvas;
      const wait=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const note=(start,midi)=>({start,midi,dur:.2,vel:.8});
      const high=note(0,72),low=note(.01,60);
      reset([high,low]);qa.quantizeSeq();
      const sorted=qa.notes[0]===low && qa.notes[1]===high && tl.selectedIndex===1
        && low.start===high.start && low.midi===60 && high.midi===72;
      c.style.width='340px';c.style.height='220px';await wait();
      const matchesDpr=()=>c.width===Math.round(c.clientWidth*devicePixelRatio)
        && c.height===Math.round(c.clientHeight*devicePixelRatio);
      // ResizeObserver schedules the canvas paint in the following frame;
      // wait for that paint as well when the resize began during an RAF.
      if(!matchesDpr())await wait();
      const first=matchesDpr();
      const field=document.querySelector('#noteMidi');
      field.focus();field.value='77';
      c.style.width='300px';await wait();
      if(!matchesDpr())await wait();
      const resolution=first && matchesDpr();
      const pendingEdit=field.value==='77';
      const pointer=(type,id,x,y)=>{
        const r=c.getBoundingClientRect();
        c.dispatchEvent(new PointerEvent('pointer'+type,{pointerType:'touch',pointerId:id,
          clientX:r.left+c.clientLeft+x,clientY:r.top+c.clientTop+y,bubbles:true}));
      };
      const init=()=>reset([note(0,84),note(20,48)]);
      init();
      pointer('down',1,180,100);pointer('move',1,120,100);pointer('up',1,120,100);await wait();
      const browse=tl.selectedIndex===0 && Math.abs(tl.scrollX-60)<.01;
      const oldX=tl.scrollX;
      c.dispatchEvent(new WheelEvent('wheel',{deltaX:40,cancelable:true}));await wait();
      const wheel=tl.scrollX>oldX;
      const mode=document.querySelector('#timelineMode');
      mode.value='edit';mode.dispatchEvent(new Event('change'));
      init();
      const row=c.clientHeight/43, y=row*3.5;
      pointer('down',2,39,y); // note ends at x=26 CSS pixels, finger misses by 13px
      const tolerance=tl.drag?.type==='move';pointer('cancel',2,39,y);
      init();
      pointer('down',3,10,y);pointer('down',4,100,100);
      pointer('move',4,30,90);pointer('up',4,30,90);
      const owner=tl.drag?.type==='move' && tl.selectedIndex===0 && tl.scrollX===0;
      pointer('cancel',3,10,y);
      init();
      pointer('down',5,10,y);pointer('move',5,10,y+row*10);await wait();
      pointer('move',5,10,y+row*10);await wait();
      const stable=qa.notes[0].midi===74;
      pointer('cancel',5,10,y);
      const cancelled=qa.notes[0].midi===84 && tl.drag===null;
      pointer('down',6,10,y);pointer('move',6,75,y+row*2);pointer('up',6,75,y+row*2);await wait();
      const committed=qa.notes[0].midi===82 && qa.notes[0].start===.5 && tl.selectedIndex===0;
      return {sorted,resolution,pendingEdit,browse,wheel,tolerance,owner,stable,cancelled,committed};
    }));
    Object.assign(report, await page.evaluate(()=>{
      const play=document.getElementById('btnPlayNotes');
      play.disabled=false;
      let starts=0;
      play.click=()=>{starts++;};
      const press=(target,opts={})=>target.dispatchEvent(new KeyboardEvent('keydown',
        {bubbles:true,cancelable:true,key:' ',...opts}));
      const gate=document.getElementById('gestureGate');
      gate.classList.add('show'); press(document.body);
      gate.classList.remove('show');
      press(document.body,{isComposing:true});
      const media=document.body.appendChild(document.createElement('audio'));
      press(media); media.remove();
      const guarded=starts===0;
      press(document.body);
      const alert=()=>Array.from(document.querySelectorAll('[role=alert]')).find(el=>el.textContent.includes('probe-'));
      const notify=message=>window.dispatchEvent(new ErrorEvent('error',{message}));
      notify('probe-one'); alert()?.click(); notify('probe-two');
      const second=alert()?.textContent.includes('probe-two'); alert()?.click();
      return {guarded,space:starts===1,second};
    }));
    console.log(browser.version(),report);
    assert.deepEqual(errors,[]);
    assert.deepEqual(Object.keys(report).filter(k=>!report[k]),[]);
  } finally {await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
