// Run: CHROMIUM=/path/to/chrome node tests/piano-ux-editor.cjs
// Optional: QA_VENDOR_MAP=/path/to/map.json (vendored CDN resources), QA_SHOTS=/output/directory.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {chromium, devices} = require('playwright');
const root = path.resolve(__dirname, '..');
const html = process.env.QA_HTML || path.join(root, 'index_optimized_v6.html');
const baseline = process.env.QA_OLD_EDITOR === '1';
// Two notes (C4 and E4), distinct starts, default tempo, 96 ticks/quarter. No external recordings.
const fixture = Buffer.from('4d546864000000060000000100604d54726b0000001400903c6030803c00609040603080400000ff2f00','hex');

async function main() {
  const vendor = process.env.QA_VENDOR_MAP ? JSON.parse(await fs.readFile(process.env.QA_VENDOR_MAP)) : {};
  const serve = http.createServer(async(req,res)=>{
    const files = {'/app':html};
    for(const name of ['score-kernel.js','keyboard-layout.js','piano-impact.js','piano-roll.js','studio.js','studio.css']) files['/src/'+name]=path.join(root,'src',name);
    const file=files[req.url];
    if(!file){res.writeHead(404).end();return;}
    try {res.setHeader('Content-Type',req.url==='/app'?'text/html; charset=utf-8':req.url.endsWith('.css')?'text/css':'application/javascript');res.end(await fs.readFile(file));}
    catch {res.writeHead(500).end();}
  });
  await new Promise(r=>serve.listen(0,'127.0.0.1',r));
  let browser;
  try {
    browser = await chromium.launch({executablePath:process.env.CHROMIUM || undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
    for(const [label,settings] of [['desktop',{viewport:{width:1440,height:900}}],['touch',devices['iPhone 13']]]) {
      const ctx=await browser.newContext({...settings,acceptDownloads:true,reducedMotion:'reduce',ignoreHTTPSErrors:true});
      try {
        const page=await ctx.newPage();
        const errors=[];page.on('pageerror',e=>errors.push(e.message));
        await page.route('https://cdn.jsdelivr.net/**',r=>vendor[r.request().url()] ? r.fulfill({path:vendor[r.request().url()],contentType:'application/javascript',headers:{'access-control-allow-origin':'*'}}) : r.continue());
        await page.goto('http://127.0.0.1:'+serve.address().port+'/app',{waitUntil:'domcontentloaded'});
        await page.waitForFunction(()=>window.__appReady===true,null,{timeout:10000}).catch(e=>{throw Error(e.message+' app errors: '+errors.join(', '));});
        const id=name=>page.locator('#'+name);
        const activate=async name=>{const el=id(name);if(label==='touch') await el.tap();else{await el.focus();await el.press('Enter');}};
        const tab=async name=>{const el=page.getByRole('tab',{name});if(label==='touch') await el.tap();else{await el.focus();await el.press('Enter');}};
        const count=async()=>{
          const stats=await id('stats').textContent(), n=stats==='—'?0:JSON.parse(stats).notes;
          if(!baseline) {
            assert.equal(await id('currentNoteCount').innerText(), '当前 '+n+' 音');
            assert(await id('currentNoteCount').isVisible(), 'live counter is hidden');
          }
          return n;
        };
        const change=async(name,value)=>{await id(name).fill(value);await id(name).press('Tab');};
        const load=async(name,bytes)=>{await id('midiInput').setInputFiles({name,mimeType:'audio/midi',buffer:bytes});
          await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('MIDI 已加载'));};
        if(!baseline) {
          assert.match(await id('dropzone').innerText(), /暂不支持整首歌自动改编/);
          await tab(/时间轴/);assert(await id('noteRemove').isDisabled());
          await activate('noteAdd');assert.equal(await count(),1);assert.equal(await id('noteMidi').inputValue(),'60');
          assert(!(await id('btnUndo').isDisabled()),'first manual note must be undoable');
          await activate('noteRemove');assert.equal(await count(),0);assert(await id('noteRemove').isDisabled());
          assert(await id('noteAdd').evaluate(el=>document.activeElement===el),'last deletion lost focus');
          await activate('btnUndo');assert.equal(await count(),1);assert(!(await id('btnScoreRender').isDisabled()));
          await activate('btnRedo');assert.equal(await count(),0);assert(await id('btnScoreRender').isDisabled());
        }
        await load('two.mid',fixture);
        await tab(/时间轴/);await activate('noteNext');assert.equal(await count(),2);
        if(baseline) {
          assert.equal(await id('noteAdd').count(),0);assert.equal(await id('noteRemove').count(),0);
          await tab(/琴谱/);await page.keyboard.press('Delete');assert.equal(await count(),1);
          console.log(JSON.stringify({label,before:2,afterDeleteOnScoreTab:1,nativeAddRemove:false}));continue;
        }
        assert.match(await id('status').innerText(), /导入 2 音/);
        const canvas=id('timelineCanvas');
        if (label==='touch') {
          await canvas.scrollIntoViewIfNeeded();const rect=await canvas.boundingBox(),x=rect.x+rect.width*.7,y=rect.y+rect.height*.7;
          await page.touchscreen.tap(x,y);await page.touchscreen.tap(x,y);
          // Safari can deliver an untyped MouseEvent after the preceding real touch pointerdowns.
          await canvas.evaluate(el=>el.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2})));
          assert.equal(await count(),2,'browse-mode double tap inserted a note');
        } else {
          await canvas.dblclick({position:{x:200,y:100}});assert.equal(await count(),3,'mouse double-click should still insert');
          await activate('btnUndo');assert.equal(await count(),2);
        }
        await activate('noteBack');await activate('noteBack'); // select original C4
        const sourceStart=Number(await id('noteStart').inputValue()), sourceDur=Number(await id('noteDur').inputValue());
        await activate('noteAdd');assert.equal(await count(),3);
        assert.equal(Number(await id('noteStart').inputValue()),sourceStart+sourceDur);
        assert.equal(Number(await id('noteMidi').inputValue()),60);
        await change('noteMidi','77');assert.match(await id('noteSelection').textContent(),/F5/);
        const pending=page.waitForEvent('download');await id('downloadMidi').evaluate(el=>el.click());
        const dl=await pending, stream=await dl.createReadStream(), chunks=[];for await(const chunk of stream)chunks.push(chunk);
        const edited=Buffer.concat(chunks);assert.equal(edited.toString('ascii',0,4),'MThd');
        await tab(/琴谱/);await page.keyboard.press('Delete');await page.keyboard.press('Backspace');assert.equal(await count(),3);
        const xmlEvent=page.waitForEvent('download');await activate('btnExportScoreXml');
        const xmlFile=await xmlEvent;assert.equal(xmlFile.suggestedFilename(),'piano.musicxml');
        const xmlStream=await xmlFile.createReadStream(), xmlChunks=[];
        for await(const chunk of xmlStream)xmlChunks.push(chunk);
        assert.match(Buffer.concat(xmlChunks).toString(), /<score-partwise/);
        assert.match(Buffer.concat(xmlChunks).toString(), /<step>F<\/step><octave>5<\/octave>/);
        await tab(/时间轴/);await id('noteMidi').focus();await page.keyboard.press('Delete');assert.equal(await count(),3);
        // Restore the field text if the browser edited its value; do not commit a change.
        await id('noteMidi').fill('77');await id('noteMidi').press('Tab');
        const targets=await id('noteRemove').evaluate(el=>[el.getBoundingClientRect().width,el.getBoundingClientRect().height]);
        if(label==='touch')assert(targets.every(x=>x>=44),'touch target: '+targets);
        assert.equal(await page.evaluate(()=>innerWidth===document.documentElement.scrollWidth),true,'page overflow');
        if(process.env.QA_SHOTS){await fs.mkdir(process.env.QA_SHOTS,{recursive:true});await id('noteRemove').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(process.env.QA_SHOTS,'editor-'+label+'.png')});}
        if(label==='touch')await activate('noteRemove');else{await id('timelineCanvas').focus();await page.keyboard.press('Delete');}
        assert.equal(await count(),2);
        await activate('btnUndo');assert.equal(await count(),3);assert.match(await id('noteList').textContent(),/M\s*77/);
        await activate('btnRedo');assert.equal(await count(),2);assert.doesNotMatch(await id('noteList').textContent(),/M\s*77/);
        await load('edited.mid',edited);
        assert.equal(await count(),3);assert.match(await id('noteList').textContent(),/M\s*77/);
        assert.deepEqual(errors,[]);
        console.log(JSON.stringify({label,chromium:browser.version(),viewport:settings.viewport,button:targets,
          imported:2,added:3,scoreTabDelete:3,removed:2,undo:3,redo:2,roundTripMidi:{notes:3,editedPitch:77},errors}));
      }finally{await ctx.close();}
    }
  }finally{if(browser) await browser.close();await new Promise(r=>serve.close(r));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
