// One 16:9 scene for browser Canvas and the offline Skia frame writer.
// Coordinates, time (seconds) and velocity are independent of DPI and frame rate.
(function (root) {
  'use strict';
  const W = 1280, H = 720, rail = 587, lead = 1.6, intro = .24;
  const layout = root.PianoKeyLayout.columns(21, 108, W);
  const keys = new Map();
  for (const [midi, {cx, width, dark}] of layout.keys) {
    keys.set(midi, {midi, x:cx-width/2, cx, w:width, y:rail, h:dark?81:131, isBlack:dark});
  }
  const canvas = (w,h) => Object.assign(document.createElement('canvas'), {width:w, height:h});
  function fade(g, x,y,u,v, stops) {
    const grad = g.createLinearGradient(x,y,u,v);
    for (const [t,c] of stops) grad.addColorStop(t,c);
    return grad;
  }
  function box(g,x,y,w,h,r,paint) {
    g.fillStyle = paint;
    g.beginPath();
    g.roundRect(x,y,w,h,Math.min(r,h/2,w/2));
    g.fill();
  }
  function key(g,k,tint,labels) {
    const {x,cx,w,isBlack:dark}=k, y=rail+2, h=k.h-2;
    if (dark) {
      box(g,x-2,y,w+4,h+3,3,'#06132365');
      box(g,x,y,w,h,2.5,'#040611');
      box(g,x+1,y,w-2,h-2,2,fade(g,x,y,x+w,y,[
        [0,'#737e93'],[.15,'#374257'],[.35,'#111625'],[.91,'#0a0d16'],[1,'#57617a']]));
      box(g,x+2,y,w-4,h-8,1.6,fade(g,x,y,x,y+h,[
        [0,'#090a14'],[.55,'#191c30'],[.87,'#3e4359'],[.92,'#68748a'],[1,'#141628']]));
    } else {
      box(g,x+.45,y,w-.9,h,2.4,'#79899f');
      box(g,x+.6,y,w-1.2,h-4,2.4,fade(g,x,y,x,y+h,[
        [0,'#6e7d96'],[.08,'#b5bfd1'],[.5,'#e2e6ed'],[.93,'#fafbff'],[1,'#ced4df']]));
      box(g,x+1.2,y+11,1,h-18,.5,'#ffffff77');
      box(g,x+2,y+h-6,w-4,1,.5,'#ffffff');
    }
    if (tint) {
      box(g,x+.6,y,w-1.2,h-2,2,fade(g,x,y,x,y+h,[
        [0,'#ffffff'],[.05,tint],[.5,tint+'dc'],[1,tint+'80']]));
      box(g,x+2,y+h-6,w-4,2,1,tint);
    }
    if (labels) {
      g.font=dark?'8px sans-serif':'10px sans-serif';
      g.textAlign='center';
      g.fillStyle=dark?'#eef3ff':'#43516b';
      const name=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'][k.midi%12];
      g.fillText(name+(Math.floor(k.midi/12)-1),cx,y+h-12,w-1);
    }
  }
  function stage(g,labels) {
    g.fillStyle=fade(g,0,0,0,rail,[[0,'#040713'],[.55,'#0a1024'],[.91,'#172541'],[1,'#303960']]);
    g.fillRect(0,0,W,H);
    const halo=g.createRadialGradient(W*.5,rail,0,W*.5,rail,720);
    halo.addColorStop(0,'#3c486943'); halo.addColorStop(1,'#04031570');
    g.fillStyle=halo; g.fillRect(0,0,W,rail);
    for (const k of keys.values()) {
      if (k.isBlack) continue;
      g.fillStyle=k.midi===60?'#8fa3df46':k.midi%12===0?'#91acde28':'#afcaff08';
      g.fillRect(Math.floor(k.x),0,1,rail);
      if (k.midi%12===0) {
        g.fillStyle='#9fb5ef69'; g.fillRect(Math.floor(k.x),rail-10,1,10);
      }
    }
    g.fillStyle=fade(g,0,rail-34,0,rail,[[0,'#889aff00'],[1,'#97baff44']]);
    g.fillRect(0,rail-34,W,34);
    g.fillStyle='#0d0c19'; g.fillRect(0,rail,W,H-rail);
    g.fillStyle='#bbdff3'; g.fillRect(0,rail-2,W,2);
    for (const dark of [false,true]) for (const k of keys.values()) {
      if (dark===k.isBlack) key(g,k,null,labels);
    }
  }
  // Seed each attack separately so drops, seeks and different frame rates do
  // not change a note's trajectory. The pool is shared with live piano input.
  function randomFor(index) {
    let s=Math.imul(index+1,0x9e3779b1);
    return () => {
      s ^= s<<13; s ^= s>>>17; s ^= s<<5;
      return (s>>>0)/4294967296;
    };
  }
  function eventsFor(notes,palette) {
    const events=notes.filter(n=>keys.has(n.midi)).map(n=>[
      n.start,n.start+n.dur,n.midi,n.vel??.8,root.PianoImpact.color(n.midi,n.hand,palette)
    ]).sort((a,b)=>a[0]-b[0] || a[1]-b[1] || a[2]-b[2] || a[3]-b[3] || a[4].localeCompare(b[4]));
    const shift=intro+lead-(events[0]?.[0]||0);
    for (const e of events) { e[0]+=shift; e[1]+=shift; }
    return events;
  }
  // Work in the same 1280 × 720 design coordinates for Canvas and Skia.
  function drawCredits(g, card, progress) {
    if (!card || !['corner','banner'].includes(card.style)) return;
    const banner=card.style==='banner';
    const serif='"Noto Serif CJK SC", "Songti SC", "SimSun", "Source Han Serif SC", "Times New Roman", serif';
    const font=(weight,size)=>{g.font=weight+' '+size+'px '+serif;};
    function fit(text, width) {
      if (g.measureText(text).width<=width) return text;
      const chars=Array.from(text);
      while (chars.length && g.measureText(chars.join('')+'…').width>width) chars.pop();
      return chars.join('')+'…';
    }
    g.save();
    g.textAlign='left';
    g.textBaseline='middle';
    font(700,banner?28:32);
    const title=fit(card.title||'',banner?(card.artist?820:1180):660);
    const tw=g.measureText(title).width;
    font(400,16);
    const artistX=title?Math.ceil(48+tw+26):48;
    const artist=fit(card.artist||'',banner?W-artistX-30:660);
    if (banner) {
      g.fillStyle='#070b15'; g.fillRect(0,0,W,76);
      g.fillStyle='#ffc879'; g.fillRect(30,21,3,35);
      g.fillStyle='#253243'; g.fillRect(0,74,W,2);
      g.fillStyle='#70d8cd'; g.fillRect(0,74,W*Math.max(0,Math.min(1,progress)),2);
    } else {
      const width=Math.ceil(Math.max(tw,g.measureText(artist).width))+84;
      const h=title&&artist?144:112;
      // Feather both edges so passing notes remain visible outside the text.
      const shadow=fade(g,0,h-44,0,h,[[0,'#060910eb'],[1,'#06091000']]);
      g.fillStyle=shadow; g.fillRect(0,0,width-40,h);
      for(let i=0;i<40;i++) {
        g.globalAlpha=1-i/40;
        g.fillRect(width-40+i,0,1,h);
      }
      g.globalAlpha=1;
      g.fillStyle='#f7bc64'; g.fillRect(36,h-38,35,2);
    }
    g.fillStyle='#aeb9cb';
    if (artist) g.fillText(artist,banner?artistX:36,banner?38:title?84:44);
    font(700,banner?28:32);
    g.fillStyle='#faf6ed';
    if (title) g.fillText(title,banner?48:35,banner?35:42);
    g.restore();
  }
  class Scene {
    constructor(target,create=canvas) {
      this.target=target;
      this.g=target.getContext('2d');
      this.create=create;
      this.paints=new Map();
      this.impact=new root.PianoImpact.Impact({limit:240,createCanvas:()=>create(48,48)});
      this.setEvents([]);
    }
    setEvents(events) {
      this.events=events;
      this.duration=events.reduce((end,e)=>Math.max(end,e[1]),0)+.68;
      this.reset();
    }
    reset() {
      this.visible=[];
      this.next=0;
      this.attack=0;
      this.impact.reset();
      this.last=-Infinity;
    }
    // Glass body, narrow specular reflection, luminous foot and soft halo.
    ribbon(k,top,bottom,tint,vel) {
      const g=this.g, w=k.w*.89, x=k.cx-w/2, h=bottom-top;
      if (h<=0) return;
      const id=tint+k.midi;
      if (!this.paints.has(id)) {
        this.paints.set(id,fade(g,x,0,x+w,0,[
          [0,tint+'ab'],[.08,tint],[.15,'#ffffff'],[.21,tint],[.59,tint+'ec'],
          [.84,tint+'b0'],[.97,tint],[1,'#ffffff']]));
      }
      const r=Math.min(4.5,h*.5);
      g.globalAlpha=.8+.2*vel;
      box(g,x-4,top-4,w+8,h+8,r+4,tint+'0d');
      box(g,x-2,top-2,w+4,h+4,r+2,tint+'24');
      box(g,x,top,w,h,r,this.paints.get(id));
      g.strokeStyle='#ffffffac'; g.lineWidth=.9; g.stroke();
      if (h>6) {
        box(g,x+1.6,top+1.2,w-3.2,h*.32,r*.6,'#ffffff2e');
        box(g,x+2,bottom-3,w-4,1.7,.8,'#ffffffd8');
      }
      g.globalAlpha=1;
    }
    draw(time,{effects=true,labels=false,live=null,card=null,progress=null}={}) {
      const {target,g,events,impact}=this, scale=target.width/W;
      if (time<this.last || effects!==this.effects) this.reset();
      this.effects=effects;
      this.last=time;
      if (!this.base || this.labels!==labels || this.base.width!==target.width) {
        this.labels=labels;
        this.base=this.create(target.width,target.height);
        const bg=this.base.getContext('2d');
        bg.scale(scale,scale);
        stage(bg,labels);
        this.paints.clear();
      }
      g.setTransform(1,0,0,1,0,0);
      // Skia exposes raw RGBA; a straight copy avoids resampling the opaque stage.
      if (typeof target.data==='function') this.base.data().copy(target.data());
      else g.drawImage(this.base,0,0);
      g.setTransform(scale,0,0,scale,0,0);
      while (this.next<events.length && events[this.next][0]<=time+lead)
        this.visible.push(events[this.next++]);
      const held=new Map();
      g.save();
      g.beginPath(); g.rect(0,0,W,rail); g.clip();
      let keep=0;
      for (const e of this.visible) {
        if (e[1]>time) this.visible[keep++]=e;
      }
      this.visible.length=keep;
      const previous=new Map();
      // Paint ivory first. Glass is translucent, so restore just the obscured
      // strip behind overlapping ebony notes before painting their highlights.
      const restore=(k,y,h)=>{
        const x=Math.round(k.x*scale), w=Math.round((k.x+k.w)*scale)-x;
        g.save();
        g.setTransform(1,0,0,1,0,0);
        g.drawImage(this.base,x,y,w,h,x,y,w,h);
        g.restore();
      };
      for (const black of [false,true]) for (const [start,end,p,v,c] of this.visible) {
        const k=keys.get(p);
        if (k.isBlack!==black) continue;
        if (start<=time) held.set(p,c);
        const top=Math.max(-8,rail*(1-(end-time)/lead));
        const bottom=Math.min(rail,rail*(1-(start-time)/lead));
        if (black && (previous.has(p-1) || previous.has(p+1))) {
          const y=Math.max(0,Math.floor(top*scale)), h=Math.ceil(bottom*scale)-y;
          if (h>0) restore(k,y,h);
        }
        this.ribbon(k,top,bottom,c,v);
        // Separate touching retriggers in device pixels without shortening
        // either audible note or changing key-on / key-off timing.
        const boundary=previous.get(p);
        if (start>time && boundary!==undefined && Math.abs(boundary-bottom)<1e-6 &&
            (bottom-top)*scale>=4 && bottom*scale>=3) {
          restore(k,Math.round(bottom*scale)-2,2);
        }
        previous.set(p,top);
      }
      g.restore();
      if (live) for (const [p,c] of live) held.set(p,c);
      const blacks=new Set();
      for (const [p,c] of held) {
        const k=keys.get(p);
        if (k.isBlack) blacks.add(p);
        else {
          key(g,k,c,labels);
          for (const n of [p-1,p+1]) if (keys.get(n)?.isBlack) blacks.add(n);
        }
      }
      for (const p of blacks) key(g,keys.get(p),held.get(p),labels);
      if (effects) {
        while (this.attack<events.length && events[this.attack][0]<=time) {
          const i=this.attack++, [start,,p,v,c]=events[i];
          if (time-start>.65) continue;
          impact.random=randomFor(i);
          impact.hit(keys.get(p),rail,c,v,start);
        }
        g.save();
        g.globalCompositeOperation='lighter';
        for (const [p,c] of held) {
          const {cx}=keys.get(p), light=impact.sprite(c);
          g.globalAlpha=.48;
          g.drawImage(light,cx-33,rail-148,66,211);
          g.globalAlpha=.84;
          g.drawImage(light,cx-61,rail-9,122,18);
          g.fillStyle='#fffaff';
          g.fillRect(cx-12,rail-1.4,24,1.6);
        }
        g.restore();
        impact.draw(g,time);
      }
      drawCredits(g,card,progress??time/this.duration);
      return held;
    }
  }
  root.PianoRoll={Scene,keys,W,H,rail,lead,intro,eventsFor};
})(globalThis);
