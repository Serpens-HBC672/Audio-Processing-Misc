import { pushHistory } from './history.js';
import { redrawTimeline, tl } from './timeline.js';
import { session } from '../session.js';
import { clamp } from '../ui/common.js';
import { refreshResultPanels } from '../ui/results.js';

// ---------- Quantize/Humanize ----------
function quantizeSeq() {
  if (!session.noteSeq?.length) return;
  const selected = session.noteSeq[tl.selectedIndex];
  ScoreKernel.quantizeEighths(session.noteSeq, session.activeScoreMeta, session.midiTempoBpm);
  tl.selectedIndex = selected ? session.noteSeq.indexOf(selected) : -1;
  pushHistory('节奏量化');
  refreshResultPanels();
  redrawTimeline();
}

function humanizeSeq(amount=0.012) {
  if (!session.noteSeq?.length) return;
  for (const n of session.noteSeq) {
    n.start = Math.max(0, n.start + (Math.random()*2-1)*amount);
    n.vel = clamp((n.vel ?? 0.8) + (Math.random()*2-1)*0.05, 0.05, 1);
  }
  session.noteSeq.sort((a,b)=>a.start-b.start);
  pushHistory('人性化');
  refreshResultPanels();
  redrawTimeline();
}

export { humanizeSeq, quantizeSeq };
