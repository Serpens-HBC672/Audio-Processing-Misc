'use strict';
var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
var POP = new Uint8Array(4096);
for (var _i = 1; _i < 4096; _i++) POP[_i] = POP[_i >> 1] + (_i & 1);

// ---------- FFT：旋转因子表 + 位反转表（按长度缓存） ----------
var FT = new Map(), HN = new Map(), SCR = new Map();
function fftTab(n) {
  var t = FT.get(n); if (t) return t;
  if (n < 2 || (n & (n - 1)) !== 0) throw new Error('FFT 长度必须为 2 的幂: ' + n);
  var lg = 31 - Math.clz32(n), rev = new Uint32Array(n);
  for (var i = 1; i < n; i++) rev[i] = (rev[i >> 1] >> 1) | ((i & 1) << (lg - 1));
  var h = n >> 1, cs = new Float64Array(h), sn = new Float64Array(h);
  for (i = 0; i < h; i++) { var a = -6.283185307179586 * i / n; cs[i] = Math.cos(a); sn[i] = Math.sin(a); }
  t = { rev: rev, cs: cs, sn: sn }; FT.set(n, t); return t;
}
function fft(re, im) {
  var n = re.length, t = fftTab(n), rev = t.rev, cs = t.cs, sn = t.sn, i, j, k, a, b, len, half, step, tmp;
  for (i = 0; i < n; i++) {
    j = rev[i];
    if (i < j) { tmp = re[i]; re[i] = re[j]; re[j] = tmp; tmp = im[i]; im[i] = im[j]; im[j] = tmp; }
  }
  for (len = 2; len <= n; len <<= 1) {
    half = len >> 1; step = (n / len) | 0;
    for (i = 0; i < n; i += len) {
      for (j = 0, k = 0; j < half; j++, k += step) {
        a = i + j; b = a + half;
        var wr = cs[k], wi = sn[k];
        var xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
  }
}
function hann(n) {
  var w = HN.get(n); if (w) return w;
  w = new Float32Array(n);
  for (var i = 0; i < n; i++) w[i] = 0.5 * (1 - Math.cos(6.283185307179586 * i / (n - 1)));
  HN.set(n, w); return w;
}
function scratch(n) {
  var s = SCR.get(n);
  if (!s) { s = { re: new Float32Array(n), im: new Float32Array(n), mag: new Float32Array(n >> 1) }; SCR.set(n, s); }
  return s;
}

// ---------- YIN：惰性差分 + 早停 + 标准 CMND（从 τ=1 累加） ----------
var Y_run = 0, Y_k = 0;
var OUT = new Float64Array(2); // [freq, conf]
function yinStep(fr, cm, upto, limit, lim4) {
  while (Y_k < upto) {
    var k = ++Y_k, s0 = 0, s1 = 0, s2 = 0, s3 = 0, j = 0;
    for (; j < lim4; j += 4) {
      var d0 = fr[j] - fr[j + k], d1 = fr[j + 1] - fr[j + 1 + k], d2 = fr[j + 2] - fr[j + 2 + k], d3 = fr[j + 3] - fr[j + 3 + k];
      s0 += d0 * d0; s1 += d1 * d1; s2 += d2 * d2; s3 += d3 * d3;
    }
    for (; j < limit; j++) { var d = fr[j] - fr[j + k]; s0 += d * d; }
    Y_run += s0 + s1 + s2 + s3;
    cm[k] = Y_run > 0 ? (s0 + s1 + s2 + s3) * k / Y_run : 1;
  }
}
function yin(fr, cm, sr, minF, maxF, thr) {
  var N = fr.length | 0;
  var minTau = Math.max(2, (sr / maxF) | 0), maxTau = Math.min(N >> 1, Math.ceil(sr / minF));
  OUT[0] = 0; OUT[1] = 0;
  if (maxTau <= minTau) return OUT;
  var limit = N - maxTau, lim4 = limit & ~3;
  Y_run = 0; Y_k = 0;
  var tau = minTau, est = -1;
  for (; tau <= maxTau; tau++) {
    yinStep(fr, cm, tau, limit, lim4);
    if (cm[tau] < thr) {
      while (tau < maxTau) { yinStep(fr, cm, tau + 1, limit, lim4); if (cm[tau + 1] < cm[tau]) tau++; else break; }
      est = tau; break;
    }
  }
  if (est < 0) return OUT;
  var x0 = cm[est - 1], x1 = cm[est], x2 = x1;
  if (est + 1 <= maxTau) { yinStep(fr, cm, est + 1, limit, lim4); x2 = cm[est + 1]; }
  var den = x2 + x0 - 2 * x1;
  var bt = est < maxTau && den > 0 ? est + clamp((x0 - x2) / (2 * den), -0.5, 0.5) : est;
  if (!(bt > 0)) return OUT;
  OUT[0] = sr / bt; OUT[1] = clamp(1 - x1, 0, 1);
  return OUT;
}

// ---------- HPS：对数幅度加权，置信度由线性峰噪比给出 ----------
function hps(fr, sr, minF, maxF) {
  var N = 1 << (32 - Math.clz32(fr.length - 1)), s = scratch(N), re = s.re, im = s.im, mag = s.mag, i;
  for (i = 0; i < fr.length; i++) re[i] = fr[i];
  for (; i < N; i++) re[i] = 0;
  im.fill(0); fft(re, im);
  var half = N >> 1, noise = 0;
  mag[0] = 0;
  for (i = 1; i < half; i++) {
    mag[i] = Math.sqrt(re[i] * re[i] + im[i] * im[i]);
    noise += mag[i];
  }
  OUT[0] = 0; OUT[1] = 0;
  noise /= half - 1;
  if (!(noise > 0)) return OUT;
  var minBin = Math.max(1, Math.round(minF * N / sr)), maxBin = Math.min(half - 2, Math.round(maxF * N / sr));
  var best = 0;
  for (var k = minBin; k <= maxBin; k++) {
    var peak = mag[k];
    // Require a real local fundamental above the broadband floor, not just a strong overtone.
    if (peak <= 4 * noise || peak < mag[k - 1] || peak <= mag[k + 1]) continue;
    var a = Math.log(mag[k - 1] || 1e-30), b = Math.log(peak), c = Math.log(mag[k + 1] || 1e-30);
    var den = a - 2 * b + c, bin = k + (den < 0 ? clamp(0.5 * (a - c) / den, -0.5, 0.5) : 0);
    // Evaluate harmonics of the refined peak, stopping at Nyquist. Missing partials
    // contribute zero instead of annihilating the score of an isolated sine.
    var score = Math.log1p(peak / noise);
    for (var h = 2; h <= 8; h++) {
      var q = Math.round(bin * h);
      if (q >= half) break;
      score += Math.log1p(mag[q] / noise) / h;
    }
    if (score > best) {
      best = score; OUT[0] = bin * sr / N; OUT[1] = 1 - 4 * noise / peak;
    }
  }
  return OUT;
}

// ---------- 抗混叠重采样：Blackman 窗 sinc 低通 + 定点索引表 ----------
function resample(x, inSr, outSr) {
  if (inSr === outSr) return x;
  var ratio = inSr / outSr, n = x.length, outLen = Math.floor(n / ratio);
  var fc = 0.5 * Math.min(1, outSr / inSr) * 0.95, hw = 8 / (2 * fc), RES = 128;
  var T = Math.floor(2 * hw * RES) + 2, tab = new Float32Array(T), i;
  for (i = 0; i < T; i++) {
    var t = i / RES - hw, u = 2 * fc * t, sc = Math.abs(u) < 1e-9 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u);
    var p = (t + hw) / (2 * hw);
    tab[i] = 2 * fc * sc * (0.42 - 0.5 * Math.cos(6.283185307179586 * p) + 0.08 * Math.cos(12.566370614359172 * p));
  }
  var out = new Float32Array(outLen);
  for (i = 0; i < outLen; i++) {
    var c = i * ratio, j0 = Math.max(0, Math.ceil(c - hw)), j1 = Math.min(n - 1, Math.floor(c + hw));
    var idx = ((j0 - c + hw) * RES + 0.5) | 0, acc = 0;
    for (var j = j0; j <= j1; j++, idx += RES) acc += x[j] * tab[idx];
    out[i] = acc;
  }
  return out;
}

// ---------- 任务：预处理（混音 + 重采样 + 分块 RMS） ----------
function prepTask(m) {
  var chs = m.chs, o = m.opts, n = chs[0].length, mono, i, c;
  var channelMode = 'mono';
  if (chs.length === 1) mono = chs[0];
  else {
    mono = new Float32Array(n);
    for (c = 0; c < chs.length; c++) { var d = chs[c]; for (i = 0; i < n; i++) mono[i] += d[i]; }
    var inv = 1 / chs.length; for (i = 0; i < n; i++) mono[i] *= inv;
    channelMode = 'mix';
    // Sparse energy probe: only override a downmix that nearly silences active channels.
    // Keep normal stereo behavior, don't treat ordinary cross-channel separation as a source separator.
    var step = Math.max(1, Math.floor(n / 8192)), mixed = 0, energies = new Float64Array(chs.length);
    for (i = 0; i < n; i += step) {
      mixed += mono[i] * mono[i];
      for (c = 0; c < chs.length; c++) energies[c] += chs[c][i] * chs[c][i];
    }
    var strongest = 0;
    for (c = 1; c < energies.length; c++) if (energies[c] > energies[strongest]) strongest = c;
    if (energies[strongest] > 0 && mixed < energies[strongest] * 0.02) {
      mono = chs[strongest]; channelMode = 'channel-' + (strongest + 1);
    }
  }
  var x = resample(mono, m.sr, o.targetSr), fs = o.frameSize, hop = o.hopSize;
  // The polyphonic model has no RMS gate. Avoid sorting/allocating that data for it.
  if (o.algo === 'bp') return { res: { samples: x, channelMode: channelMode }, tr: [x.buffer] };
  var fc = Math.max(0, Math.floor((x.length - fs) / hop) + 1), rms = new Float32Array(fc);
  if (fs % hop === 0) { // 按 hop 分块求和，帧和 = 相邻块和，O(N)
    var nb = fc + fs / hop - 1, bs = new Float64Array(nb), bq = new Float64Array(nb), per = fs / hop, b, f;
    for (b = 0; b < nb; b++) { var s = 0, q = 0, e = Math.min(x.length, (b + 1) * hop); for (i = b * hop; i < e; i++) { var v = x[i]; s += v; q += v * v; } bs[b] = s; bq[b] = q; }
    for (f = 0; f < fc; f++) {
      var S = 0, Q = 0; for (b = f; b < f + per; b++) { S += bs[b]; Q += bq[b]; }
      var mu = S / fs, vr = Q / fs - mu * mu; rms[f] = Math.sqrt(vr > 0 ? vr : 0);
    }
  } else {
    for (var g = 0; g < fc; g++) {
      var st = g * hop, S2 = 0, Q2 = 0; for (i = 0; i < fs; i++) { var w = x[st + i]; S2 += w; Q2 += w * w; }
      var mu2 = S2 / fs, vr2 = Q2 / fs - mu2 * mu2; rms[g] = Math.sqrt(vr2 > 0 ? vr2 : 0);
    }
  }
  var sorted = Float32Array.from(rms).sort(), med = sorted.length ? sorted[sorted.length >> 1] : 0, mx = 0;
  for (i = 0; i < fc; i++) if (rms[i] > mx) mx = rms[i];
  var thr = Math.max(med * o.thrRel, mx * 0.008);
  return { res: { samples: x, rms: rms, thr: thr, rmsMed: med, rmsMax: mx, frameCount: fc }, tr: [x.buffer, rms.buffer] };
}

// ---------- 任务：音高（帧区间） ----------
function pitchTask(m) {
  var t0 = performance.now(), fs = m.frameSize, hop = m.hop, sr = m.sr, n = m.nF, x = m.samples, w = m.algo === 'yin' ? null : hann(fs);
  var fr = new Float32Array(fs), cm = new Float32Array(fs + 2), midi = new Int16Array(n), conf = new Float32Array(n);
  var isYin = m.algo === 'yin', confMin = isYin ? 0.08 : 0.03, lowHz = Math.max(m.minFreq, 45);
  for (var f = 0; f < n; f++) {
    if (m.rms[f] >= m.thr) {
      var s = f * hop, mean = 0, i;
      for (i = 0; i < fs; i++) mean += x[s + i];
      mean /= fs;
      // YIN compares time-shifted samples directly; only the FFT needs a taper.
      for (i = 0; i < fs; i++) fr[i] = (x[s + i] - mean) * (isYin ? 1 : w[i]);
      var r = isYin ? yin(fr, cm, sr, m.minFreq, m.maxFreq, m.yinThr) : hps(fr, sr, m.minFreq, m.maxFreq);
      var fq = r[0], cf = r[1];
      if (fq > 0 && cf >= confMin && !(fq < lowHz && cf < 0.12)) {
        var md = Math.round(69 + 12 * Math.log2(fq / 440));
        if (md >= 21 && md <= 108) { midi[f] = md; conf[f] = cf; }
      }
    }
    if ((f & 63) === 0) globalThis.postMessage?.({ id: m.id, type: 'progress', done: f, total: n });
  }
  return { res: { midi: midi, conf: conf, ms: performance.now() - t0 }, tr: [midi.buffer, conf.buffer] };
}

// ---------- 任务：后处理（中值 + 滞回 + 合并），MIDI 恒为整数，0 表示无音 ----------
function medianI16(v, win) {
  var n = v.length, w = Math.max(1, win | 0), out = new Int16Array(n);
  if (w === 1) { out.set(v); return out; }
  var r = w >> 1, tmp = new Int16Array(w);
  for (var i = 0; i < n; i++) {
    var c = 0;
    for (var j = i - r; j <= i + r; j++) {
      var x = v[j < 0 ? 0 : j >= n ? n - 1 : j];
      if (x !== 0) { var p = c++; while (p > 0 && tmp[p - 1] > x) { tmp[p] = tmp[p - 1]; p--; } tmp[p] = x; }
    }
    out[i] = c === 0 ? 0 : (c & 1) ? tmp[c >> 1] : Math.round((tmp[(c >> 1) - 1] + tmp[c >> 1]) / 2);
  }
  return out;
}
function postTask(m) {
  var midi = m.midi, conf = m.conf, rms = m.rms, n = midi.length, hop = m.hop, sr = m.sr, off = 0; // 实测：加窗口中心偏移会让起点均值由 -37ms 变成 +56ms，故不采用
  var vel = new Float32Array(n), f, span = Math.max(1e-6, m.rmsMax - m.thr);
  for (f = 0; f < n; f++) {
    if (midi[f] === 0 || rms[f] < m.thr) { midi[f] = 0; continue; }
    var rel = clamp((rms[f] - m.thr) / span, 0, 1);
    vel[f] = clamp(0.18 + 0.68 * Math.sqrt(rel) + 0.22 * conf[f], 0.06, 1);
  }
  var med = medianI16(midi, m.smoothWin), sm = new Int16Array(n), lock = 0, age = 0, cand = 0, candN = 0;
  for (f = 0; f < n; f++) {
    var q = med[f];
    if (q === 0) { age++; if (age > 2) { lock = 0; candN = 0; } continue; }
    age = 0;
    if (lock === 0 || Math.abs(q - lock) > 1) { lock = q; candN = 0; }
    else if (q !== lock) { // 偏离 ±1：单帧抖动忽略，连续两帧一致则改锁（避免被过渡帧锁死在错误半音）
      if (q === cand) candN++; else { cand = q; candN = 1; }
      if (candN >= 2) { lock = q; candN = 0; }
    } else candN = 0;
    sm[f] = lock;
  }
  var seq = [], cur = 0, cs = 0, vs = 0, vn = 0, gap = 0, hist = new Uint16Array(130);
  function flush(at) {
    if (cur === 0) return;
    var st = cs * hop / sr + off, en = at * hop / sr + off, bm = cur, bc = hist[cur];
    if (hist[cur - 1] > bc) { bm = cur - 1; bc = hist[cur - 1]; }
    if (hist[cur + 1] > bc) { bm = cur + 1; }
    hist[cur - 1] = 0; hist[cur] = 0; hist[cur + 1] = 0;
    seq.push({ midi: bm, start: st, dur: Math.max(0.04, en - st), vel: clamp(vs / Math.max(1, vn), 0.06, 1) });
    cur = 0; vs = 0; vn = 0; gap = 0;
  }
  for (f = 0; f < n; f++) {
    var k = sm[f];
    if (k === 0) { if (cur !== 0) { gap++; if (gap > 2) flush(f - gap + 1); } continue; }
    if (cur === 0) { cur = k; cs = f; gap = 0; }
    else if (Math.abs(cur - k) > 1) { flush(f); cur = k; cs = f; gap = 0; }
    else gap = 0;
    hist[k]++; vs += vel[f]; vn++;
  }
  flush(n);
  var merged = [];
  for (var i = 0; i < seq.length; i++) {
    var nt = seq[i];
    if (nt.dur < 0.09 && merged.length) {
      var pv = merged[merged.length - 1];
      if (Math.abs(pv.midi - nt.midi) <= 1 && (nt.start - (pv.start + pv.dur)) < 0.06) { pv.dur = nt.start + nt.dur - pv.start; pv.vel = Math.max(pv.vel, nt.vel); continue; }
    }
    merged.push(nt);
  }
  return { res: { seq: merged }, tr: [] };
}

// ---------- 任务：和弦（12 位音级掩码 + 查表 popcount） ----------
var CH_NAMES = ['maj', 'min', 'dim', 'aug', 'maj7', '7', 'min7', 'm7b5', 'dim7'];
var CH_PCS = [[0, 4, 7], [0, 3, 7], [0, 3, 6], [0, 4, 8], [0, 4, 7, 11], [0, 4, 7, 10], [0, 3, 7, 10], [0, 3, 6, 10], [0, 3, 6, 9]];
var CH_MASK = new Uint16Array(108), CH_SZ = new Uint8Array(9);
(function () {
  for (var k = 0; k < 9; k++) {
    var base = 0; CH_SZ[k] = CH_PCS[k].length;
    for (var i = 0; i < CH_SZ[k]; i++) base |= 1 << CH_PCS[k][i];
    for (var r = 0; r < 12; r++) CH_MASK[r * 9 + k] = ((base << r) | (base >> (12 - r))) & 4095;
  }
})();
function chordScore(pm) { // 返回 [最佳索引, 归一化得分]，索引 = root*9+tpl，遍历顺序与旧版一致
  var n = POP[pm], best = -1e9, bi = 0;
  for (var i = 0; i < 108; i++) {
    var k = i % 9, mt = POP[pm & CH_MASK[i]], sz = CH_SZ[k];
    var sc = (mt - 0.65 * (sz - mt) - 0.25 * (n - mt)) / sz;
    if (sc > best) { best = sc; bi = i; }
  }
  OUT[0] = bi; OUT[1] = best; return OUT;
}
var PK = new Int32Array(32), PV = new Float64Array(32);
function chordFrame(fr, sr, N, minF, maxF, K, thr) {
  var s = scratch(N), re = s.re, im = s.im, mag = s.mag, w = hann(N), L = Math.min(fr.length, N), i;
  for (i = 0; i < L; i++) re[i] = fr[i] * w[i];
  for (; i < N; i++) re[i] = 0;
  im.fill(0); fft(re, im);
  var half = N >> 1;
  for (i = 0; i < half; i++) mag[i] = re[i] * re[i] + im[i] * im[i];
  var lo = Math.max(1, Math.floor(minF * N / sr)), hi = Math.min(half - 2, Math.floor(maxF * N / sr)), cnt = 0;
  K = Math.min(K, 32);
  for (var k = lo; k <= hi; k++) {
    var v = mag[k], l = k > lo ? mag[k - 1] : 0, r = k < hi ? mag[k + 1] : 0;
    if (v > l && v > r && (cnt < K || v > PV[cnt - 1])) {
      var p = cnt < K ? cnt++ : K - 1;
      while (p > 0 && PV[p - 1] < v) { PV[p] = PV[p - 1]; PK[p] = PK[p - 1]; p--; }
      PV[p] = v; PK[p] = k;
    }
  }
  var pm = 0;
  for (i = 0; i < cnt; i++) {
    var fq = PK[i] * sr / N; if (fq < minF || fq > maxF) continue;
    var md = Math.round(69 + 12 * Math.log2(fq / 440)); pm |= 1 << (((md % 12) + 12) % 12);
  }
  if (POP[pm] < 3) return -1;
  var res = chordScore(pm), bi = res[0] | 0, sc = res[1];
  if (sc < thr) return -1;
  OUT[0] = bi; OUT[1] = sc; return bi;
}
function chordTask(m) {
  var x = m.samples, sr = m.sr, N = m.fftSize, hop = Math.max(m.hop * 2, 2048), cc = Math.max(0, Math.floor((x.length - N) / hop) + 1);
  var chords = [], pk = -1, pc = 0, ps = 0, off = 0, fr = new Float32Array(N);
  function fl(at) { if (pk < 0) return; chords.push({ name: CH_NAMES[pk % 9], rootPc: (pk / 9) | 0, start: ps, dur: Math.max(0.12, at - ps), confidence: pc }); pk = -1; }
  for (var c = 0; c < cc; c++) {
    var st = c * hop; for (var i = 0; i < N; i++) fr[i] = x[st + i];
    var key = chordFrame(fr, sr, N, 80, 2000, m.peaks, m.conf), t = st / sr + off;
    if (key < 0) fl(t);
    else if (pk < 0) { pk = key; pc = OUT[1]; ps = t; }
    else if (pk !== key) { fl(t); pk = key; pc = OUT[1]; ps = t; }
    else pc = Math.max(pc, OUT[1]);
    if ((c & 31) === 0) globalThis.postMessage?.({ id: m.id, type: 'progress', done: c, total: cc });
  }
  fl(Math.min(x.length / sr, m.maxSec));
  return { res: { chords: chords }, tr: [] };
}

// ---------- 任务：导出编码 ----------
function wavTask(m) {
  var chs = m.chs, nc = chs.length, n = chs[0].length, sr = m.sr, bytes = n * nc * 2;
  var buf = new ArrayBuffer(44 + bytes), dv = new DataView(buf);
  function ws(o, s) { for (var i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); }
  ws(0, 'RIFF'); dv.setUint32(4, 36 + bytes, true); ws(8, 'WAVE'); ws(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, nc, true);
  dv.setUint32(24, sr, true); dv.setUint32(28, sr * nc * 2, true); dv.setUint16(32, nc * 2, true); dv.setUint16(34, 16, true);
  ws(36, 'data'); dv.setUint32(40, bytes, true);
  var pcm = new Int16Array(buf, 44, n * nc);
  for (var c = 0; c < nc; c++) {
    var d = chs[c];
    for (var i = 0, o = c; i < n; i++, o += nc) { var s = d[i]; s = s < -1 ? -1 : s > 1 ? 1 : s; pcm[o] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767); }
  }
  return { res: { buffer: buf }, tr: [buf] };
}
var lameReady = false;
function mp3Task(m) {
  if (!lameReady) { importScripts(m.lameUrl); lameReady = true; }
  var chs = m.chs, n = chs[0].length, i, c, pcm = new Int16Array(n), inv = 1 / chs.length;
  for (i = 0; i < n; i++) { var s = 0; for (c = 0; c < chs.length; c++) s += chs[c][i]; s *= inv; s = s < -1 ? -1 : s > 1 ? 1 : s; pcm[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767); }
  var enc = new self.lamejs.Mp3Encoder(1, m.sr, m.kbps), parts = [], total = 0, B = 1152 * 16;
  for (i = 0; i < n; i += B) {
    var out = enc.encodeBuffer(pcm.subarray(i, Math.min(n, i + B)));
    if (out.length) { parts.push(new Uint8Array(out)); total += out.length; }
    globalThis.postMessage?.({ id: m.id, type: 'progress', done: i, total: n });
  }
  var fl = enc.flush(); if (fl.length) { parts.push(new Uint8Array(fl)); total += fl.length; }
  var res = new Uint8Array(total), p = 0; for (i = 0; i < parts.length; i++) { res.set(parts[i], p); p += parts[i].length; }
  return { res: { buffer: res.buffer }, tr: [res.buffer] };
}
// 校准：固定的无声帧（无法早停）工作量，用来估计这台设备的单核速度
function benchTask() {
  var fs = 2048, fr = new Float32Array(fs), cm = new Float32Array(fs + 2), seed = 1, i, f;
  var t0 = performance.now(), macs = 0;
  for (f = 0; f < 12; f++) {
    for (i = 0; i < fs; i++) { seed = (seed * 1664525 + 1013904223) | 0; fr[i] = (seed / 2147483648) * 0.5; }
    yin(fr, cm, 11025, 55, 1500, 0); // 阈值 0：永不早停，必然算满 τ 范围
    macs += (fs - 201) * 201;
  }
  return { res: { macsPerMs: macs / Math.max(0.05, performance.now() - t0) }, tr: [] };
}

