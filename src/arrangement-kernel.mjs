// An explicit-chord piano sketch, not a chord detector or audio transcriber.
const PCS = {C:0,D:2,E:4,F:5,G:7,A:9,B:11};
const SHAPES = {'':[0,4,7], m:[0,3,7], dim:[0,3,6], aug:[0,4,8],
  sus2:[0,2,7], sus4:[0,5,7], '7':[0,4,7,10], maj7:[0,4,7,11], m7:[0,3,7,10]};
const mod = n => ((n%12)+12)%12;
const pc = (name, sign) => mod(PCS[name]+(sign==='#'?1:sign==='b'?-1:0));
const EPS = 1e-7;

export function readChord(symbol) {
  if(symbol==='N.C.') return null;
  if(typeof symbol!=='string') throw Error('Each bar needs a chord symbol or N.C.');
  const m=/^([A-G])([#b]?)(maj7|m7|dim|aug|sus2|sus4|m|7)?(?:\/([A-G])([#b]?))?$/.exec(symbol);
  if(!m) throw Error('Unsupported chord: '+symbol);
  const root=pc(m[1],m[2]), tones=SHAPES[m[3]??''].map(n=>mod(root+n));
  const bass=m[4]?pc(m[4],m[5]):root;
  if(!tones.includes(bass)) throw Error('Slash bass must be a chord tone: '+symbol);
  // Prefer the chord-defining third/suspension and seventh, then the remaining tones.
  return {symbol,bass,priority:[tones[1],...(tones.length===4?[tones[3]]:[]),tones[2],tones[0]]};
}

function bassChoices(chord,cap) {
  const out=[];
  for(let n=33;n<=Math.min(53,cap);n++) if(mod(n)===chord.bass) out.push(n);
  return out;
}

function shell(chord,bass,cap) {
  const chosen=[];
  for(const p of chord.priority){
    if(p===mod(bass)) continue;
    const n=bass+mod(p-bass);
    if(n>bass&&n<=Math.min(bass+12,cap,59)&&!chosen.includes(n))chosen.push(n);
    if(chosen.length===2) break;
  }
  return chosen.sort((a,b)=>a-b);
}

export function arrangePiano(notes, chart) {
  if(!chart||typeof chart!=='object') throw Error('Missing chord chart');
  const {bpm,beatsPerBar,bars}=chart;
  if(!Number.isFinite(bpm)||bpm<45||bpm>160||![3,4].includes(beatsPerBar)
    || !Array.isArray(bars)||!bars.length||bars.length>256) {
    throw Error('Expected 45–160 BPM, 3/4 or 4/4 and 1–256 chord bars');
  }
  // Strings retain the original one-chord-per-bar contract. An explicit pair
  // in 4/4 starts on beats 1 and 3; never infer a split or divide a 3/4 bar.
  const barChords=Array.from(bars,bar=>{
    if(!Array.isArray(bar))return [readChord(bar)];
    if(beatsPerBar!==4||bar.length!==2)throw Error('A split bar needs exactly two chord symbols in 4/4');
    return [readChord(bar[0]),readChord(bar[1])];
  });
  const beat=60/bpm, span=beat*beatsPerBar*bars.length;
  if(!Array.isArray(notes)||!notes.length||notes.length>12000) throw Error('Expected a nonempty melody');
  const melody=notes.map((n,i)=>{
    if(!n||!Number.isInteger(n.midi)||n.midi<21||n.midi>108||!Number.isFinite(n.start)||n.start<0
      ||!Number.isFinite(n.dur)||n.dur<=0||n.start+n.dur>span+EPS
      ||(n.vel!=null&&(!Number.isFinite(n.vel)||n.vel<=0||n.vel>1))) throw Error('Invalid or out-of-chart melody note '+(i+1));
    return {midi:n.midi,start:n.start,dur:n.dur,vel:n.vel??.78,hand:'right'};
  }).sort((a,b)=>a.start-b.start);
  for(let i=1;i<melody.length;i++){
    if(melody[i].start<melody[i-1].start+melody[i-1].dur-EPS)
      throw Error('Melody must be monophonic: overlapping notes at index '+(i+1));
  }
  const left=[], skipped=[], bassByBar=[];
  let cursor=0,prevBass=43;
  for(let bar=0;bar<barChords.length;bar++){
    const events=barChords[bar], steps=beatsPerBar/events.length;
    let firstSoundingBass=null;
    for(let event=0;event<events.length;event++){
      const chord=events[event];
      if(!chord)continue;
      const from=event*steps;
      const windows=[];
      for(let step=from;step<from+steps;step++){
        const start=(bar*beatsPerBar+step)*beat;
        const dur=beat, end=start+dur;
        while(melody[cursor]?.start+melody[cursor]?.dur<=start+EPS)cursor++;
        let cap=59;
        for(let j=cursor;j<melody.length&&melody[j].start<end-EPS;j++){
          if(melody[j].start+melody[j].dur>start+EPS)cap=Math.min(cap,melody[j].midi-5);
        }
        windows.push({start,dur,cap,bass:step===0||(step===2&&beatsPerBar===4)});
      }
      const options=bassChoices(chord,53);
      // Rank every available octave by notes actually playable in the harmonic segment.
      // Then favour a modest move from the previous bass; never cross the melody.
      const score=bass=>{
        let bassSlots=0, shellNotes=0;
        for(const w of windows) if(w.bass) bassSlots+=bass<=w.cap?1:0;
        else shellNotes+=shell(chord,bass,w.cap).length;
        return bassSlots*18+shellNotes*3-Math.abs(bass-prevBass)*.36-Math.abs(bass-43)*.22;
      };
      options.sort((a,b)=>score(b)-score(a)||a-b);
      const bass=options[0];
      let used=false;
      for(let i=0;i<windows.length;i++){
        const w=windows[i];
        const pitches=w.bass?(bass<=w.cap?[bass]:[]):shell(chord,bass,w.cap);
        if(!pitches.length)skipped.push({bar:bar+1,beat:from+i+1,reason:'register'});
        for(const midi of pitches)left.push({midi,start:w.start,dur:w.dur,vel:w.bass?(from+i===0?.54:.44):.39,hand:'left'});
        if(pitches.length&&w.bass)used=true;
      }
      if(used){
        if(firstSoundingBass===null)firstSoundingBass=bass;
        prevBass=bass;
      }
    }
    bassByBar.push(firstSoundingBass);
  }
  const sequence=[...melody,...left].sort((a,b)=>a.start-b.start||a.midi-b.midi);
  return {melody,left,sequence,skipped,bassByBar,bpm,beatsPerBar};
}
