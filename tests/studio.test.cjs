const {test}=require('node:test');
const assert=require('node:assert/strict');
const {makeScore,exportMusicXml}=require('../src/score-kernel.js');
const note=(midi,start,dur,vel=.65,hand)=>({midi,start,dur,vel,hand});

test('the foreground path is monophonic, in-range and never fills gaps',async()=>{
  const {leadPath}=await import('../src/lead-path.mjs');
  const input=[note(23,0,.4),note(20,0,3),note(56,.1,.2),note(72,1,.5),note(72,1.5,.5),note(109,2,.5)];
  const rows=leadPath(input);
  assert.deepEqual(rows,leadPath(input));
  assert.equal(rows.filter(n=>n.midi===72).length,2);
  for(const [i,n] of rows.entries()){
    assert(n.midi>=21&&n.midi<=108);
    if(i)assert(rows[i-1].start+rows[i-1].dur<=n.start+1e-10);
    assert(input.some(x=>n.midi===x.midi&&n.start>=x.start&&n.start+n.dur<=x.start+x.dur+1e-9));
  }
  assert.deepEqual(leadPath([]),[]);
  assert.throws(()=>leadPath([note(60,0,NaN)]));
});
test('credit strings escape markup; empty composer remains optional',()=>{
  const seq=[note(60,0,.5)];
  const xml=exportMusicXml(seq,{title:'演奏 & <A>',composer:'余\u0002作 <Lin>'});
  assert(xml.includes('<work-title>演奏 &amp; &lt;A&gt;</work-title>'));
  assert(xml.includes('<identification><creator type="composer">余作 &lt;Lin&gt;</creator></identification>'));
  assert(!exportMusicXml(seq,{}).includes('creator'));
});
test('same pitch can alternate hands without using the sustain tail as held time',()=>{
  const seq=[{...note(60,0,.4,.6,'left'),pedalEnd:2},note(60,.5,.25,.7,'right')];
  const {notes,divisions}=makeScore(seq,{grandStaff:true,tempo:120});
  assert.deepEqual(notes.map(n=>[n.midi,n.staff]),[[60,2],[60,1]]);
  assert(notes[0].end<=notes[1].start);
  assert.equal(notes[1].start,divisions);
});
