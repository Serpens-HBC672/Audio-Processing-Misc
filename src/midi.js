// Shared SMF reader/writer and track selection. UI choices are explicit options.
(function (root) {
  'use strict';
  class MiniMidi {
    constructor(ab) {
      this.tracks = [];
      this.controls = [];
      this.header = { ppq: 480, tempos: [], timeSignatures: [], name: '', setTempo(bpm) { this.tempos = [{ ticks: 0, bpm: bpm }]; } };
      if (ab) this._parse(ab instanceof Uint8Array ? ab : new Uint8Array(ab));
    }
    get duration() { let d = 0; for (const t of this.tracks) for (const n of t.notes) d = Math.max(d, n.time + n.duration); return d; }
    addTrack() {
      const t = { name: '', channel: 0, notes: [], addNote(n) { this.notes.push({ releaseVelocity:n.releaseVelocity, channel: n.channel, midi: n.midi, time: n.time, duration: n.duration, velocity: n.velocity == null ? 0.8 : n.velocity }); return this; } };
      this.tracks.push(t); return t;
    }
    _parse(u) {
      let p = 0;
      const read = end => {
        if (p >= end) throw new RangeError('MIDI 文件或轨道数据不完整');
        return u[p++];
      };
      const be16 = () => read(u.length) * 256 + read(u.length);
      const be32 = () => be16() * 65536 + be16();
      const vlq = end => {
        let value = 0;
        for (let i = 0; i < 4; i++) {
          const byte = read(end);
          value = value * 128 + (byte & 127);
          if (byte < 128) return value;
        }
        throw new RangeError('MIDI 变长数值超过 4 字节');
      };
      const data = end => {
        const byte = read(end);
        if (byte >= 128) throw new RangeError('MIDI 通道事件数据无效');
        return byte;
      };
      if (be32() !== 0x4d546864) throw new Error('不是有效的 MIDI 文件（缺少 MThd 头）');
      const hl = be32();
      if (hl < 6 || hl + 8 > u.length) throw new RangeError('MIDI 文件头长度无效');
      const format = be16(), nt = be16(), ppq = be16();
      if (format > 1 || !nt || !ppq || (ppq & 0x8000))
        throw new RangeError('仅支持含 PPQ 时基的 0 型和 1 型 MIDI');
      p = 8 + hl;
      this.header.ppq = ppq;
      const tempoEv = [], raw = [], pedal = [];
      while (raw.length < nt) {
        const id = be32(), len = be32(), end = p + len;
        if (end > u.length) throw new RangeError('MIDI 轨道长度无效');
        if (id !== 0x4d54726b) { p = end; continue; }
        const tr = { controls: [], name: '', notes: [], piano: true };
        const open = new Map(), programs = new Uint8Array(16);
        let tick = 0, rs = 0;
        while (p < end) {
          tick += vlq(end);
          if (!Number.isSafeInteger(tick)) throw new RangeError('MIDI 时间超出范围');
          let st = read(end);
          if (st < 0x80) {
            if (!rs) throw new RangeError('MIDI 缺少通道状态');
            st = rs;
            p--; // Running status: the first byte is event data.
          }
          if (st >= 0xf0) {
            rs = 0;
            if (st !== 0xff && st !== 0xf0 && st !== 0xf7) throw new RangeError('不支持该 MIDI 系统事件');
            const type = st === 0xff ? read(end) : null;
            const size = vlq(end), next = p + size;
            if (next > end) throw new RangeError('MIDI 事件长度越过轨道尾部');
            if (type === 0x51 && size === 3) {
              const mpq = (u[p] << 16) | (u[p + 1] << 8) | u[p + 2];
              if (mpq) tempoEv.push({tick, mpq});
            } else if (type === 0x03 && !tr.name) {
              tr.name = new TextDecoder().decode(u.subarray(p, next));
            } else if (type === 0x58 && size >= 2 && u[p] && u[p+1] <= 6) {
              this.header.timeSignatures.push({ticks:tick, timeSignature:[u[p], 1 << u[p+1]]});
            }
            p = next;
            if (type === 0x2f) break;
            continue;
          }
          rs = st;
          const hi = st & 0xf0, channel = st & 15, d1 = data(end);
          const d2 = hi === 0xc0 || hi === 0xd0 ? 0 : data(end);
          const key = channel * 128 + d1;
          if (hi === 0xb0) tr.controls.push({tick, channel, controller:d1, value:d2});
          if (hi === 0xb0 && d1 === 64 && channel !== 9) pedal.push({channel,tick,down:d2>=64});
          if (hi === 0xc0) programs[channel] = d1;
          else if (hi === 0x90 && d2) {
            const note = {channel, midi:d1, t0:tick, vel:d2};
            if (channel !== 9 && programs[channel] > 7) tr.piano = false;
            tr.notes.push(note);
            if (!open.has(key)) open.set(key, {notes:[], head:0});
            open.get(key).notes.push(note);
          } else if (hi === 0x80 || hi === 0x90) {
            const q = open.get(key);
            if (!q) continue;
            Object.assign(q.notes[q.head++], {t1:tick, releaseVelocity:hi === 0x80 ? d2 : 0});
            if (q.head === q.notes.length) open.delete(key);
          }
        }
        // A missing release shifts FIFO pairings until the same-key queue clears.
        // Flag only unresolved chains; valid held notes elsewhere keep their full duration.
        for (const q of open.values()) for (const n of q.notes) {
          if (n.t1 == null) n.t1 = tick;
          n.unbalanced = true;
        }
        p = end;
        raw.push(tr);
      }
      // 速度表：tick → 秒（分段线性）
      tempoEv.sort((a, b) => a.tick - b.tick);
      const tk = [0], sc = [0], mp = [500000];
      for (const e of tempoEv) {
        const last = tk.length - 1;
        if (e.tick === tk[last]) { mp[last] = e.mpq; continue; }
        tk.push(e.tick); sc.push(sc[last] + (e.tick - tk[last]) * mp[last] / 1e6 / ppq); mp.push(e.mpq);
      }
      this.header.tempos = tk.map((t, i) => ({ ticks: t, bpm: 60e6 / mp[i] }));
      const sec = (t) => { let lo = 0, hi = tk.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (tk[m] <= t) lo = m; else hi = m - 1; } return sc[lo] + (t - tk[lo]) * mp[lo] / 1e6 / ppq; };
      // Merge overlapping sustain across channels for a single piano.
      this.sustain = [];
      const held = new Set();
      let pressed;
      for (const e of pedal.sort((a,b)=>a.tick-b.tick)) {
        if (e.down) {
          if (!held.size) pressed = sec(e.tick);
          held.add(e.channel);
        } else if (held.delete(e.channel) && !held.size && sec(e.tick) > pressed) {
          this.sustain.push({start:pressed,end:sec(e.tick)});
        }
      }
      // 与 @tonejs/midi 一致：多轨文件里“没有音符的第一轨”是速度/拍号总控轨，不作为音乐轨道列出
      const skip = raw.length && !raw[0].notes.length && !raw[0].controls.length ? 1 : 0;
      for (const r of raw.slice(skip)) {
        const track = this.tracks.length;
        for (const {tick,...cc} of r.controls) this.controls.push({...cc,track,time:sec(tick)});
        const t = this.addTrack();
        t.name = r.name;
        t.piano = r.piano;
        t.shortened = 0;
        r.notes.sort((a, b) => a.t0 - b.t0 || a.midi - b.midi);
        for (const n of r.notes) {
          const time = sec(n.t0);
          let duration = sec(n.t1) - time;
          if (n.unbalanced && duration > 2) {
            duration = 2;
            t.shortened++;
          }
          t.notes.push({channel:n.channel, midi:n.midi, time, duration, velocity:n.vel / 127, releaseVelocity:n.releaseVelocity});
        }
        const channels = new Set(t.notes.map(n => n.channel));
        t.channel = channels.size === 1 ? t.notes[0].channel : null;
      }
    }
    toArray() {
      const scoreMeta=this.scoreMeta;
      const ppq=scoreMeta?.ppq||480, bpm=this.header.tempos[0]?.bpm||120, out=[];
      const tempos=scoreMeta?.tempos?.length?scoreMeta.tempos:[{tick:0,bpm}];
      const timeline=[];let sec=0;
      for(const e of tempos){
        const prior=timeline.at(-1);
        if(prior)sec+=(e.tick-prior.tick)/prior.tps;
        timeline.push({...e,sec,tps:ppq*e.bpm/60});
      }
      const ticks=(at)=>{
        let lo=0,hi=timeline.length-1;
        while(lo<hi){const mid=(lo+hi+1)>>1;if(timeline[mid].sec<=at)lo=mid;else hi=mid-1;}
        const e=timeline[lo]; return Math.round(e.tick+Math.max(0,at-e.sec)*e.tps);
      };
      const w32 = (n) => out.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255), w16 = (n) => out.push((n >> 8) & 255, n & 255);
      const vl = (v) => { const b = [v & 0x7f]; while ((v = Math.floor(v / 128)) > 0) b.unshift((v & 0x7f) | 0x80); return b; };
      const chunk = (events) => { // events: [{tick, ord, bytes}] → MTrk
        events.sort((a, b) => a.tick - b.tick || a.ord - b.ord); const body = []; let last = 0;
        for (const e of events) { body.push(...vl(e.tick - last), ...e.bytes); last = e.tick; }
        body.push(0, 0xFF, 0x2F, 0); out.push(77, 84, 114, 107); w32(body.length); for (let i = 0; i < body.length; i++) out.push(body[i]);
      };
      out.push(77, 84, 104, 100); w32(6); w16(1); w16(this.tracks.length + 1); w16(ppq);
      const metaEvents=tempos.map(e=>{
        const n=Math.min(0xffffff,Math.max(1,Math.round(60e6/e.bpm)));
        return {tick:e.tick,ord:0,bytes:[0xff,0x51,3,n>>16,(n>>8)&255,n&255]};
      });
      const meters=scoreMeta?.meters?.length?scoreMeta.meters:[{tick:0,beats:4,unit:4}];
      for(const e of meters)metaEvents.push({tick:e.tick,ord:0,bytes:[0xff,0x58,4,e.beats,Math.log2(e.unit),24,8]});
      for(const e of scoreMeta?.keys||[])metaEvents.push({tick:e.tick,ord:0,bytes:[0xff,0x59,2,e.fifths&255,e.mode==='minor'?1:0]});
      chunk(metaEvents);
      const ccTracks = new Map();
      for (const cc of this.controls) {
        const id=cc.track??0;
        if (!ccTracks.has(id)) ccTracks.set(id,[]);
        ccTracks.get(id).push({tick:ticks(cc.time),ord:-1,bytes:[0xb0|cc.channel,cc.controller,cc.value]});
      }
      for (const [i,t] of this.tracks.entries()) {
        const ev = ccTracks.get(i) || [];
        if (t.name) { const nb = Array.from(new TextEncoder().encode(t.name)); ev.push({ tick: 0, ord: 0, bytes: [0xFF, 0x03, ...vl(nb.length), ...nb] }); }
        for (const n of t.notes) {
          const m = Math.max(0, Math.min(127, Math.round(n.midi))), v = Math.max(1, Math.min(127, Math.round((n.velocity == null ? 0.8 : n.velocity) * 127)));
          const a = Math.max(0, ticks(n.time)), b = Math.max(a + 1, ticks(n.time+n.duration));
          const channel = (n.channel ?? t.channel) & 15;
          ev.push({ tick: a, ord: 1, bytes: [0x90 | channel, m, v] }, { tick: b, ord: 0, bytes: [0x80 | channel, m, n.releaseVelocity ?? 0] });
        }
        // Only the offline solo piano CLI sets sustain; keep physical key-ups intact.
        for (const s of t.sustain || []) {
          const start = ticks(s.start), end = ticks(s.end);
          if (end <= start) continue; // No duration after tick quantization.
          const status = 0xb0 | (t.channel & 15);
          ev.push({tick:start, ord:-1, bytes:[status,64,127]},
                  {tick:end, ord:-2, bytes:[status,64,0]});
        }
        chunk(ev);
      }
      return new Uint8Array(out);
    }
  }

  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  function midiToNoteSeq(midi, trackSel = [-1], options = {}) {
    const seq = [];
    const includeDrums = options.includeDrums ?? false;
    const mode = options.hands ?? 'auto';
    const trackIndices = Array.isArray(trackSel) ? trackSel : [Number(trackSel)];
    const tracks = trackIndices.includes(-1) ? midi.tracks : trackIndices.map(i => midi.tracks[i]).filter(Boolean);
    const melodic = tracks.filter(t => t.notes.some(n => n.channel !== 9));
    const hands = new Map();
    if (melodic.length === 2 && mode !== 'none') {
      const [first, second] = melodic;
      let hand = mode;
      if (mode === 'auto' && first.piano && second.piano) {
        const hint = t => /左手|\b(left|lh)\b/i.test(t.name) ? 'left' :
          /右手|\b(right|rh)\b/i.test(t.name) ? 'right' : null;
        const average = t => {
          const notes = t.notes.filter(n => n.channel !== 9);
          return notes.reduce((sum,n) => sum+n.midi,0) / notes.length;
        };
        const a = hint(first), b = hint(second);
        if (a !== b) hand = a || (b === 'right' ? 'left' : 'right');
        else if (!a) hand = average(first) >= average(second) ? 'right' : 'left';
      }
      if (hand === 'left' || hand === 'right') {
        hands.set(first, hand);
        hands.set(second, hand === 'right' ? 'left' : 'right');
      }
    }
    for (const t of tracks) {
      for (const n of t.notes) {
        if (n.channel === 9 && !includeDrums) continue;
        if (options.strictPiano && (n.midi<21 || n.midi>108 || n.duration<=0)) continue;
        const m = clamp(Math.round(n.midi), 21, 108);
        const start = Math.max(0, Number(n.time) || 0);
        const dur = options.strictPiano ? n.duration : Math.max(0.03, Number.isFinite(n.duration) ? n.duration : 0.12);
        const vel = options.strictPiano ? n.velocity : clamp(Number(n.velocity ?? 0.8), 0.05, 1);
        const note = {midi:m, start, dur, vel, channel:n.channel};
        if (options.performance) {
          note.track=midi.tracks.indexOf(t);
          if (n.releaseVelocity!=null) note.releaseVelocity=n.releaseVelocity;
        }
        if (n.channel !== 9 && hands.has(t)) note.hand = hands.get(t);
        seq.push(note);
      }
    }
    seq.sort((a,b)=>a.start-b.start || a.midi-b.midi);
    return seq;
  }

  const api = { MiniMidi, midiToNoteSeq };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PianoMidi = api;
})(globalThis);
