/*
 * Trigger-on-onset, capped spark pool, velocity-scaled motion and bloom adapted
 * from Lumenote Renderer.onset/spawn/stepSparks (MIT, Copyright 2026 LumenoteApp).
 * https://github.com/LumenoteApp/lumenote/blob/e5d7449340d394a0ed4b484f0dea2696fb186957/src/render/Renderer.ts
 * See docs/licenses/Lumenote-MIT.txt. The existing Canvas/SVG stage stays in use.
 */
(function(root){
  'use strict';
  const pitch=['#ffb465','#ef8a4d','#fd657b','#ff849f','#ec78ce','#cb81fb',
    '#a097ff','#818eff','#629af2','#6cc5ff','#7ad7ee','#f2d06d'];
  const hand={left:'#ffbc6b',right:'#b498ff',raw:'#79b7ff'};
  function color(midi,side,mode='spectrum'){
    if(mode==='hands')return Object.prototype.hasOwnProperty.call(hand,side)?hand[side]:hand.raw;
    return pitch[((midi%12)+12)%12]||hand.raw;
  }
  class Impact {
    constructor({limit=144,random=Math.random,createCanvas=()=>{
      return root.document.createElement('canvas');
    }}={}){
      this.limit=limit; this.random=random;this.createCanvas=createCanvas;
      // Slot pool, no per-frame particle-array churn.
      this.slots=Array.from({length:limit},()=>({end:0}));
      this.sprites=new Map();this.enabled=true;
    }
    reset(){for(const s of this.slots)s.end=0;}
    count(now){let n=0;for(const s of this.slots)if(s.end>now)n++;return n;}
    sprite(tint){
      if(this.sprites.has(tint))return this.sprites.get(tint);
      const cv=this.createCanvas();cv.width=cv.height=48;
      const g=cv.getContext('2d'), fill=g.createRadialGradient(24,24,0,24,24,24);
      fill.addColorStop(0,'#fffefa');fill.addColorStop(.23,tint);
      fill.addColorStop(.53,tint+'60');fill.addColorStop(1,tint+'00');
      g.fillStyle=fill;g.fillRect(0,0,48,48);
      this.sprites.set(tint,cv);return cv;
    }
    hit(k, y, tint, velocity, now){
      if(!this.enabled||!k)return 0;
      const vel=Math.max(.08,Math.min(1,velocity??.7)),rng=this.random;
      // Lumenote couples initial spread, upward acceleration and color with the
      // key/attack. This 2D adaptation omits held-key trickling to bound work.
      const sparks=Math.round(4+8*vel);let count=0, slot=0;
      for(let i=0;i<sparks+2;i++){
        while(slot<this.limit&&this.slots[slot].end>now)slot++;
        if(slot===this.limit)break;
        const p=this.slots[slot++];
        const plume=i===1, ring=i===0, ttl=ring?.22:plume?.65:.31+rng()*.28;
        p.x=k.x+k.w*.5+(ring||plume?0:(rng()-.5)*k.w*.73);
        p.y=y-2;p.vx=ring?0:plume?(rng()-.5)*31:(rng()-.5)*194;
        p.vy=ring?0:plume?-62:-(74+rng()*180)*(.68+vel*.55);
        p.ttl=ttl;p.start=now;p.end=now+ttl;p.tint=tint;
        p.kind=ring?'ring':plume?'plume':'spark';p.radius=ring?k.w*.95:plume?k.w*.76:2.1+rng()*3.3;p.vel=vel;count++;
      }
      return count;
    }
    draw(g,now){
      if(!this.enabled)return false;
      let any=false;
      g.save();
      for(const p of this.slots){
        if(p.end<=now)continue;
        any=true;
        const age=Math.max(0,now-p.start), rem=1-age/p.ttl;
        const x=p.x+p.vx*age, y=p.y+p.vy*age+(p.kind==='spark'?135:0)*age*age;
        const r=p.radius*(p.kind==='plume'?1+3.1*age:p.kind==='ring'?1+3.4*age:1);
        g.globalCompositeOperation=p.kind==='plume'?'source-over':'lighter';
        g.globalAlpha=rem*rem*(p.kind==='plume'?.37:p.kind==='ring'?.66:.92)*(.64+.36*p.vel);
        if(p.kind==='spark'){
          g.fillStyle=p.tint; g.fillRect(x-r*.43,y-r*.43,Math.max(1,r),Math.max(1,r*1.55));
          g.globalAlpha*=.82; g.drawImage(this.sprite(p.tint),x-r*2,y-r*2,r*4,r*4);
        }else{
          const w=r*2.8,h=r*(p.kind==='ring'?.8:2.3);
          g.drawImage(this.sprite(p.tint),x-w*.5,y-h*.55,w,h);
        }
      }
      g.restore();
      return any;
    }
  }
  // Position-only cursor: one event per crossed onset, even for retriggers of same key.
  function advance(seq,index,t,emit,maxAge=.18){
    while(index<seq.length&&seq[index].start<=t){
      const note=seq[index++];
      if(t-note.start<=maxAge)emit(note);
    }
    return index;
  }
  const api={Impact,color,advance};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.PianoImpact=api;
})(globalThis);
