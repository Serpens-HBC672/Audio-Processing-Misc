// Test the actual browser importer and checked-in fixtures, without a synth or CDN.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const ScoreKernel = require('../src/score-kernel.js');
const html = fs.readFileSync(path.join(__dirname,'../index_optimized_v6.html'),'utf8').replace(/\r\n/g,'\n');
const mini = html.match(/(class MiniMidi \{[\s\S]*?)\n    const Midi = MiniMidi;/)[1];
const convert = html.match(/(function midiToNoteSeq\([\s\S]*?)\n    \/\/ ---------- Utilities/)[1];
const controls = {includeMidiDrums:{checked:false},selMidiHands:{value:'auto'}};
const {MiniMidi, midiToNoteSeq} = vm.runInNewContext(mini+'\n'+convert+'\n({MiniMidi,midiToNoteSeq})',{
  TextDecoder,TextEncoder, $:id=>controls[id], clamp:(v,a,b)=>Math.max(a,Math.min(b,v))
});
const read = file => fs.readFileSync(path.join(__dirname,'assets/MIDI',file));

test('five real MIDI imports keep all notes available, excluding only GM percussion by default',()=>{
  for(const [file,total,drums] of [
    ['Love Story - Taylor Swift.midi',7565,1701],
    ['Love Story - Taylor Swift - Solo Piano.mid',970,0],
    ['Crust King Khann - Christopher Larkin (Silksong).mid',6478,697],
    ['Hollow Knight_ Silksong OST - Widow.mid',4067,0],
    ['Strive - Christopher Larkin (Silksong).mid',3169,0]
  ]){
    const raw=read(file), midi=new MiniMidi(raw), seq=midiToNoteSeq(midi);
    const all=midiToNoteSeq(midi,[-1],{includeDrums:true});
    assert.equal(all.length,total,file);
    assert.equal(all.filter(n=>n.channel===9).length,drums,file);
    assert.equal(seq.length,total-drums,file);
    assert.ok(seq.every(n=>n.channel!==9 && Number.isFinite(n.start+n.dur)),file);
    const xml=ScoreKernel.exportMusicXml(seq,{meta:ScoreKernel.readMidiMeta(raw),grandStaff:true});
    assert.equal(xml.match(/<type>/g).length,xml.match(/<note>/g).length,file);
    if(file.startsWith('Crust')){
      const zeros=midi.tracks.flatMap(t=>t.notes).filter(n=>n.duration===0);
      assert.equal(zeros.length,7);
      assert.ok(zeros.every(n=>seq.some(z=>z.start===n.time&&z.midi===n.midi&&z.dur===.03)));
      assert.equal(Math.max(...seq.map(n=>n.dur)),2);
    }
  }
});

test('anonymous two-track piano supports automatic, manual and disabled hand mappings',()=>{
  const midi=new MiniMidi(read('Love Story - Taylor Swift - Solo Piano.mid'));
  const seq=midiToNoteSeq(midi);
  assert.equal(seq.filter(n=>n.hand==='right').length,519);
  assert.equal(seq.filter(n=>n.hand==='left').length,451);
  assert.equal(midiToNoteSeq(midi,[-1],{hands:'left'}).filter(n=>n.hand==='left').length,519);
  assert.ok(midiToNoteSeq(midi,[-1],{hands:'none'}).every(n=>!n.hand));
  assert.ok(midiToNoteSeq(midi,[1]).every(n=>!n.hand));
});

test('mixed-channel tracks round-trip with channel numbers; a valid held note is not capped',()=>{
  const midi=new MiniMidi(), t=midi.addTrack();
  t.addNote({channel:3,midi:64,time:0,duration:12});
  t.addNote({channel:9,midi:36,time:0,duration:.25});
  const parsed=new MiniMidi(midi.toArray());
  assert.equal(parsed.tracks[0].channel,null);
  const seq=midiToNoteSeq(parsed);
  assert.equal(seq.length,1);
  assert.equal(seq[0].channel,3);
  assert.equal(seq[0].dur,12);
  assert.equal(midiToNoteSeq(parsed,[-1],{includeDrums:true})[0].channel,9);
});

test('partial files fail cleanly; zero tempo cannot produce infinite BPM',()=>{
  const data=new MiniMidi();
  data.addTrack().addNote({midi:60,time:0,duration:.5});
  const raw=data.toArray();
  for(const end of [0,7,13,raw.length-1]) assert.throws(()=>new MiniMidi(raw.slice(0,end)),/MIDI/);
  const at=raw.indexOf(0x51);
  assert.ok(at>0);
  raw.fill(0,at+2,at+5);
  assert.equal(new MiniMidi(raw).header.tempos[0].bpm,120);
});
