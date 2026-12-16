// Proportional key columns adapted from Lumenote Renderer.keyX.
// Copyright (c) 2026 LumenoteApp. MIT, see docs/licenses/Lumenote-MIT.txt.
// Source: https://github.com/LumenoteApp/lumenote/blob/e5d7449340d394a0ed4b484f0dea2696fb186957/src/render/Renderer.ts
(function(root){
  const black=new Set([1,3,6,8,10]);
  const offset={1:-0.1,3:0.1,6:-0.12,8:0,10:0.12};
  function columns(lo,hi,width){
    if(!Number.isInteger(lo)||!Number.isInteger(hi)||lo<0||hi>127||lo>hi||
       !Number.isFinite(width)||width<=0)throw RangeError('Invalid keyboard bounds or width');
    let whites=0;
    for(let p=lo;p<=hi;p++)if(!black.has(p%12))whites++;
    if(!whites)throw RangeError('Keyboard needs at least one white key');
    const whiteW=width/whites, blackW=whiteW*.6, result=new Map();
    let idx=0;
    for(let p=lo;p<=hi;p++){
      const pc=p%12, dark=black.has(pc);
      result.set(p,{cx:(idx+(dark?offset[pc]:.5))*whiteW,width:dark?blackW:whiteW,dark});
      if(!dark)idx++;
    }
    return {whiteW,blackW,keys:result};
  }
  if(typeof module==='object'&&module.exports)module.exports={columns};
  else root.PianoKeyLayout={columns};
})(globalThis);
