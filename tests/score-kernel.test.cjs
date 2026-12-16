const test = require('node:test');
const assert = require('node:assert/strict');
const {readMidiMeta,normalizeMeta,quantizeEighths,makeScore,exportMusicXml} = require('../src/score-kernel.js');

const vlq = n => {
  const bytes = [n & 127];
  while ((n >>= 7) > 0) bytes.unshift((n&127)|128);
  return bytes;
};
function smf(events, ppq=480){
  const trk = events.flatMap(([delta, ...body]) => [...vlq(delta), ...body]);
  const u32 = n => [(n>>>24)&255,(n>>>16)&255,(n>>>8)&255,n&255];
  return Uint8Array.from([77,84,104,100,0,0,0,6,0,0,0,1,(ppq>>>8)&255,ppq&255,
    77,84,114,107,...u32(trk.length),...trk]);
}
const fixture = smf([
  [0,0xff,0x58,4,6,3,24,8], [0,0xff,0x59,2,254,1],
  [0,0xff,0x51,3,7,161,32], // 120 quarter BPM
  [0,0x90,60,90],[120,60,0],
  [360,0xff,0x51,3,15,66,64], // 60 quarter BPM at tick 480
  [960,0xff,0x58,4,3,2,24,8],[0,0xff,0x59,2,2,0],[0,0xff,0x2f,0],
]);
const note = (midi,start,dur,extra={})=>({midi,start,dur,...extra});
test('parses actual signed SMF key, compound meter, tempo changes and running status',()=>{
  const m = readMidiMeta(fixture);
  assert.deepEqual(m.meters,[{tick:0,beats:6,unit:8,explicit:true},{tick:1440,beats:3,unit:4,explicit:true}]);
  assert.deepEqual(m.keys,[{tick:0,fifths:-2,mode:'minor'},{tick:1440,fifths:2,mode:'major'}]);
  assert.deepEqual(m.tempos,[{tick:0,bpm:120},{tick:480,bpm:60}]);
});
test('metadata extraction rejects truncated files and cannot misinterpret SMPTE as PPQ',()=>{
  assert.throws(()=>readMidiMeta(fixture.subarray(0,fixture.length-1)),/Truncated/);
  assert.throws(()=>readMidiMeta(smf([[0,0xff,0x2f,0]],0xe728)),/PPQ/);
});
test('Tone.js header shape supported; absent key is not claimed to be C major',()=>{
  assert.deepEqual(normalizeMeta({ppq:960,keySignatures:[{ticks:0,key:'Bb',scale:'major'}]}).keys,
    [{tick:0,mode:'major',fifths:-2}]);
  const xml=exportMusicXml([note(60,0,.5)]);
  assert.doesNotMatch(xml,/<key>|<repeat /);
  assert.match(xml,/<beats>4<\/beats><beat-type>4/);
});
test('tempo changes map seconds to ticks, and meter and key change at a true bar',()=>{
  const m = readMidiMeta(fixture);
  const s = makeScore([note(70,2.5,1),note(60,0,.75)],{meta:m});
  assert.deepEqual(s.notes.map(n=>[n.start,n.end]),[[0,600],[1440,1920]]);
  assert.deepEqual(s.measures.map(b=>[b.start,b.end,b.meter.beats,b.meter.unit]),[[0,1440,6,8],[1440,2880,3,4]]);
  const xml=exportMusicXml([note(70,2.5,1),note(70,0,.75)],{meta:m});
  assert.match(xml,/<fifths>-2<\/fifths><mode>minor/);
  assert.match(xml,/<step>B<\/step><alter>-1<\/alter>/);
  assert.match(xml,/<offset sound="yes">480<\/offset><sound tempo="60"/);
  assert.match(xml,/<fifths>2<\/fifths><mode>major/);
});
test('separates simultaneous different durations and staggered overlap without altering onset',()=>{
  const seq=[note(48,0,1),note(60,0,.5),note(64,.25,.25),note(67,1,.25)];
  const s = makeScore(seq,{grandStaff:true});
  assert.deepEqual(s.measures[0].groups.map(l=>[l.staff,l.portions.map(n=>[n.start,n.end])]),
    [[1,[[0,480],[960,1200]]],[1,[[240,480]]],[2,[[0,960]]]]);
  const xml=exportMusicXml(seq,{grandStaff:true});
  assert.equal((xml.match(/<backup>/g)||[]).length,2);
  assert.match(xml,/<clef number="2"><sign>F<\/sign>/);
});
test('genuinely simultaneous equal durations share a chord; cross-bar notes are tied',()=>{
  const seq=[note(60,1.75,.75),note(64,1.75,.75)];
  const s=makeScore(seq);
  assert.deepEqual(s.measures.map(b=>b.groups[0].portions.map(g=>[g.start,g.end,g.incoming,g.outgoing,g.pitches])),
    [[[1680,1920,false,true,[60,64]]],[[0,480,true,false,[60,64]]]]);
  const xml=exportMusicXml(seq);
  assert.equal((xml.match(/<chord\/>/g)||[]).length,2);
  assert.equal((xml.match(/<tie type="start"\/>/g)||[]).length,2);
  assert.equal((xml.match(/<tie type="stop"\/>/g)||[]).length,2);
});
test('pickup and repeat require explicit options rather than leading silence or repeated audio',()=>{
  const seq=[note(60,.25,.125),note(60,.75,.125),note(60,2.25,.125)];
  const s=makeScore(seq);
  assert.equal(s.measures[0].number,1);
  assert.equal(s.measures[0].implicit,false);
  const short=makeScore(seq,{pickupTicks:240});
  assert.equal(short.measures[0].number,0);
  assert.equal(short.measures[0].end,240);
  assert.equal(short.measures[0].implicit,true);
  assert.throws(()=>makeScore(seq,{pickupTicks:1920}),/Pickup/);
  const xml=exportMusicXml(seq,{pickupTicks:240,repeats:[{startMeasure:1,endMeasure:2}]});
  assert.match(xml,/number="0" implicit="yes"/);
  assert.match(xml,/<repeat direction="forward"/);
  assert.match(xml,/<repeat direction="backward"/);
});
test('each voice fills the written boundary; XML chord followers consume zero time',()=>{
  const xml=exportMusicXml([note(40,0,3.5),note(62,.25,.25),note(67,.25,.25),note(67,.375,1.75)],{grandStaff:true});
  for (const match of xml.matchAll(/<measure[^>]*>(.*?)<\/measure>/gs)) {
    let cursor=0;
    for (const block of match[1].matchAll(/<(note|backup)>(.*?)<\/\1>/gs)) {
      const n=Number(block[2].match(/<duration>(\d+)<\/duration>/)[1]);
      assert.ok(n>0);
      if (block[1]==='backup') { assert.equal(cursor,1920); cursor-=n; }
      else if (!block[2].startsWith('<chord/>')) cursor+=n;
    }
    assert.equal(cursor,1920);
  }
});

