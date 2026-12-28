import { Midi } from '../io/midi.js';
import { session } from '../session.js';
import { $, clamp } from '../ui/common.js';

// ---------- MIDI + MusicXML export ----------
function exportMidi(seq, tempoBpm=120) {
  const midi = new Midi();
  midi.header.setTempo(tempoBpm);
  if (session.activeScoreMeta) midi.scoreMeta = session.activeScoreMeta;
  const tracks=new Map();
  for (const n of seq) {
    const hand=n.hand==='left'?'左手':n.hand==='right'?'右手':'钢琴';
    if(!tracks.has(hand)){const track=midi.addTrack();track.name=hand;tracks.set(hand,track);}
    tracks.get(hand).addNote({channel:n.channel,midi:n.midi,time:n.start,duration:Math.max(.03,n.dur),
      velocity:clamp(n.vel??.8,.05,1)});
  }
  const bytes = midi.toArray();
  return new Blob([new Uint8Array(bytes)], { type: 'audio/midi' });
}

function exportMusicXML(seq, tempoBpm=120) {
  const pickup=$('scorePickup'),from=$('scoreRepeatFrom'),to=$('scoreRepeatTo');
  if([pickup,from,to].some(e=>!e.validity.valid))throw new Error('请检查弱起、反复小节的数值。');
  if(!!from.value!==!!to.value)throw new Error('反复需同时填写起止小节。');
  const xml = ScoreKernel.exportMusicXml(seq, {meta:session.activeScoreMeta,
    tempo:session.activeScoreMeta ? tempoBpm : 120, title:session.scoreTitle, composer:session.scoreComposer, grandStaff:true,
    pickupTicks:pickup.value ? Math.round(pickup.valueAsNumber*(session.activeScoreMeta?.ppq||480)) : null,
    repeats:from.value?[{startMeasure:from.valueAsNumber,endMeasure:to.valueAsNumber}]:[]});
  return new Blob([xml], {type:'application/vnd.recordare.musicxml+xml'});
}

export { exportMidi, exportMusicXML };
