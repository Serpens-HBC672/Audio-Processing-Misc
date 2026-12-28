// Mutable document data and operation revisions shared by the editor, audio and score views.
const session = {
  osmd: null,
  lastScoreXmlText: null,
  lastMidiObj: null,
  activeScoreMeta: null,
  lastMidiFileSig: null,
  midiTempoBpm: 120,
  scoreTitle: 'Untitled',
  scoreComposer: '',
  scoreExportBusy: false,
  scoreRevision: 0,
  decodedBuffer: null,
  noteSeq: [],
  chordSeq: [],
  lastRenderedWavUrl: null,
  lastRenderedMp3Url: null,
  renderRevision: 0,
  renderBusy: false,
  originalObjectUrl: null,
  wavesurfer: null,
  audioLoadId: 0,
  analyzeSeq: 0,
  analyzeBusy: false,
};

export { session };