test('written enharmonics honor explicit extreme signatures even across octave boundaries',()=>{
  const gb = exportMusicXml([note(59,0,.5)],{meta:{keys:[{tick:0,fifths:-7,mode:'major'}]}});
  const cs = exportMusicXml([note(60,0,.5)],{meta:{keys:[{tick:0,fifths:7,mode:'major'}]}});
  assert.match(gb,/<step>C<\/step><alter>-1<\/alter><octave>4/);
  assert.match(cs,/<step>B<\/step><alter>1<\/alter><octave>3/);
});

function xmlTimeline(xml){
  return [...xml.matchAll(/<measure\b([^>]*)>([\s\S]*?)<\/measure>/g)].map(m=>{
    let cursor=0,lastOnset=0;
    const keys=[],notes=[],backupAt=[];
    for(const [,tag,inside] of m[2].matchAll(/<(attributes|note|backup)>([\s\S]*?)<\/\1>/g)){
      if(tag==='attributes'){
        const fifths=inside.match(/<fifths>(-?\d+)<\/fifths>/);
        if(fifths) keys.push([cursor,Number(fifths[1])]);
        continue;
      }
      const len=Number(inside.match(/<duration>(\d+)<\/duration>/)[1]);
      if(tag==='backup'){backupAt.push(cursor); cursor-=len;continue;}
      const chord=inside.includes('<chord/>');
      if(!chord)lastOnset=cursor;
      notes.push({at:lastOnset,len,chord,xml:inside,staff:Number(inside.match(/<staff>(\d+)<\/staff>/)[1]),
        pitch:inside.match(/<pitch>(.*?)<\/pitch>/)?.[1],beam:inside.match(/<beam number="1">(\w+)<\/beam>/)?.[1]});
      if(!chord)cursor+=len;
    }
    return {number:Number(m[1].match(/number="(\d+)"/)[1]),cursor,keys,notes,backupAt,body:m[2]};
  });
}
test('mid-bar SMF key changes do not invent bars; attributes use a single timed cursor and tied spellings survive changes',()=>{
  const data=smf([[0,0xff,0x59,2,1,0],[960,0xff,0x59,2,252,0],[0,0xff,0x2f,0]]);
  const seq=[note(61,0,2.5),note(49,0,2.5),note(61,2.5,.5),note(49,2.5,.5)];
  const xml=exportMusicXml(seq,{meta:readMidiMeta(data),grandStaff:true,repeats:[{startMeasure:1,endMeasure:2}]});
  const bars=xmlTimeline(xml);
  assert.deepEqual(bars.map(b=>[b.number,b.cursor,b.backupAt]),[[1,1920,[1920]],[2,1920,[1920]]]);
  assert.deepEqual(bars.map(b=>b.keys),[[[0,1],[960,-4]],[]]);
  assert.match(bars[1].body,/repeat direction="backward"/);
  const first=bars[0].notes.filter(n=>n.staff===1);
  assert.deepEqual(first.map(n=>[n.at,n.len]),[[0,960],[960,960]]);
  assert.match(first[0].xml,/<tie type="start"\/>/);
  assert.match(first[1].xml,/<tie type="stop"\/>/);
  for(const staff of [1,2]){
    const sounding=bars[1].notes.filter(n=>n.staff===staff&&n.pitch);
    assert.match(sounding[0].pitch,/<step>C<\/step><alter>1<\/alter>/);
    assert.match(sounding[0].xml,/<tie type="stop"\/>/);
    assert.match(sounding[1].pitch,/<step>D<\/step><alter>-1<\/alter>/);
  }
});
test('two mid-bar key changes while upper staff rests do not corrupt lower-staff note times',()=>{
  const meta={keys:[{tick:600,fifths:1,mode:'major'},{tick:1320,fifths:-2,mode:'minor'}]};
  const [bar]=xmlTimeline(exportMusicXml([note(53,.625,.375,{hand:'left'}),note(54,1.375,.25,{hand:'left'})],{meta,grandStaff:true}));
  assert.deepEqual(bar.keys,[[600,1],[1320,-2]]);
  assert.deepEqual(bar.notes.filter(n=>n.pitch).map(n=>[n.at,n.len,n.staff]),[[600,360,2],[1320,240,2]]);
  assert.equal(bar.cursor,1920);
});
test('6/8, 9/8 and 12/8 eighth notes beam in threes; chords receive one stem beam',()=>{
  for(const beats of [6,9,12]){
    const meta={meters:[{tick:0,beats,unit:8}]};
    const seq=Array.from({length:beats},(_,i)=>note(60+i,i*.25,.25));
    seq.push(note(76,0,.25));
    const [bar]=xmlTimeline(exportMusicXml(seq,{meta}));
    assert.deepEqual(bar.notes.filter(n=>!n.chord).map(n=>n.beam),Array.from({length:beats/3},()=>['begin','continue','end']).flat());
    assert.equal(bar.notes.find(n=>n.chord)?.beam,undefined);
    assert.equal(bar.cursor,beats*240);
  }
});
test('beam runs stop at rests, key changes and compound beat boundaries in a pickup',()=>{
  const m={meters:[{tick:0,beats:6,unit:8}]};
  const seq=[0,1,2,3].map(i=>note(60+i,i*.25,.25));
  const [pickup]=xmlTimeline(exportMusicXml(seq,{meta:m,pickupTicks:960}));
  assert.deepEqual(pickup.notes.map(n=>n.beam),[undefined,'begin','continue','end']);
  const [bar]=xmlTimeline(exportMusicXml([0,2,3,4,5].map(i=>note(60+i,i*.25,.25)),
    {meta:{...m,keys:[{tick:960,fifths:1,mode:'minor'}]}}));
  assert.deepEqual(bar.notes.filter(n=>n.pitch).map(n=>n.beam),[undefined,undefined,undefined,'begin','end']);
  const [simple]=xmlTimeline(exportMusicXml(seq));
  assert.equal(simple.notes.some(n=>n.beam),false);
});

