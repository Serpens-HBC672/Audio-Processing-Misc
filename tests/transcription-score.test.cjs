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
