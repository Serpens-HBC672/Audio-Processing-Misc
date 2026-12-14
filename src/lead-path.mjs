// Dominant instrumental line from Basic Pitch candidates. No reference labels,
// retraining, inserted pitches, beat grid, or interpolated/sustained notes.
export function leadPath(notes) {
  if(!Array.isArray(notes)||notes.length>100000) throw Error('Unsupported lead candidate set');
  const changes=[];
  for(const [id,n] of notes.entries()){
    if(!n||!Number.isFinite(n.start)||!Number.isFinite(n.dur)||n.start<0||n.dur<=0||
       !Number.isFinite(n.start+n.dur)||n.start+n.dur<=n.start||
       !Number.isInteger(n.midi)||n.midi<0||n.midi>127||
       !Number.isFinite(n.vel)||n.vel<0||n.vel>1) throw Error('Invalid note');
    if(n.midi<21||n.midi>108||!n.vel)continue;
    changes.push({time:n.start,id,on:true},{time:n.start+n.dur,id,on:false});
  }
  changes.sort((a,b)=>a.time-b.time);
  const active=new Set(), result=[];
  let prev=[];
  function flush(){
    if(!prev.length)return;
    let node=prev.reduce((a,b)=>a.score>=b.score?a:b);
    const run=[];
    while(node){
      const earlier=run.at(-1);
      if(earlier?.id===node.id) earlier.start=node.start;
      else run.push({id:node.id,start:node.start,end:node.end});
      node=node.link;
    }
    for(const {id,start,end} of run.reverse()){
      const {midi,vel}=notes[id];
      if(end-start>=.06) result.push({start,dur:end-start,midi,vel});
    }
    prev=[];
  }
  for(let i=0;i<changes.length;){
    const start=changes[i].time;
    while(changes[i]?.time===start){
      const {on,id}=changes[i++];
      if(on)active.add(id);else active.delete(id);
    }
    if(!active.size){flush();continue;}
    const end=changes[i].time;
    // Cap the transition matrix even for dense chords. Prefer a foreground
    // register, but retain a low solo when it is the only evidence.
    const candidates=Array.from(active,id=>{
      const {midi,vel}=notes[id];
      const weight=vel+.022*Math.max(-12,Math.min(18,midi-56));
      return {id,weight};
    }).sort((a,b)=>b.weight-a.weight).slice(0,12);
    prev=candidates.map(({id,weight})=>{
      let link=null,best=-Infinity;
      for(const p of prev){
        const distance=Math.abs(notes[id].midi-notes[p.id].midi);
        const transition=id===p.id?0:.008+.003*Math.min(24,distance);
        if(p.score-transition>best){best=p.score-transition;link=p;}
      }
      return {id,start,end,link,score:weight*(end-start)+(link?best:0)};
    });
  }
  flush();
  return result;
}