// ===== Basic Pitch（Spotify，Apache-2.0）：纯 JS 推理 =====
// ===== Basic Pitch 推理器（纯 JS，ONNX 子集解释器）=====
// 模型：Spotify Basic Pitch（Apache-2.0），权重 141 KiB；输入 [1,43844,1]@22050Hz，输出 note/onset [172,88]、contour [172,264]
function BPNet(spec, wbuf) {
  this.sp = spec; this.W = new Float32Array(wbuf); this.cache = null;
}
BPNet.prototype._const = function () {
  if (this.cache) return this.cache;
  var sp = this.sp, vals = new Array(sp.n), k;
  for (k in sp.w) { var e = sp.w[k]; vals[k] = { s: e[1], d: this.W.subarray(e[0], e[0] + e[1].reduce(function (a, b) { return a * b; }, 1)) }; }
  for (k in sp.c) vals[k] = { ints: sp.c[k] };
  return (this.cache = vals);
};
var BP_N = function (s) { var n = 1; for (var i = 0; i < s.length; i++) n *= s[i]; return n; };
function bpStrides(s) { var st = new Array(s.length), a = 1; for (var i = s.length - 1; i >= 0; i--) { st[i] = a; a *= s[i]; } return st; }
function bpConv(x, w, b, at) {
  // 先零填充输入（去掉所有边界判断），再对 4 个核列 × 2 个输出通道做寄存器分块
  var H = x.s[2], Wd = x.s[3], C = x.s[1], O = w.s[0], KH = w.s[2], KW = w.s[3];
  var st = at.strides || [1, 1], pd = at.pads || [0, 0, 0, 0], dl = at.dilations || [1, 1], sh = st[0], sw = st[1], pt = pd[0], pl = pd[1], pb = pd[2], pr = pd[3], dh = dl[0], dw = dl[1];
  var OH = Math.floor((H + pt + pb - dh * (KH - 1) - 1) / sh) + 1, OW = Math.floor((Wd + pl + pr - dw * (KW - 1) - 1) / sw) + 1;
  var PH = H + pt + pb, PW = Wd + pl + pr, xp = new Float32Array(C * PH * PW), xd = x.d, c, r, o, oh, kh, kw, ow, p;
  for (c = 0; c < C; c++) for (r = 0; r < H; r++) xp.set(xd.subarray((c * H + r) * Wd, (c * H + r + 1) * Wd), (c * PH + r + pt) * PW + pl);
  var out = new Float32Array(O * OH * OW), wd = w.d, bd = b ? b.d : null, acc0 = new Float64Array(OW), acc1 = new Float64Array(OW);
  for (o = 0; o < O; o += 2) {
    var two = o + 1 < O;
    for (oh = 0; oh < OH; oh++) {
      var ob0 = (o * OH + oh) * OW, ob1 = ((o + 1) * OH + oh) * OW;
      acc0.fill(bd ? bd[o] : 0); if (two) acc1.fill(bd ? bd[o + 1] : 0);
      for (c = 0; c < C; c++) for (kh = 0; kh < KH; kh++) {
        var rb = (c * PH + oh * sh + kh * dh) * PW, w0 = ((o * C + c) * KH + kh) * KW, w1 = (((o + 1) * C + c) * KH + kh) * KW;
        for (kw = 0; kw + 3 < KW; kw += 4) {
          var i0 = rb + kw * dw, i1 = i0 + dw, i2 = i1 + dw, i3 = i2 + dw, a0 = wd[w0 + kw], a1 = wd[w0 + kw + 1], a2 = wd[w0 + kw + 2], a3 = wd[w0 + kw + 3];
          if (two) {
            var c0 = wd[w1 + kw], c1 = wd[w1 + kw + 1], c2 = wd[w1 + kw + 2], c3 = wd[w1 + kw + 3];
            for (ow = 0, p = 0; ow < OW; ow++, p += sw) { var v0 = xp[i0 + p], v1 = xp[i1 + p], v2 = xp[i2 + p], v3 = xp[i3 + p]; acc0[ow] += a0 * v0 + a1 * v1 + a2 * v2 + a3 * v3; acc1[ow] += c0 * v0 + c1 * v1 + c2 * v2 + c3 * v3; }
          } else for (ow = 0, p = 0; ow < OW; ow++, p += sw) acc0[ow] += a0 * xp[i0 + p] + a1 * xp[i1 + p] + a2 * xp[i2 + p] + a3 * xp[i3 + p];
        }
        for (; kw < KW; kw++) {
          var j = rb + kw * dw, q0 = wd[w0 + kw], q1 = two ? wd[w1 + kw] : 0;
          if (two) for (ow = 0, p = 0; ow < OW; ow++, p += sw) { var v = xp[j + p]; acc0[ow] += q0 * v; acc1[ow] += q1 * v; }
          else for (ow = 0, p = 0; ow < OW; ow++, p += sw) acc0[ow] += q0 * xp[j + p];
        }
      }
      for (ow = 0; ow < OW; ow++) out[ob0 + ow] = acc0[ow]; if (two) for (ow = 0; ow < OW; ow++) out[ob1 + ow] = acc1[ow];
    }
  }
  return { s: [1, O, OH, OW], d: out };
}
function bpPad(x, pads, mode) {
  var r = x.s.length, os = x.s.map(function (v, i) { return v + pads[i] + pads[i + r]; }), out = new Float32Array(BP_N(os)), ist = bpStrides(x.s), ost = bpStrides(os), idx = new Array(r).fill(0), n = out.length;
  for (var o = 0; o < n; o++) {
    var src = 0, ok = true, rem = o;
    for (var d = 0; d < r; d++) {
      var c = Math.floor(rem / ost[d]); rem -= c * ost[d]; var p = c - pads[d];
      if (p < 0 || p >= x.s[d]) { if (mode === 'reflect') { var L = x.s[d]; p = L === 1 ? 0 : Math.abs(p); var P = 2 * (L - 1); p = P ? p % P : 0; if (p >= L) p = P - p; } else { ok = false; break; } }
      src += p * ist[d];
    }
    if (ok) out[o] = x.d[src];
  }
  return { s: os, d: out };
}
function bpTranspose(x, perm) {
  var r = perm.length, os = perm.map(function (p) { return x.s[p]; }), ist = bpStrides(x.s), ost = bpStrides(os), out = new Float32Array(x.d.length), pst = perm.map(function (p) { return ist[p]; });
  var cnt = new Array(r).fill(0), src = 0, n = out.length;
  for (var o = 0; o < n; o++) {
    out[o] = x.d[src];
    for (var d = r - 1; d >= 0; d--) { cnt[d]++; src += pst[d]; if (cnt[d] < os[d]) break; src -= pst[d] * os[d]; cnt[d] = 0; }
  }
  return { s: os, d: out };
}
function bpSlice(x, starts, ends, axes) {
  var r = x.s.length, b = new Array(r).fill(0), e = x.s.slice();
  for (var i = 0; i < starts.length; i++) { var a = axes ? axes[i] : i; if (a < 0) a += r; var L = x.s[a], s0 = starts[i], e0 = ends[i]; if (s0 < 0) s0 += L; if (e0 < 0) e0 += L; b[a] = Math.max(0, Math.min(L, s0)); e[a] = Math.max(b[a], Math.min(L, e0)); }
  var os = e.map(function (v, i) { return v - b[i]; }), ist = bpStrides(x.s), out = new Float32Array(BP_N(os)), cnt = new Array(r).fill(0), n = out.length, src = 0;
  for (var d0 = 0; d0 < r; d0++) src += b[d0] * ist[d0];
  for (var o = 0; o < n; o++) {
    out[o] = x.d[src];
    for (var d = r - 1; d >= 0; d--) { cnt[d]++; src += ist[d]; if (cnt[d] < os[d]) break; src -= ist[d] * os[d]; cnt[d] = 0; }
  }
  return { s: os, d: out };
}
function bpConcat(xs, axis) {
  var r = xs[0].s.length; if (axis < 0) axis += r;
  var os = xs[0].s.slice(); os[axis] = xs.reduce(function (a, t) { return a + t.s[axis]; }, 0);
  var outer = 1, inner = 1, i; for (i = 0; i < axis; i++) outer *= os[i]; for (i = axis + 1; i < r; i++) inner *= os[i];
  var out = new Float32Array(BP_N(os)), pos = 0;
  for (var o = 0; o < outer; o++) for (var t = 0; t < xs.length; t++) { var len = xs[t].s[axis] * inner; out.set(xs[t].d.subarray(o * len, (o + 1) * len), pos); pos += len; }
  return { s: os, d: out };
}
function bpBin(a, b, f) {
  if (a.d.length === b.d.length && a.s.length === b.s.length) { var o = new Float32Array(a.d.length); for (var i = 0; i < o.length; i++) o[i] = f(a.d[i], b.d[i]); return { s: a.s, d: o }; }
  var r = Math.max(a.s.length, b.s.length), sa = new Array(r).fill(1), sb = new Array(r).fill(1), i2;
  for (i2 = 0; i2 < a.s.length; i2++) sa[r - a.s.length + i2] = a.s[i2]; for (i2 = 0; i2 < b.s.length; i2++) sb[r - b.s.length + i2] = b.s[i2];
  var os = sa.map(function (v, i) { return Math.max(v, sb[i]); }), sta = bpStrides(sa), stb = bpStrides(sb), ost = bpStrides(os), out = new Float32Array(BP_N(os));
  for (var k = 0; k < out.length; k++) { var ia = 0, ib = 0, rem = k; for (var d = 0; d < r; d++) { var c = Math.floor(rem / ost[d]); rem -= c * ost[d]; if (sa[d] > 1) ia += c * sta[d]; if (sb[d] > 1) ib += c * stb[d]; } out[k] = f(a.d[ia], b.d[ib]); }
  return { s: os, d: out };
}
function bpReduce(x, axes, keep, f, init) {
  var r = x.s.length; axes = axes.map(function (a) { return a < 0 ? a + r : a; });
  var os = x.s.map(function (v, i) { return axes.indexOf(i) >= 0 ? 1 : v; }), ost = bpStrides(os), ist = bpStrides(x.s), out = new Float32Array(BP_N(os)).fill(init);
  for (var k = 0; k < x.d.length; k++) { var o = 0, rem = k; for (var d = 0; d < r; d++) { var c = Math.floor(rem / ist[d]); rem -= c * ist[d]; if (os[d] > 1) o += c * ost[d]; } out[o] = f(out[o], x.d[k]); }
  return { s: keep ? os : os.filter(function (v, i) { return axes.indexOf(i) < 0; }), d: out };
}
function bpWhere(c, a, b) {
  var ts = [c, a, b], r = Math.max(c.s.length, a.s.length, b.s.length), ps = ts.map(function (t) { var p = new Array(r).fill(1); for (var i = 0; i < t.s.length; i++) p[r - t.s.length + i] = t.s[i]; return p; });
  var os = ps[0].map(function (v, i) { return Math.max(v, ps[1][i], ps[2][i]); }), ost = bpStrides(os), sts = ps.map(bpStrides), out = new Float32Array(BP_N(os));
  for (var k = 0; k < out.length; k++) {
    var ix = [0, 0, 0], rem = k;
    for (var d = 0; d < r; d++) { var q = Math.floor(rem / ost[d]); rem -= q * ost[d]; for (var j = 0; j < 3; j++) if (ps[j][d] > 1) ix[j] += q * sts[j][d]; }
    out[k] = c.d[ix[0]] ? a.d[ix[1]] : b.d[ix[2]];
  }
  return { s: os, d: out };
}
BPNet.prototype.run = function (audio) { // audio: Float32Array(43844)
  var sp = this.sp, V = this._const().slice(), i;
  V[sp.in] = { s: [1, 43844, 1], d: audio };
  var nodes = sp.nodes, ints = function (id) { return V[id].ints; };
  for (i = 0; i < nodes.length; i++) {
    var nd = nodes[i], op = nd[0], inp = nd[1], at = nd[3], x = inp[0] >= 0 ? V[inp[0]] : null, y = null;
    switch (op) {
      case 'Conv': y = bpConv(x, V[inp[1]], inp[2] >= 0 ? V[inp[2]] : null, at); break;
      case 'Reshape': { var shp = ints(inp[1]).slice(), tot = x.d.length, neg = -1, known = 1; for (var q = 0; q < shp.length; q++) { if (shp[q] === 0) shp[q] = x.s[q]; if (shp[q] === -1) neg = q; else known *= shp[q]; } if (neg >= 0) shp[neg] = tot / known; y = { s: shp, d: x.d }; break; }
      case 'Transpose': y = bpTranspose(x, at.perm); break;
      case 'Pad': { var cv = inp[2] >= 0 && V[inp[2]] ? V[inp[2]].d[0] : 0; y = bpPad(x, ints(inp[1]), at.mode || 'constant'); if (cv !== 0 && at.mode !== 'reflect') throw new Error('Pad 常量非零未实现'); break; }
      case 'Slice': y = bpSlice(x, ints(inp[1]), ints(inp[2]), inp[3] >= 0 ? ints(inp[3]) : null); break;
      case 'Concat': y = bpConcat(inp.map(function (k) { return V[k]; }), at.axis); break;
      case 'Unsqueeze': { var ax = ints(inp[1]), s2 = x.s.slice(); ax.slice().sort(function (a, b) { return a - b; }).forEach(function (a) { if (a < 0) a += s2.length + 1; s2.splice(a, 0, 1); }); y = { s: s2, d: x.d }; break; }
      case 'Neg': y = { s: x.s, d: x.d.map(function (v) { return -v; }) }; break;
      case 'Sqrt': y = { s: x.s, d: x.d.map(Math.sqrt) }; break;
      case 'Log': y = { s: x.s, d: x.d.map(Math.log) }; break;
      case 'Relu': y = { s: x.s, d: x.d.map(function (v) { return v > 0 ? v : 0; }) }; break;
      case 'Sigmoid': y = { s: x.s, d: x.d.map(function (v) { return 1 / (1 + Math.exp(-v)); }) }; break;
      case 'Add': y = bpBin(x, V[inp[1]], function (a, b) { return a + b; }); break;
      case 'Sub': y = bpBin(x, V[inp[1]], function (a, b) { return a - b; }); break;
      case 'Mul': y = bpBin(x, V[inp[1]], function (a, b) { return a * b; }); break;
      case 'Div': y = bpBin(x, V[inp[1]], function (a, b) { return a / b; }); break;
      case 'Equal': y = bpBin(x, V[inp[1]], function (a, b) { return a === b ? 1 : 0; }); break;
      case 'Where': y = bpWhere(x, V[inp[1]], V[inp[2]]); break;
      case 'ReduceSum': y = bpReduce(x, inp[1] >= 0 && V[inp[1]] && V[inp[1]].ints ? ints(inp[1]) : at.axes, !!(at.keepdims === undefined ? 1 : at.keepdims), function (a, b) { return a + b; }, 0); break;
      case 'ReduceMin': y = bpReduce(x, at.axes, !!at.keepdims, Math.min, Infinity); break;
      case 'ReduceMax': y = bpReduce(x, at.axes, !!at.keepdims, Math.max, -Infinity); break;
      default: throw new Error('未实现的算子: ' + op);
    }
    V[nd[2]] = y;
  }
  return sp.out.map(function (k) { return V[k]; });
};


