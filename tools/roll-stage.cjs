// The Rust renderer needs one static backdrop and the shared keyboard geometry.
// Keep font shaping, key positions and hand / pitch palettes identical to Canvas.
const fs = require('node:fs');
const {createCanvas, GlobalFonts} = require('@napi-rs/canvas');
// Use the banner's primary family alias for an explicitly supplied local font.
if (process.env.PIANO_TITLE_FONT) {
  GlobalFonts.registerFromPath(process.env.PIANO_TITLE_FONT, 'Noto Serif CJK SC');
}
globalThis.PianoKeyLayout = require('../src/keyboard-layout.js');
globalThis.PianoImpact = require('../src/piano-impact.js');
require('../src/piano-roll.js');

const {height,card} = JSON.parse(fs.readFileSync(0,'utf8'));
const {H, W, keys, lead, rail, Scene} = PianoRoll;
const canvas = createCanvas(height*16/9,height);
new Scene(canvas,createCanvas).draw(0,{effects:false,card,progress:0});
const geometry = Array.from(keys, ([p,k]) => ({
  center:k.cx, width:k.w, dark:k.isBlack, height:k.h,
  colors:['','left','right','raw'].map(side =>
    parseInt(PianoImpact.color(p,side,side?'hands':'spectrum').slice(1),16))
}));
process.stdout.write(JSON.stringify({H,W,lead,rail,geometry})+'\n');
// Copy the native view so an async write cannot outlive the Skia surface.
process.stdout.write(Buffer.from(canvas.data()));
