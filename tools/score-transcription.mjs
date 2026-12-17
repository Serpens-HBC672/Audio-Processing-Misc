#!/usr/bin/env node
// Compare a transcription JSON from tools/transcribe.mjs against aligned piano MIDI.
import fs from 'node:fs';
import vm from 'node:vm';
import {parseArgs} from 'node:util';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const ONSET_TOL = .05;
const OFFSET_RATIO = .20;
const meanMs = xs => xs.length
  ? Math.round(1e3 * xs.reduce((sum, x) => sum + x, 0) / xs.length * 10) / 10 : null;

// Maximum-cardinality one-to-one matches per pitch (each prediction used once).
// The onset match prefers close starts, but is not a minimum-error assignment.
export function matchNotes(reference, predicted, offset = false) {
  const pitches = new Map();
  for (let j = 0; j < predicted.length; j++) {
    if (!pitches.has(predicted[j].midi)) pitches.set(predicted[j].midi, []);
    pitches.get(predicted[j].midi).push(j);
  }
  const eligible = reference.map(r => (pitches.get(r.midi) ?? [])
    .filter(j => {
      const p = predicted[j];
      return Math.abs(r.start - p.start) <= ONSET_TOL + 1e-9 &&
        (!offset || Math.abs(r.start+r.dur-p.start-p.dur) <= Math.max(ONSET_TOL, r.dur*OFFSET_RATIO) + 1e-9);
    })
    .sort((a,b) => Math.abs(r.start-predicted[a].start) - Math.abs(r.start-predicted[b].start) || a-b));
  const assigned = new Map();
  function claim(i, visited) {
    for (const j of eligible[i]) {
      if (visited.has(j)) continue;
      visited.add(j);
      if (!assigned.has(j) || claim(assigned.get(j), visited)) {
        assigned.set(j, i);
        return true;
      }
    }
    return false;
  }
  for (let i = 0; i < reference.length; i++) claim(i, new Set());
  return [...assigned].map(([j, i]) => ({i, j}));
}

export function evaluateNotes(reference, predicted, span) {
  const onset = matchNotes(reference, predicted);
  const timed = matchNotes(reference, predicted, true);
  const total = reference.length + predicted.length;
  const f1 = hits => total ? 2 * hits / total : 0;
  const matchedRefs = new Set(onset.map(x=>x.i)), matchedPreds = new Set(onset.map(x=>x.j));
  const short = reference.map((n,i)=>({n,i})).filter(({n})=>n.dur<.128);
  const during = n => span && n.start >= span[0] && n.start < span[1];
  return {
    reference:reference.length, predicted:predicted.length, hits:onset.length,
    missed:reference.length-onset.length, spurious:predicted.length-onset.length,
    precision:predicted.length ? onset.length/predicted.length : 0,
    recall:reference.length ? onset.length/reference.length : 0,
    f1:f1(onset.length), onsetOffsetF1:f1(timed.length),
    matchedOnsetMAEms:meanMs(onset.map(({i,j})=>Math.abs(reference[i].start-predicted[j].start))),
    matchedDurationMAEms:meanMs(onset.map(({i,j})=>Math.abs(reference[i].dur-predicted[j].dur))),
    shortReference:short.length, shortHits:short.filter(({i})=>matchedRefs.has(i)).length,
    voiceWindow:span ? {
      start:span[0], end:span[1],
      reference:reference.filter(during).length,
      missed:reference.filter((n,i)=>during(n)&&!matchedRefs.has(i)).length,
      spurious:predicted.filter((n,j)=>during(n)&&!matchedPreds.has(j)).length
    } : null
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const {values, positionals} = parseArgs({allowPositionals:true,options:{
    'start':{type:'string',default:'0'}, 'end':{type:'string'},
    'voice-start':{type:'string'}, 'voice-end':{type:'string'}
  }});
  const [refFile, ...resultFiles] = positionals;
  if (!refFile || !resultFiles.length || values.end == null)
    throw Error('Usage: node tools/score-transcription.mjs reference.mid result.json […] --end SECONDS [--start SECONDS] [--voice-start SECONDS --voice-end SECONDS]');
  const start=Number(values.start), end=Number(values.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start<0 || end<=start) throw Error('Invalid scoring window');
  const vs=values['voice-start'], ve=values['voice-end'];
  const span=vs==null && ve==null ? null : [Number(vs),Number(ve)];
  if (span && (!span.every(Number.isFinite) || span[0]<start || span[1]>end || span[0]>=span[1])) throw Error('Invalid voice window');
  const html=fs.readFileSync(new URL('../index_optimized_v6.html',import.meta.url),'utf8').replace(/\r\n/g,'\n');
  const source=html.match(/(class MiniMidi \{[\s\S]*?)\n    const Midi = MiniMidi;/)?.[1];
  if (!source) throw Error('Bundled MIDI reader not found');
  const Midi=vm.runInNewContext(source+'\nMiniMidi',{TextDecoder,TextEncoder});
  const midi=new Midi(Uint8Array.from(fs.readFileSync(refFile)));
  const good=n=>Number.isInteger(n.midi)&&n.midi>=0&&n.midi<=127&&Number.isFinite(n.start)&&n.start>=0&&Number.isFinite(n.dur)&&n.dur>0;
  const inWindow=n=>n.start>=start&&n.start<end;
  const reference=midi.tracks.flatMap(t=>t.notes.map(n=>({midi:n.midi,start:n.time,dur:n.duration}))).filter(good).filter(inWindow);
  if (!reference.length) throw Error('Reference contains no notes in the scoring window');
  for (const f of resultFiles) {
    const {meta,notes}=JSON.parse(fs.readFileSync(f,'utf8'));
    if (!Array.isArray(notes)||!notes.every(good)) throw Error('Invalid transcription: '+f);
    if (!Number.isFinite(meta?.sourceAnalyzedSeconds)||end>meta.sourceAnalyzedSeconds+1e-6) throw Error('Output does not cover scoring window: '+f);
    console.log(JSON.stringify({file:path.basename(f),start,end,meta,...evaluateNotes(reference,notes.filter(inWindow),span)}));
  }
}