// ===== Basic Pitch 管线：分窗 / 拼接 / 音符生成（移植自官方 basic_pitch，Apache-2.0）=====
var BP = { SR: 22050, N: 43844, HOP: 256, OVERLAP_FRAMES: 30, FPS: 86, NF: 172, MIDI_OFF: 21, NB: 88 };
BP.OVERLAP = BP.OVERLAP_FRAMES * BP.HOP;               // 7680
BP.STRIDE = BP.N - BP.OVERLAP;                          // 36164
function bpWindowCount(len22k) { return Math.ceil((len22k + BP.OVERLAP / 2) / BP.STRIDE); }
// 第 w 个窗口的输入：前面补 3840 个零，末尾不足补零
function bpWindow(a, w, out, base) {
  var padded0 = BP.OVERLAP / 2, start = w * BP.STRIDE - padded0 - (base || 0), i;
  for (i = 0; i < BP.N; i++) { var j = start + i; out[i] = j >= 0 && j < a.length ? a[j] : 0; }
  return out;
}
// 把每个窗口的 [172][88] 输出裁掉两端各 15 帧后拼接，再裁到原音频长度对应的帧数
function bpFrameCount(len22k, windows) {
  return Math.min(Math.floor(len22k * (BP.FPS / BP.SR)), windows * (BP.NF - BP.OVERLAP_FRAMES));
}
function bpStoreWindow(out, w, part) {
  var start = BP.OVERLAP_FRAMES / 2 * BP.NB, width = (BP.NF - BP.OVERLAP_FRAMES) * BP.NB;
  var offset = w * width, n = Math.min(width, out.length - offset);
  if (n > 0) out.set(part.subarray(start, start+n), offset);
}
function bpUnwrap(parts, len22k) {
  var T = bpFrameCount(len22k, parts.length), out = new Float32Array(T * BP.NB);
  for (var w = 0; w < parts.length; w++) bpStoreWindow(out, w, parts[w]);
  return { d: out, T: T };
}
function bpFramesToTime(n) {
  var off = (BP.HOP / BP.SR) * (BP.NF - BP.N / BP.HOP) + 0.0018, t = new Float64Array(n);
  for (var i = 0; i < n; i++) t[i] = i * BP.HOP / BP.SR - off * Math.floor(i / BP.NF);
  return t;
}
function bpInferOnsets(on, fr, T) {
  var NB = BP.NB, fd = new Float32Array(T * NB), maxOn = 0, maxFd = 0, i;
  for (i = 0; i < on.length; i++) if (on[i] > maxOn) maxOn = on[i];
  for (var t = 0; t < T; t++) for (var f = 0; f < NB; f++) {
    var v = Infinity;
    for (var n = 1; n <= 2; n++) { var a = t - n >= 0 ? fr[(t - n) * NB + f] : 0, d = fr[t * NB + f] - a; if (d < v) v = d; }
    if (t < 2 || v < 0) v = 0; fd[t * NB + f] = v; if (v > maxFd) maxFd = v;
  }
  for (i = 0; i < fd.length; i++) { var s = maxFd > 0 ? maxOn * fd[i] / maxFd : 0; fd[i] = on[i] > s ? on[i] : s; }
  return fd;
}
// frames/onsets: Float32Array(T*88)。返回 [{s, e, midi, amp}]（s/e 为帧号）
function bpNotes(frames, onsets, T, o) {
  o = o || {}; var NB = BP.NB, onT = o.onset == null ? 0.5 : o.onset, frT = o.frame == null ? 0.3 : o.frame, minLen = o.minLen == null ? 11 : o.minLen, tol = o.energyTol || 11, melodia = o.melodia !== false;
  if (o.maxFreq || o.minFreq) { frames = Float32Array.from(frames); onsets = Float32Array.from(onsets); }
  function hz2idx(h) { return Math.round(12 * Math.log2(h / 440) + 69 - BP.MIDI_OFF); }
  if (o.maxFreq) { var mx = hz2idx(o.maxFreq); for (var t0 = 0; t0 < T; t0++) for (var f0 = Math.max(0, mx); f0 < NB; f0++) { onsets[t0 * NB + f0] = 0; frames[t0 * NB + f0] = 0; } }
  if (o.minFreq) { var mn = hz2idx(o.minFreq); for (var t1 = 0; t1 < T; t1++) for (var f1 = 0; f1 < Math.min(NB, mn); f1++) { onsets[t1 * NB + f1] = 0; frames[t1 * NB + f1] = 0; } }
  if (o.inferOnsets !== false) onsets = bpInferOnsets(onsets, frames, T);
  var rem = Float32Array.from(frames), ev = [], t, f, i, k;
  var ot = [], of = [];
  for (t = T - 2; t >= 1; t--) for (f = NB - 1; f >= 0; f--) { var v = onsets[t * NB + f]; if (v >= onT && v > onsets[(t - 1) * NB + f] && v > onsets[(t + 1) * NB + f]) { ot.push(t); of.push(f); } }
  function zero(a, b, f) { for (var q = a; q < b; q++) { rem[q * NB + f] = 0; if (f < NB - 1) rem[q * NB + f + 1] = 0; if (f > 0) rem[q * NB + f - 1] = 0; } }
  function mean(a, b, f) { var s = 0; for (var q = a; q < b; q++) s += frames[q * NB + f]; return s / (b - a); }
  for (var n = 0; n < ot.length; n++) {
    var st = ot[n], fi = of[n]; if (st >= T - 1) continue;
    i = st + 1; k = 0; while (i < T - 1 && k < tol) { if (rem[i * NB + fi] < frT) k++; else k = 0; i++; }
    i -= k; if (i - st <= minLen) continue;
    zero(st, i, fi); ev.push({ s: st, e: i, midi: fi + BP.MIDI_OFF, amp: mean(st, i, fi) });
  }
  if (melodia) {    var cand = []; for (i = 0; i < rem.length; i++) if (rem[i] > frT) cand.push(i);
    cand.sort(function (a, b) { return rem[b] - rem[a] || a - b; }); // 等价于反复取 argmax（能量只会被清零）
    for (var c = 0; c < cand.length; c++) {
      var idx = cand[c]; if (rem[idx] <= frT || rem[idx] !== frames[idx]) continue; // 已被清零（或被前面的音符清零）
      var im = Math.floor(idx / NB), fq = idx % NB; rem[idx] = 0;
      i = im + 1; k = 0; while (i < T - 1 && k < tol) { if (rem[i * NB + fq] < frT) k++; else k = 0; rem[i * NB + fq] = 0; if (fq < NB - 1) rem[i * NB + fq + 1] = 0; if (fq > 0) rem[i * NB + fq - 1] = 0; i++; }
      var iEnd = i - 1 - k;
      i = im - 1; k = 0; while (i > 0 && k < tol) { if (rem[i * NB + fq] < frT) k++; else k = 0; rem[i * NB + fq] = 0; if (fq < NB - 1) rem[i * NB + fq + 1] = 0; if (fq > 0) rem[i * NB + fq - 1] = 0; i--; }
      var iStart = i + 1 + k; if (iEnd - iStart <= minLen) continue;
      ev.push({ s: iStart, e: iEnd, midi: fq + BP.MIDI_OFF, amp: mean(iStart, iEnd, fq) });
    }
  }
  return ev;
}

