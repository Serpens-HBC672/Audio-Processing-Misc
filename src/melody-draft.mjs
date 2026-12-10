// Conservative, monophonic draft from the existing transcription candidate set.
// This is the strongest-active-voice baseline, NOT verified vocal separation.
// Start/end times are relative to the selected excerpt, not the original media.
export function draftMelody(notes,{bpm,beatsPerBar,bars,low=21,high=108}){
  if(!Number.isFinite(bpm)||bpm<45||bpm>160||![3,4].includes(beatsPerBar)||!Number.isInteger(bars)||bars<1||bars>256)
    throw Error('Invalid melody grid');
  if(!Number.isInteger(low)||!Number.isInteger(high)||low<21||high>108||low>high)throw Error('Expected melody bounds 21 <= low <= high <= 108');
  const beat=60/bpm,barSec=beat*beatsPerBar,end=bars*barSec,minSec=Math.min(.095,beat/5);
  if(end>600||!Array.isArray(notes)||notes.length>100000)throw Error('Unsupported melody draft size');
  const review=Array.from({length:bars},(_,i)=>({bar:i+1,start:i*barSec,end:(i+1)*barSec,
    competingSeconds:0,discardedShortSpans:0,clippedSourceNotes:0,excludedRangeNotes:0,excludedByUserRange:0,largeJumps:0,notesStarting:0,soundingSeconds:0,flags:[]}));
  const barOf=t=>Math.max(0,Math.min(bars-1,Math.floor(t/barSec)));
  const events=[];
  notes.forEach((n,id)=>{
    if(!n||!Number.isInteger(n.midi)||n.midi<0||n.midi>127||!Number.isFinite(n.start)||n.start<0
      ||!Number.isFinite(n.dur)||n.dur<=0||!Number.isFinite(n.start+n.dur)||!Number.isFinite(n.vel)||n.vel<0||n.vel>1)throw Error('Invalid candidate note');
    if(n.start>=end||n.vel<=0)return;
    if(n.midi<21||n.midi>108){review[barOf(n.start)].excludedRangeNotes++;return;}
    if(n.midi<low||n.midi>high){review[barOf(n.start)].excludedByUserRange++;return;}
    const stop=Math.min(end,n.start+n.dur);
    if(stop<n.start+n.dur-1e-7)review[barOf(stop)].clippedSourceNotes++;
    events.push({time:n.start,id,on:true},{time:stop,id,on:false});
  });
  events.sort((a,b)=>a.time-b.time);
  const active=new Set(),spans=[];
  function distribute(from,to,key){
    for(let i=barOf(from);i<bars&&review[i].start<to;i++){
      review[i][key]+=Math.max(0,Math.min(review[i].end,to)-Math.max(review[i].start,from));
    }
  }
  let ix=0;
  while(ix<events.length){
    const t=events[ix].time;
    while(ix<events.length&&events[ix].time===t){
      const {id,on}=events[ix++];if(on)active.add(id);else active.delete(id);
    }
    const next=events[ix]?.time;
    if(!active.size||next==null||next<=t)continue;
    let pick=-1;const pitches=new Set();
    for(const id of active){
      const n=notes[id],prev=notes[pick];pitches.add(n.midi);
      if(!prev||n.vel>prev.vel||(n.vel===prev.vel&&(n.start>prev.start||
          (n.start===prev.start&&(n.midi<prev.midi||(n.midi===prev.midi&&id<pick))))))pick=id;
    }
    if(pitches.size>1)distribute(t,next,'competingSeconds');
    const tail=spans.at(-1);
    if(tail?.id===pick&&tail.to===t)tail.to=next;
    else spans.push({id:pick,from:t,to:next});
  }
  const melody=[];
  for(const s of spans){
    const n=notes[s.id], dur=s.to-s.from,row=review[barOf(s.from)];
    if(dur+1e-9<minSec){row.discardedShortSpans++;continue;}
    const prev=melody.at(-1);
    if(prev&&Math.abs(n.midi-prev.midi)>12&&s.from-(prev.start+prev.dur)<beat)row.largeJumps++;
    melody.push({midi:n.midi,start:s.from,dur,vel:n.vel});
    row.notesStarting++;distribute(s.from,s.to,'soundingSeconds');
  }
  for(const row of review){
    if(row.competingSeconds>0)row.flags.push('competing-pitches');
    if(row.discardedShortSpans)row.flags.push('brief-fragments-omitted');
    if(row.largeJumps)row.flags.push('check-register-jumps');
    if(row.excludedRangeNotes)row.flags.push('outside-piano-range-omitted');
    if(row.excludedByUserRange)row.flags.push('outside-selected-range-omitted');
    if(row.clippedSourceNotes)row.flags.push('clipped-to-grid');
    if(!row.soundingSeconds)row.flags.push('no-melody-evidence');
    for(const key of ['competingSeconds','soundingSeconds'])row[key]=+row[key].toFixed(3);
  }
  // Preserve original double precision in note times: rounding both ends
  // independently can introduce overlaps in an otherwise valid exportable line.
  return {notes:melody,review};
}
