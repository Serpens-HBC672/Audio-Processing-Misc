const test = require('node:test');
const assert = require('node:assert/strict');
const load = import('../tools/score-transcription.mjs');
const n = (midi,start,dur=.2) => ({midi,start,dur});

test('a close prediction can be reassigned to score two repeated notes one-to-one', async () => {
  const {evaluateNotes} = await load;
  const s = evaluateNotes([n(60,.1),n(60,.165)], [n(60,.125),n(60,.064),n(61,.165)]);
  assert.deepEqual([s.hits,s.missed,s.spurious,s.f1],[2,0,1,.8]);
});

test('duration accuracy is scored separately from note accuracy', async () => {
  const {evaluateNotes} = await load;
  const s = evaluateNotes([n(60,.3,.1),n(62,.5,.8)], [n(60,.3,.22),n(62,.53,.9),n(65,.62)], [.4,.7]);
  assert.deepEqual([s.f1,s.onsetOffsetF1,s.shortReference,s.shortHits,s.voiceWindow.spurious],[.8,.4,1,1,1]);
});

test('CLI scores a MIDI file containing a track name', t => {
  const fs = require('node:fs'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'score-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const midi = path.join(dir,'named.mid'), output = path.join(dir,'notes.json');
  // Format 0, 96 PPQ, track name "Keys", middle C for one quarter note.
  fs.writeFileSync(midi,Buffer.from('4d546864000000060000000100604d54726b0000001400ff03044b65797300903c6060803c0000ff2f00','hex'));
  fs.writeFileSync(output,JSON.stringify({meta:{sourceAnalyzedSeconds:1},notes:[n(60,0,.5)]}));
  const line = require('node:child_process').execFileSync(process.execPath,
    [path.resolve(__dirname,'../tools/score-transcription.mjs'),midi,output,'--end','1'],{encoding:'utf8'});
  assert.equal(JSON.parse(line).onsetOffsetF1,1);
});
