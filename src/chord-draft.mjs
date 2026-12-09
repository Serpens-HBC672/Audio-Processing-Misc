// Experimental fixed-grid harmony suggestions. Does not infer meter, tempo, or melody.
const SR=11025, N=8192, HOP=1024;
const ROOTS=['C','Db','D','Eb','E','F','F#','G','Ab','A','Bb','B'];
const SHAPES=[['',[0,4,7]],['m',[0,3,7]],['7',[0,4,7,10]],
  ['maj7',[0,4,7,11]],['m7',[0,3,7,10]],['dim',[0,3,6]],['aug',[0,4,8]]];
const TEMPLATES=ROOTS.flatMap((name,root)=>SHAPES.map(([suffix,shape])=>({
  chord:name+suffix,root,pcs:shape.map(n=>(n+root)%12)
})));
const windowHann=Float64Array.from({length:N},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/(N-1)));
const pitch=f=>69+12*Math.log2(f/440);
const norm=a=>{const total=a.reduce((x,y)=>x+y,0); if(total) for(let i=0;i<a.length;i++)a[i]/=total;};

function rank(chroma,bass){
  return TEMPLATES.map(({chord,root,pcs})=>{
    const inside=pcs.reduce((s,k)=>s+chroma[k],0);
    const missing=pcs.reduce((s,k)=>s+Math.max(0,.075-chroma[k]),0);
    // Major/minor third and seventh must both have independent spectral support.
    const score=inside-1.35*missing+.20*bass[root]+.07*chroma[root]-(pcs.length===4?.08:0);
    return {chord,score};
  }).sort((a,b)=>b.score-a.score);
}

export function draftChords(pcm,{bpm,beatsPerBar,bars},fft) {
  if(!Number.isFinite(bpm)||bpm<45||bpm>160||![3,4].includes(beatsPerBar)
    ||!Number.isInteger(bars)||bars<1||bars>256)throw Error('Expected 45–160 BPM, 3/4 or 4/4 and 1–256 bars');
  const barSec=60/bpm*beatsPerBar, seconds=pcm.length/SR;
  if(seconds<(bars-.25)*barSec)throw Error('Audio does not cover the supplied bar grid');
  const re=new Float64Array(N), im=new Float64Array(N), mag=new Float64Array(1600);
  const review=[];
  for(let bar=0;bar<bars;bar++){
    const chroma=new Float64Array(12),bass=new Float64Array(12),beatWinners=[];
    let supported=0;
    for(let beat=0;beat<beatsPerBar;beat++){
      const local=new Float64Array(12),low=new Float64Array(12);
      let accepted=0;
      const start=(bar+beat/beatsPerBar)*barSec,end=start+barSec/beatsPerBar;
      for(let t=start+.12;t<Math.min(end-.045,seconds);t+=HOP/SR){
        const center=Math.round(t*SR), from=center-N/2;
        // Avoid leaking notes from the preceding/next bar through the long FFT window.
        const a=Math.max(0,Math.ceil(bar*barSec*SR)-from), b=Math.min(N,Math.floor((bar+1)*barSec*SR)-from,pcm.length-from);
        let energy=0;re.fill(0);im.fill(0);
        for(let i=a;i<b;i++){ const val=pcm[from+i]*windowHann[i];re[i]=val;energy+=val*val; }
        if(energy/N<1e-8)continue;
        fft(re,im);
        let peak=0;
        for(let i=38;i<mag.length;i++){const m=mag[i]=Math.hypot(re[i],im[i]);peak=Math.max(m,peak);}
        const found=[];
        for(let i=40;i<mag.length-1;i++){
          const mid=mag[i];if(mid<peak*.055||mid<=mag[i-1]||mid<mag[i+1])continue;
          const offset=.5*(mag[i-1]-mag[i+1])/(mag[i-1]-2*mid+mag[i+1]);
          const f=(i+offset)*SR/N,p=pitch(f),n=Math.round(p);
          if(Math.abs(p-n)>.36)continue;
          const harmonic=found.some(q=>{const k=Math.round(f/q.f);return k>=2&&k<=8&&Math.abs(f-k*q.f)<Math.max(2.1,f*.009)&&q.mag>=mid*.6;});
          if(!harmonic)found.push({f,mag:mid,pc:n%12});
        }
        if(found.length<3)continue;
        const frame=new Float64Array(12), bottom=new Float64Array(12);
        for(const p of found){frame[p.pc]+=Math.sqrt(p.mag/peak)*(p.f<530?1:.52);
          if(p.f<300)bottom[p.pc]+=p.mag/peak*(90/p.f);}
        norm(frame);norm(bottom);
        for(let i=0;i<12;i++){local[i]+=frame[i];low[i]+=bottom[i];}
        accepted++;
      }
      if(!accepted)continue;
      supported++;
      norm(local);norm(low);
      for(let i=0;i<12;i++){chroma[i]+=local[i];bass[i]+=low[i];}
      beatWinners.push(rank(local,low)[0].chord);
    }
    norm(chroma);norm(bass);
    const ranked=rank(chroma,bass), best=ranked[0];
    const margin=best.score-ranked[1].score, agreement=beatWinners.filter(c=>c===best.chord).length;
    const weak=supported<Math.ceil(beatsPerBar/2)||best.score<.59;
    const flags=[];
    if(weak)flags.push('insufficient-evidence');
    if(margin<.06)flags.push('close-alternatives');
    if(supported&&agreement<Math.ceil(supported*.66))flags.push('possible-change-within-bar');
    review.push({bar:bar+1,start:+(bar*barSec).toFixed(3),end:+((bar+1)*barSec).toFixed(3),
      suggested:weak?null:best.chord,flags,alternatives:supported?ranked.slice(0,3).map(x=>x.chord):[]});
  }
  return review;
}
