/* Pure MIDI metadata and duration-safe MusicXML, usable in browsers and tests. */
(function (root, build) {
  const api = build();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ScoreKernel = api;
})(globalThis, function () {
  'use strict';

  const MAJOR = ['Cb','Gb','Db','Ab','Eb','Bb','F','C','G','D','A','E','B','F#','C#'];
  const MINOR = ['Ab','Eb','Bb','F','C','G','D','A','E','B','F#','C#','G#','D#','A#'];
  const isTick = v => Number.isSafeInteger(v) && v >= 0;
  const isMeter = (n,d) => Number.isInteger(n) && n > 0 && n <= 64 && [1,2,4,8,16,32,64].includes(d);
  const makeDefault = (bpm = 120) => ({
    ppq: 480, tempos: [{tick:0, bpm:Number.isFinite(bpm) && bpm > 0 ? bpm : 120}],
    meters: [{tick:0, beats:4, unit:4, explicit:false}], keys: [], warnings:[]
  });

  function uniqueSorted(events) {
    return [...new Map(events.map(e => [e.tick,e])).values()].sort((a,b) => a.tick - b.tick);
  }
  function normalizeMeta(header, fallbackBpm = 120) {
    const out = makeDefault(fallbackBpm);
    if (!header) return out;
    out.ppq = Number.isSafeInteger(header.ppq) && header.ppq > 0 ? header.ppq : 480;
    const tempos = (header.tempos || []).map(e => ({tick:e.tick ?? e.ticks,bpm:e.bpm}))
      .filter(e => isTick(e.tick) && Number.isFinite(e.bpm) && e.bpm > 0);
    const meters = (header.meters || header.timeSignatures || []).map(e => ({
      tick:e.tick ?? e.ticks, beats:e.beats ?? e.timeSignature?.[0], unit:e.unit ?? e.timeSignature?.[1],
      explicit:e.explicit !== false
    })).filter(e => isTick(e.tick) && isMeter(e.beats,e.unit));
    const keys = (header.keys || header.keySignatures || []).map(e => {
      const mode = e.mode ?? e.scale;
      const names = mode === 'minor' ? MINOR : MAJOR;
      const idx = names.indexOf(e.key);
      return { tick:e.tick ?? e.ticks, mode, fifths:e.fifths ?? (idx < 0 ? null : idx - 7) };
    }).filter(e => isTick(e.tick) && ['major','minor'].includes(e.mode) &&
      Number.isInteger(e.fifths) && Math.abs(e.fifths) <= 7);
    out.tempos = uniqueSorted([...out.tempos,...tempos]);
    out.meters = uniqueSorted([...out.meters,...meters]);
    out.keys = uniqueSorted(keys);
    out.warnings = [...(header.warnings || [])];
    return out;
  }

  // Read Standard MIDI File global metadata directly, independently of the note player.
  // Type 2 tracks have unrelated timelines; SMPTE time is not a PPQ timeline.
  function readMidiMeta(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    let p = 0;
    const take = end => { if (p >= end) throw new RangeError('Truncated MIDI metadata'); return bytes[p++]; };
    const u16 = end => take(end) * 256 + take(end);
    const u32 = end => u16(end) * 65536 + u16(end);
    const vlq = end => {
      let value = 0;
      for (let i=0;i<4;i++) {
        const b = take(end);
        value = value * 128 + (b & 127);
        if (!(b & 128)) return value;
      }
      throw new RangeError('Invalid MIDI variable-length quantity');
    };
    const size = bytes.length;
    if (u32(size) !== 0x4d546864) throw new TypeError('Not a Standard MIDI File');
    const headerEnd = u32(size) + 8;
    const format = u16(size), trackCount = u16(size), division = u16(size);
    if (headerEnd < 14 || headerEnd > size) throw new RangeError('Invalid MIDI header length');
    if (format > 1 || !division || division & 0x8000) throw new RangeError('Score metadata requires PPQ MIDI type 0 or 1');
    p = headerEnd;
    const meta = { ppq:division, tempos:[], meters:[], keys:[] };
    let count = 0;
    while (count < trackCount && p < size) {
      const id = u32(size), len = u32(size), end = p + len;
      if (end > size) throw new RangeError('Truncated MIDI track');
      if (id !== 0x4d54726b) { p = end; continue; }
      count++;
      let tick = 0, running = 0;
      while (p < end) {
        tick += vlq(end);
        if (!isTick(tick)) throw new RangeError('MIDI tick exceeds safe precision');
        let status = bytes[p];
        if (status < 0x80) {
          if (!running) throw new RangeError('Missing MIDI running status');
          status = running;
        } else take(end);
        if (status === 0xff) {
          running = 0;
          const type = take(end), n = vlq(end);
          const next = p + n;
          if (next > end) throw new RangeError('Truncated MIDI meta event');
          if (type === 0x51 && n === 3) {
            const mpq = bytes[p] * 65536 + bytes[p+1] * 256 + bytes[p+2];
            if (mpq) meta.tempos.push({tick,bpm:60000000/mpq});
          } else if (type === 0x58 && n >= 2 && bytes[p+1] <= 6) {
            meta.meters.push({tick,beats:bytes[p],unit:2**bytes[p+1]});
          } else if (type === 0x59 && n === 2 && bytes[p+1] <= 1) {
            meta.keys.push({tick,fifths:bytes[p] > 127 ? bytes[p]-256 : bytes[p],
              mode:bytes[p+1] === 1 ? 'minor' : 'major'});
          }
          p = next;
          if (type === 0x2f) break;
        } else if (status === 0xf0 || status === 0xf7) {
          running = 0;
          const dataLength = vlq(end);
          p += dataLength;
          if (p > end) throw new RangeError('Truncated MIDI SysEx');
        } else if (status >= 0x80 && status < 0xf0) {
          running = status;
          take(end);
          if ((status & 0xe0) !== 0xc0) take(end);
        } else throw new RangeError('Unsupported MIDI status');
      }
      p = end;
    }
    if (count !== trackCount) throw new RangeError('Missing MIDI track');
    return normalizeMeta(meta);
  }

  function timeMapper(meta) {
    const points = []; let time = 0;
    for (const e of meta.tempos) {
      const prior = points.at(-1);
      if (prior) time += (e.tick-prior.tick) * prior.secondsPerTick;
      points.push({...e,time,secondsPerTick:60/(meta.ppq*e.bpm)});
    }
    function segment(value, key) {
      let lo = 0, hi = points.length - 1;
      while (lo < hi) {
        const mid = (lo+hi+1) >> 1;
        if (points[mid][key] <= value) lo = mid; else hi = mid-1;
      }
      return points[lo];
    }
    return {
      toTick(seconds) {
        const point = segment(seconds, 'time');
        return point.tick + (seconds-point.time)/point.secondsPerTick;
      },
      toSeconds(tick) {
        const point = segment(tick, 'tick');
        return point.time + (tick-point.tick)*point.secondsPerTick;
      }
    };
  }

  // Snap both endpoints on the musical timeline. Durations can straddle tempo changes.
  // Preserve identity so the editor can restore its selection after sorting.
  function quantizeEighths(seq, header, bpm) {
    const meta = normalizeMeta(header, bpm);
    const {toTick, toSeconds} = timeMapper(meta);
    const step = meta.ppq / 2;
    const snap = seconds => Math.round(toTick(seconds) / step) * step;
    for (const note of seq) {
      const start = snap(note.start);
      const end = Math.max(start + step, snap(note.start + note.dur));
      note.start = toSeconds(start);
      note.dur = toSeconds(end) - note.start;
    }
    seq.sort((a,b) => a.start-b.start || a.midi-b.midi);
    return seq;
  }

  const notationUnit = 15; // 128th at 480 divisions per quarter

  function makeScore(seq, options = {}) {
    const meta = normalizeMeta(options.meta, options.tempo);
    const divisions = 480;
    const gridDenom = [8,16,32,64].includes(options.grid) ? options.grid : 16;
    const grid = divisions * 4 / gridDenom;
    const scaled = tick => tick * divisions / meta.ppq;
    const boundary = tick => Math.round(scaled(tick) / notationUnit) * notationUnit;
    const {toTick} = timeMapper(meta);
    // Only split notes/rests on representable boundaries. If two changes collapse
    // to the same position, retain the last one. Tempo directions need no split.
    const boundaries = events => [...new Map(events.map(e => {
      const at = boundary(e.tick);
      return [at, {...e, at}];
    })).values()];
    const meters = boundaries(meta.meters);
    const keys = boundaries(meta.keys);
    const tempos = meta.tempos.map(e => ({...e,at:Math.round(scaled(e.tick))}));
    let pickup = null;
    if (options.pickupTicks != null) {
      const full = meters[0].beats*divisions*4/meters[0].unit;
      if (!isTick(options.pickupTicks) || !options.pickupTicks || scaled(options.pickupTicks) >= full)
        throw new RangeError('Pickup must be shorter than one first bar');
      pickup = Math.max(notationUnit,Math.min(full-notationUnit,boundary(options.pickupTicks)));
    }
    const notes = [];
    for (const [idx,n] of (seq || []).entries()) {
      if (!Number.isFinite(n.midi) || n.midi < 21 || n.midi > 108 ||
          !Number.isFinite(n.start) || !Number.isFinite(n.dur) || n.start < 0 || n.dur <= 0) continue;
      const start = Math.round(toTick(n.start)*divisions/meta.ppq/grid)*grid;
      const end = Math.max(start+grid,Math.round(toTick(n.start+n.dur)*divisions/meta.ppq/grid)*grid);
      if (!isTick(start) || !isTick(end)) throw new RangeError('Invalid score time');
      const midi = Math.round(n.midi);
      const staff = n.staff === 1 || n.staff === 2 ? n.staff :
        n.hand === 'left' ? 2 : n.hand === 'right' ? 1 : options.grandStaff && midi < 60 ? 2 : 1;
      notes.push({idx,midi,start,end,staff});
    }
    if (!options.grandStaff) notes.forEach(n => n.staff = 1);
    const lastTime = notes.reduce((a,b) => Math.max(a,b.end),0);
    const measures = [];
    let s = 0, meterIndex = 0, keyIndex = 0;
    let activeKey = null;
    do {
      if (measures.length >= 5000) throw new RangeError('Score exceeds 5000 measures');
      while (meters[meterIndex+1]?.at <= s) meterIndex++;
      while (keys[keyIndex]?.at <= s) activeKey = keys[keyIndex++];
      const meter = meters[meterIndex], nextMeter = meters[meterIndex+1];
      const normal = meter.beats*divisions*4/meter.unit;
      let end = s + (s === 0 && pickup !== null ? pickup : normal);
      // A time signature can change the bar grid. A key signature cannot.
      if (nextMeter?.at < end) end = nextMeter.at;

      if (end <= s) throw new RangeError('Invalid measure length');
      const openingKey = activeKey, keyChanges = [];
      while (keys[keyIndex]?.at < end) {
        activeKey = keys[keyIndex++];
        keyChanges.push(activeKey);
      }
      measures.push({
        start:s,end,number:measures.length+(pickup === null ? 1 : 0),
        implicit:end-s !== normal,meter,key:openingKey,keyChanges,groups:[],
      });
      s = end;
    } while (s < lastTime);
    const staffCount = options.grandStaff ? 2 : 1;
    const lanes = Array.from({length:staffCount},() => []);
    let spellingKey = 0;
    for (const n of notes.sort((a,b) => a.start-b.start || a.end-b.end || a.midi-b.midi)) {
      while (keys[spellingKey]?.at <= n.start) spellingKey++;
      const pool = lanes[n.staff-1];
      const chord = pool.find(l => l.last.start === n.start && l.last.end === n.end &&
        !l.last.pitches.includes(n.midi));
      if (chord) { chord.last.pitches.push(n.midi); continue; }
      let lane = pool.find(l => l.last.end <= n.start);
      if (!lane) { lane = {voice:pool.length+1,groups:[]}; pool.push(lane); }
      const g = {start:n.start, end:n.end, pitches:[n.midi], fifths:keys[spellingKey-1]?.fifths};
      lane.groups.push(g); lane.last = g;
    }
    let voiceOffset = 0;
    for (let staff = 1; staff <= staffCount; staff++) {
      const pool = lanes[staff-1];
      if (!pool.length) pool.push({voice:1,groups:[]});
      for (const lane of pool) {
        let i = 0;
        for (const bar of measures) {
          while (lane.groups[i]?.end <= bar.start) i++;
          const portions = [];
          for (let j = i; lane.groups[j]?.start < bar.end; j++) {
            const g = lane.groups[j];
            portions.push({start:Math.max(bar.start,g.start)-bar.start,
              end:Math.min(bar.end,g.end)-bar.start,pitches:g.pitches,fifths:g.fifths,
              incoming:g.start < bar.start, outgoing:g.end > bar.end});
          }
          if (portions.length || lane.voice === 1) bar.groups.push({voice:lane.voice+voiceOffset,
            staff,portions});
        }
      }
      voiceOffset += pool.length;
    }
    return {divisions,measures,staffCount,tempos,notes,meta};
  }

  const escape = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
  const types = [['whole',1920],['half',960],['quarter',480],['eighth',240],['16th',120],['32nd',60],['64th',30],['128th',notationUnit]];
  const readable = types.flatMap(([type,len]) => [{type,len},{type,len:len*1.5,dot:true}])
    .filter(t => Number.isInteger(t.len)).sort((a,b)=>b.len-a.len);
  function durationParts(ticks) {
    const result = [];
    for (const value of readable) while (ticks >= value.len) { result.push(value); ticks -= value.len; }
    if (ticks) throw new RangeError('Duration outside the notation grid');
    return result;
  }
  const sharp = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  const flat = ['C','Db','D','Eb','E','F','Gb','G','Ab','A','Bb','B'];
  const letters = [['C',0],['D',2],['E',4],['F',5],['G',7],['A',9],['B',11]];
  function pitchXml(midi,fifths) {
    const sig = fifths < 0 ? 'BEADGCF'.slice(0,-fifths) : 'FCGDAEB'.slice(0,fifths || 0);
    const pc = midi%12;
    let step, alter, natural;
    const diatonic = letters.find(([letter,p]) => (p + (sig.includes(letter) ? Math.sign(fifths) : 0) + 12) % 12 === pc);
    if (diatonic) {
      [step,natural] = diatonic;
      alter = sig.includes(step) ? Math.sign(fifths) : 0;
    } else {
      const name = (fifths < 0 ? flat : sharp)[pc];
      step = name[0]; alter = name[1] === 'b' ? -1 : name[1] === '#' ? 1 : 0;
      natural = letters.find(([letter]) => letter === step)[1];
    }
    const octave = (midi-natural-alter)/12-1;
    return '<pitch><step>'+step+'</step>'+(alter ? '<alter>'+alter+'</alter>' : '')+
      '<octave>'+octave+'</octave></pitch>';
  }

  // Only unambiguous simple eighth-note groups in the usual compound meters.
  // Other rhythms keep their existing notation; no beams across rests or rebar.
  function compoundEighthBeams(lane,bar,divisions) {
    const labels = new Map(), {beats,unit} = bar.meter;
    if (unit !== 8 || ![6,9,12].includes(beats)) return labels;
    const eighth = divisions / 2, beat = 3 * eighth;
    const phase = bar.number === 0 ? beats*eighth-(bar.end-bar.start) : 0;
    let group = [], priorEnd = -1, priorBeat = -1;
    function flush() {
      if (group.length >= 2) group.forEach((g,i) =>
        labels.set(g,i === 0 ? 'begin' : i === group.length-1 ? 'end' : 'continue'));
      group = [];
    }
    // A key change on a group boundary also breaks this conservative beam run.
    let keyIndex = 0;
    for (const g of lane.portions) {
      const start = g.start+phase, index = Math.floor(start / beat);
      while (bar.keyChanges[keyIndex]?.at < bar.start+g.start) keyIndex++;
      const changeAt = bar.keyChanges[keyIndex]?.at;
      if (priorEnd !== g.start || priorBeat !== index || changeAt === bar.start+g.start) flush();
      if (changeAt === bar.start+g.start) keyIndex++;
      if (g.end-g.start === eighth && start%eighth === 0 && !g.incoming && !g.outgoing &&
          !(bar.keyChanges[keyIndex]?.at < bar.start+g.end)) group.push(g);
      else flush();
      priorEnd = g.end; priorBeat = index;
    }
    flush(); return labels;
  }
  const keyXml = k => '<key><fifths>'+k.fifths+'</fifths><mode>'+k.mode+'</mode></key>';

  function exportMusicXml(seq, options = {}) {
    const s = makeScore(seq,options);
    const credit = value => escape(String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').trim());
    const title = credit(options.title || 'Piano');
    const composer = credit(options.composer || '');
    const identification = composer ? '<identification><creator type="composer">'+composer+'</creator></identification>' : '';
    const tempoXml = e => {
      const tempo = e.bpm.toLocaleString('en-US',{useGrouping:false,maximumSignificantDigits:12});
      return '<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>'+
        tempo+'</per-minute></metronome></direction-type>'+
        (e.offset ? '<offset sound="yes">'+e.offset+'</offset>' : '')+'<sound tempo="'+tempo+'"/></direction>';
    };
    function segment(length, pitches, lane, fifths, tiesIn = false, tiesOut = false, beam = null) {
      return durationParts(length).map((part,j,parts) => {
        const sound = pitches || [null];
        return sound.map((midi,i) => {
          const incoming = midi !== null && (tiesIn || j > 0);
          const outgoing = midi !== null && (tiesOut || j < parts.length-1);
          const ties = (tag)=> (incoming ? '<'+tag+' type="stop"/>' : '')+(outgoing ? '<'+tag+' type="start"/>' : '');
          return '<note>'+(i ? '<chord/>' : '')+(midi === null ? '<rest/>' : pitchXml(midi,fifths))+
            '<duration>'+part.len+'</duration>'+ties('tie')+'<voice>'+lane.voice+'</voice>'+
            '<type>'+part.type+'</type>'+(part.dot ? '<dot/>' : '')+
            '<staff>'+lane.staff+'</staff>'+(beam && !i ? '<beam number="1">'+beam+'</beam>' : '')+
            (incoming||outgoing ? '<notations>'+ties('tied')+'</notations>' : '')+
            '</note>';
        }).join('');
      }).join('');
    }
    const repeats = Array.isArray(options.repeats) ? options.repeats : [];
    const validMeasures = new Set(s.measures.map(b => b.number));
    for (const r of repeats) if (!validMeasures.has(r.startMeasure) || !validMeasures.has(r.endMeasure) ||
      r.startMeasure > r.endMeasure) throw new RangeError('Repeat markers must reference existing bars');
    let priorKey, priorMeter, tempoIndex = 0;
    const body = s.measures.map((bar,index) => {
      const cap = bar.end-bar.start;
      let x = '<measure number="'+bar.number+'"'+(bar.implicit ? ' implicit="yes"' : '')+'>';
      let attrs = index === 0 ? '<divisions>'+s.divisions+'</divisions>' : '';
      if (bar.key !== priorKey && bar.key) attrs += keyXml(bar.key);
      if (bar.meter !== priorMeter) attrs += '<time><beats>'+bar.meter.beats+'</beats><beat-type>'+bar.meter.unit+'</beat-type></time>';
      if (index === 0) attrs += '<staves>'+s.staffCount+'</staves><clef number="1"><sign>G</sign><line>2</line></clef>'+
        (s.staffCount === 2 ? '<clef number="2"><sign>F</sign><line>4</line></clef>' : '');
      if (attrs) x += '<attributes>'+attrs+'</attributes>';
      priorKey = bar.keyChanges.at(-1) || bar.key; priorMeter = bar.meter;
      if (repeats.some(r => r.startMeasure === bar.number)) x += '<barline location="left"><repeat direction="forward"/></barline>';
      while (s.tempos[tempoIndex]?.at < bar.end) {
        const e = s.tempos[tempoIndex++];
        x += tempoXml({...e,offset:e.at-bar.start});
      }
      for (const [i,lane] of bar.groups.entries()) {
        if (i) x += '<backup><duration>'+cap+'</duration></backup>';
        const beams = compoundEighthBeams(lane,bar,s.divisions);
        // Attributes apply in score order to all voices. Place each change just
        // once at the first voice's actual timed cursor; split only as needed.
        const changes = i === 0 ? bar.keyChanges : [];
        let cursor = 0, ki = 0;
        function writeUntil(end,g) {
          let tieIn = g?.incoming || false;
          while (cursor < end) {
            while (changes[ki]?.at === bar.start+cursor) x += '<attributes>'+keyXml(changes[ki++])+'</attributes>';
            const stop = Math.min(end,(changes[ki]?.at ?? Infinity)-bar.start);
            x += segment(stop-cursor,g?.pitches,lane,g?.fifths,tieIn,
              !!g && (stop < end || g.outgoing),beams.get(g));
            cursor = stop; tieIn = !!g;
          }
        }
        for (const g of lane.portions) {
          if (g.start > cursor) writeUntil(g.start);
          writeUntil(g.end,g);
        }
        if (cursor < cap) writeUntil(cap);
      }
      if (repeats.some(r => r.endMeasure === bar.number)) x += '<barline location="right"><repeat direction="backward"/></barline>';
      return x+'</measure>';
    }).join('\n');
    return '<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="3.1"><work><work-title>'+title+
      '</work-title></work><movement-title>'+title+'</movement-title>'+identification+'<part-list><score-part id="P1"><part-name>Piano</part-name>'+
      '</score-part></part-list><part id="P1">'+body+'</part></score-partwise>';
  }

  return {readMidiMeta,normalizeMeta,quantizeEighths,makeScore,exportMusicXml};
});
