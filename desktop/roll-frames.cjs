// Stream one bounded RGBA frame at a time. Never queue a whole movie in RAM.
const fs = require('node:fs');
const {createCanvas} = require('@napi-rs/canvas');
globalThis.PianoKeyLayout = require('../src/keyboard-layout.js');
globalThis.PianoImpact = require('../src/piano-impact.js');
require('../src/piano-roll.js');

async function run() {
  const {events,frames,fps,height,effects,labels,card}=JSON.parse(fs.readFileSync(0,'utf8'));
  const canvas=createCanvas(height*16/9,height);
  const scene=new PianoRoll.Scene(canvas,createCanvas);
  for (const event of events) {
    const [,,pitch,,side]=event;
    event[4]=PianoImpact.color(pitch,side,side?'hands':'spectrum');
  }
  scene.setEvents(events);
  for (let i=0;i<frames;i++) {
    scene.draw(i/fps,{effects,labels,card,progress:i/Math.max(1,frames-1)});
    await new Promise((resolve,reject)=>{
      process.stdout.write(canvas.data(),err=>err?reject(err):resolve());
    });
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