test('eighth quantization follows tempo segments, current BPM, and pitch order at shared starts',()=>{
  const meta={ppq:960, tempos:[{tick:0,bpm:120},{tick:960,bpm:60}]};
  const selected=note(74,.23,.76);
  const seq=[selected,note(50,.26,.23),note(64,1.12,.34)];
  assert.equal(quantizeEighths(seq,meta),seq);
  assert.equal(seq[1],selected);
  assert.deepEqual(seq.map(n=>[n.start,n.dur,n.midi]),[[.25,.25,50],[.25,.75,74],[1,.5,64]]);
  const at75=quantizeEighths([note(60,.49,.44)],null,75);
  assert.ok(Math.abs(at75[0].start-.4)<1e-9&&Math.abs(at75[0].dur-.4)<1e-9);
});

test('odd PPQ pickups, mid-bar keys and meter changes leave only typed notes and rests',()=>{
  const meta={ppq:97,meters:[{tick:217,beats:3,unit:4}],
    keys:[{tick:54,fifths:1,mode:'major'},{tick:55,fifths:-1,mode:'major'}],
    tempos:[{tick:121,bpm:95.5}]};
  const seq=[note(61,0,3.2),note(45,.2,1)];
  const opts={meta,pickupTicks:19,grandStaff:true};
  const score=makeScore(seq,opts), xml=exportMusicXml(seq,opts);
  const bars=xmlTimeline(xml);
  assert.equal(bars[0].cursor,90);
  assert.deepEqual(bars[1].keys,[[180,-1]]);
  for(const [i,bar] of bars.entries()){
    const cap=score.measures[i].end-score.measures[i].start;
    assert.equal(bar.cursor,cap);
    assert.ok(bar.backupAt.every(t=>t===cap));
    for(const n of bar.notes){assert.equal(n.len%15,0);assert.match(n.xml,/<type>[^<]+<\/type>/);}
  }
  // Directions still preserve exact scaled timing; unlike notes they need no split.
  assert.match(xml,/<offset sound="yes">509<\/offset><sound tempo="95\.5"/);
});
test('cross-staff voice ids are unique beyond 100, decimal tempos never use exponent notation',()=>{
  const notes=Array.from({length:101},()=>note(61,0,.25));
  notes.push(note(48,0,.25));
  const score=makeScore(notes,{grandStaff:true});
  const voices=score.measures[0].groups.map(g=>g.voice);
  assert.equal(new Set(voices).size,102);
  const xml=exportMusicXml([],{tempo:1e-7});
  assert.match(xml,/<sound tempo="0\.0000001"/);
});

test('single-staff polyphony preserves independent releases and bar cursors',()=>{
  // C lasts into the next bar; E and G start with it but release together;
  // a third voice enters at beat two and ends with the bar.
  const xml=exportMusicXml([note(60,0,2.5),note(64,0,1),note(67,0,1),note(71,.5,1.5)]);
  const [first,second]=xmlTimeline(xml);
  assert.match(xml,/<staves>1<\/staves>/);
  assert.deepEqual(first.backupAt,[1920,1920]);
  assert.deepEqual([first.cursor,second.cursor],[1920,1920]);
  const sounding=first.notes.filter(n=>n.pitch);
  assert.deepEqual(sounding.map(n=>[n.at,n.len,n.chord]),[
    [0,960,false],[0,960,true],[0,1920,false],[480,1440,false]
  ]);
  assert.equal(new Set(sounding.map(n=>n.xml.match(/<voice>(\d+)<\/voice>/)[1])).size,3);
  assert.match(sounding[2].xml,/<tie type="start"/);
  const tail=second.notes.filter(n=>n.pitch);
  assert.equal(tail.length,1);
  assert.equal(tail[0].len,480);
  assert.match(tail[0].xml,/<tie type="stop"/);
});