// ---------- Basic Pitch 任务 ----------
var BPENG = null; // 当前引擎：{key, kind, run(win) -> [onset, note]}
function bpSimdOk() { // 探测浏览器是否支持 WASM SIMD（wasm-feature-detect 的标准探针）
  try { return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])); } catch (e) { return false; }
}
async function bpMakeWasm(bytes, w, kind) { // 实例化 C→WASM 推理模块（无外部导入）；权重从 JS 拷入其线性内存
  var r = await WebAssembly.instantiate(bytes, {}), e = r.instance.exports;
  if (e._initialize) e._initialize();
  var wf = new Float32Array(w);
  if (e.bp_nweights() !== wf.length || e.bp_input_n() !== BP.N) throw new Error('WASM 与权重不匹配');
  new Float32Array(e.memory.buffer, e.bp_weights(), wf.length).set(wf);
  var n0 = e.bp_output_n(0), n1 = e.bp_output_n(1);
  return { kind: kind, run: function (win) {
    new Float32Array(e.memory.buffer, e.bp_input(), BP.N).set(win); e.bp_run();
    return [new Float32Array(e.memory.buffer, e.bp_output(0), n0), new Float32Array(e.memory.buffer, e.bp_output(1), n1)]; // 0=onset 1=note（2=contour 未使用）
  } };
}
async function bpPrepare(net) { // 引擎优先级：WASM SIMD → WASM 标量 → 纯 JS 解释器；任何一步失败都回退到下一个
  if (BPENG && BPENG.key === net.key) return;
  var eng = null;
  if (typeof WebAssembly === 'object') {
    if (net.simd && bpSimdOk()) { try { eng = await bpMakeWasm(net.simd, net.w, 'WASM SIMD'); } catch (e) { eng = null; } }
    if (!eng && net.scalar) { try { eng = await bpMakeWasm(net.scalar, net.w, 'WASM'); } catch (e) { eng = null; } }
  }
  if (!eng) { var js = new BPNet(net.spec, net.w); eng = { kind: 'JS', run: function (win) { var r = js.run(win); return [r[0].d, r[1].d]; } }; }
  eng.key = net.key; BPENG = eng;
}
function bpwinTask(m) { // 对 [w0,w1) 窗口跑网络；audio 是覆盖这些窗口的 22050Hz 切片，base 为切片起点（相对原音频）
  var net = BPENG, win = new Float32Array(BP.N), notes = [], onsets = [], tr = [], t0 = performance.now();
  for (var w = m.w0; w < m.w1; w++) {
    bpWindow(m.audio, w, win, m.base);
    var r = net.run(win);
    if (m.grid) {
      // Copy the retained region before WASM reuses this output. Window ranges
      // are disjoint even when several threads write to the same frame grid.
      bpStoreWindow(m.grid.onsets, w, r[0]);
      bpStoreWindow(m.grid.notes, w, r[1]);
    } else {
      var on = r[0].slice(), nt = r[1].slice();
      onsets.push(on); notes.push(nt); tr.push(on.buffer, nt.buffer);
    }
    globalThis.postMessage?.({ id: m.id, type: 'progress', done: w - m.w0 + 1, total: m.w1 - m.w0, engine: net.kind });
  }
  return { res: { notes: notes, onsets: onsets, ms: performance.now() - t0, engine: net.kind }, tr: tr };
}
// Optional playable reduction, separate from raw transcription. It never adds pitches.
function reduceForPiano(seq) {
  var active = [[], []], last = [48, 72], output = [], changed = 0, i = 0;
  var notes = seq.map(function(n) { return Object.assign({}, n); })
    .sort(function(a, b) { return a.start-b.start || a.midi-b.midi; });
  while (i < notes.length) {
    var t = notes[i].start, end = i+1;
    // Rank slightly staggered chord attacks together without shifting their timing.
    // A later attack of the same key starts a new group, preserving repeats.
    var seen = new Set([notes[i].midi]);
    while (end < notes.length && notes[end].start-t <= .022) {
      var next = notes[end];
      if (next.start > t && seen.has(next.midi)) break;
      seen.add(next.midi); end++;
    }
    for (var j = 0; j < 2; j++) active[j] = active[j].filter(function(n) { return n.start+n.dur > t; });
    var group = notes.slice(i, end), low=group[0].midi, high=low;
    for (var g of group) { low=Math.min(low,g.midi); high=Math.max(high,g.midi); }
    group.sort(function(a,b) {
      var rank=function(n) {return n.midi===high ? 2 : n.midi===low ? 1 : 0;};
      return rank(b)-rank(a) || (b.vel||0)-(a.vel||0) || a.start-b.start || a.midi-b.midi;
    });
    for (var note of group) {
      if (active.some(function(side){return side.some(function(p){return p.start===note.start && p.midi===note.midi;});})) { changed++; continue; }
      if (!Number.isInteger(note.midi)||note.midi<21||note.midi>108) { changed++; continue; }
      for (var side of active) {
        for (var prev of side) if (prev.midi===note.midi && prev.start<note.start && prev.start+prev.dur>note.start) {
          prev.dur=note.start-prev.start;
        }
      }
      var best=-1, cost=Infinity;
      for (var hand=0; hand<2; hand++) {
        if (hand===0 && note.midi===high && high-low>12 && !active[1].length) continue;
        var overlaps=function(n){return n.start+n.dur>note.start && note.start+note.dur>n.start;};
        if (active[1-hand].some(function(n){
          return overlaps(n) && (hand===0 ? note.midi>=n.midi : note.midi<=n.midi);
        })) continue;
        var chord=active[hand].filter(overlaps);
        if(chord.length>=5 || chord.some(function(n){return n.midi===note.midi;})) continue;
        var min=note.midi,max=min;
        for (var n of chord) {min=Math.min(min,n.midi);max=Math.max(max,n.midi);}
        if(max-min>12) continue;
        var move=Math.abs(note.midi-last[hand])+Math.max(0,hand===0?note.midi-60:60-note.midi)*1.25;
        if(move<cost){best=hand;cost=move;}
      }
      if(best<0){changed++;continue;}
      note.hand=best===0?'left':'right';
      active[best].push(note);last[best]=note.midi;output.push(note);
    }
    i=end;
  }
  output.sort(function(a,b){return a.start-b.start || a.midi-b.midi;});
  return {seq:output, dropped:changed};
}
function bpnotesTask(m) { // 拼接各窗口输出 → 音符事件 → 页面使用的 {midi,start,dur,vel}
  var N = m.grid ? {d:m.grid.notes, T:m.grid.notes.length / BP.NB} : bpUnwrap(m.notes, m.len);
  var onsets = m.grid ? m.grid.onsets : bpUnwrap(m.onsets, m.len).d;
  var ev = bpNotes(N.d, onsets, N.T, m.opts), tm = bpFramesToTime(N.T), seq = [];
  for (var i = 0; i < ev.length; i++) {
    var st = Math.max(0, tm[ev[i].s]), en = tm[ev[i].e];
    seq.push({ midi: ev[i].midi, start: st, dur: Math.max(0.04, en - st), vel: clamp(ev[i].amp, 0.06, 1) });
  }
  seq.sort(function (a, b) { return a.start - b.start || a.midi - b.midi; });
  var piano = m.playable ? reduceForPiano(seq) : {seq:seq,dropped:0};
  return { res: { seq:piano.seq, rawCount:seq.length, dropped:piano.dropped, frames:N.T }, tr: [] };
}

var TASKS = { bpwin: bpwinTask, bpnotes: bpnotesTask, prep: prepTask, pitch: pitchTask, post: postTask, chord: chordTask, wav: wavTask, mp3: mp3Task, bench: benchTask };
if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessageerror = function () { throw new Error('Worker 无法读取任务数据'); };
  self.onmessage = async function (e) {
    var m = e.data;
    try { if (m.net) await bpPrepare(m.net); var r = TASKS[m.type](m); postMessage({ id: m.id, type: 'done', result: r.res }, r.tr); }
    catch (err) { postMessage({ id: m.id, type: 'error', error: String(err && err.message || err) }); }
  };
}
if (typeof module !== 'undefined') module.exports = { bpPrepare, bpWindowCount, bpFrameCount, bpBins: BP.NB, reduceForPiano, yin: yin, hps: hps, fft: fft, resample: resample, TASKS: TASKS, chordScore: chordScore, medianI16: medianI16, POP: POP, CH_MASK: CH_MASK };
