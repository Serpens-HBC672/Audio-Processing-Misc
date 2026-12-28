import { audioHost, ensureGestureUnlocked } from './host.js';
import { session } from '../session.js';
import { $ } from '../ui/common.js';

// SimpleWave：WaveSurfer 的子集（页面只用 create / load / on('interaction') / destroy）。
// 峰值图 + 播放进度（跟随 #audioOriginal）+ 点击跳转；高分屏清晰；窗口缩放自动重绘。
class SimpleWave {
  static create(o) { return new SimpleWave(o); }
  constructor(o) {
    this.el = typeof o.container === 'string' ? document.querySelector(o.container) : o.container;
    this.h = o.height || 140; this.wc = o.waveColor || 'rgba(79,209,176,.45)'; this.pc = o.progressColor || 'rgba(79,209,176,1)'; this.cc = o.cursorColor || '#fff';
    this.peaks = null; this.cb = {}; this.a = null;
    this.cv = document.createElement('canvas'); this.cv.style.cssText = 'width:100%;height:' + this.h + 'px;display:block;cursor:pointer;touch-action:pan-y';
    this.el.innerHTML = ''; this.el.appendChild(this.cv);
    this._d = () => this.draw(); this._ev = ['timeupdate', 'seeked', 'loadedmetadata', 'durationchange'];
    this.bindAudio(document.getElementById('audioOriginal'));
    window.addEventListener('resize', this._d);
    this.cv.addEventListener('click', (ev) => {
      const r = this.cv.getBoundingClientRect(), f = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
      if (this.a && isFinite(this.a.duration)) this.a.currentTime = f * this.a.duration;
      (this.cb.interaction || []).forEach(fn => { try { fn(); } catch (e) {} }); this.draw();
    });
  }
  bindAudio(audio) {
    if (this.a) this._ev.forEach(e => this.a.removeEventListener(e, this._d));
    this.a = audio;
    if (audio) this._ev.forEach(e => audio.addEventListener(e, this._d));
  }
  on(ev, fn) { (this.cb[ev] = this.cb[ev] || []).push(fn); }
  setDecodedBuffer(buf) {
    const N=1600,pk=new Float32Array(N),len=buf.length,chs=buf.numberOfChannels;
    const step = Math.max(1, Math.floor(len / N / 48));
    for (let c = 0; c < chs; c++) { const d = buf.getChannelData(c); for (let i = 0; i < N; i++) { const s = Math.floor(i * len / N), e = Math.min(len, Math.floor((i + 1) * len / N)); let m = pk[i]; for (let j = s; j < e; j += step) { const v = d[j] < 0 ? -d[j] : d[j]; if (v > m) m = v; } pk[i] = m; } }
    let mx = 0; for (let i = 0; i < N; i++) if (pk[i] > mx) mx = pk[i];
    if (mx > 0) for (let i = 0; i < N; i++) pk[i] /= mx; // normalize
    this.peaks = pk; this.draw();
  }
  draw() {
    const cv = this.cv, w = cv.clientWidth, h = this.h; if (!w) return;
    const dpr = Math.min(2.5, window.devicePixelRatio || 1), W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
    c.fillStyle = 'rgba(255,255,255,.06)'; c.fillRect(0, h / 2, w, 1);
    if (!this.peaks) return;
    const a = this.a, prog = a && isFinite(a.duration) && a.duration > 0 ? a.currentTime / a.duration : 0, N = this.peaks.length;
    for (let x = 0; x < w; x += 2) { const p = this.peaks[Math.min(N - 1, (x / w * N) | 0)], hh = Math.max(1, p * h * 0.46); c.fillStyle = x / w < prog ? this.pc : this.wc; c.fillRect(x, h / 2 - hh, 1.4, hh * 2); }
    if (prog > 0) { c.fillStyle = this.cc; c.fillRect(prog * w, 0, 1.5, h); }
  }
  destroy() { if (this.a) this._ev.forEach(e => this.a.removeEventListener(e, this._d)); window.removeEventListener('resize', this._d); this.el.innerHTML = ''; }
}

const WaveSurfer = SimpleWave;   // 兼容原代码里的 WaveSurfer.create(...)

// WaveSurfer instance


function initWaveSurfer() {
  if (session.wavesurfer || !WaveSurfer) return;
  session.wavesurfer = WaveSurfer.create({
    container: '#waveform',
    height: 140,
    waveColor: 'rgba(138,157,255,0.45)',
    progressColor: 'rgba(159,178,255,1)',
    cursorColor: 'rgba(255,255,255,0.7)',
    barWidth: 0,
    normalize: true,
  });
  session.wavesurfer.on('interaction', async () => { await ensureGestureUnlocked(); });
}

// Spectrum drawing
// 旧版：只要启动就每帧无条件重绘（静音、画布被切到别的标签页、页面被隐藏时也画），分析期间持续占用
// 光栅化/GPU 线程，在低核数设备上能把 Worker 的 CPU 抢走近 90%。现改为：不可见只低频轮询、静音只画一次空帧、有信号时限 30fps。
let specRaf = 0, specTimer = 0;
function startSpectrum() {
  cancelAnimationFrame(specRaf); clearTimeout(specTimer);
  const cvs = $('spectrumCanvas');
  const ctx2d = cvs.getContext('2d');
  const analyser = audioHost.analyser;
  if (!analyser) return;
  const buf = new Uint8Array(analyser.frequencyBinCount);
  let blankDrawn = false, last = 0;
  const later = (ms) => { specTimer = setTimeout(() => { specRaf = requestAnimationFrame(draw); }, ms); };
  const blank = () => { ctx2d.clearRect(0, 0, cvs.width, cvs.height); ctx2d.fillStyle = 'rgba(2,6,23,0.6)'; ctx2d.fillRect(0, 0, cvs.width, cvs.height); };

  const draw = (ts) => {
    const panel = cvs.closest('[role=tabpanel]');
    if (document.hidden || cvs.offsetWidth === 0 || (panel && panel.classList.contains('tab-off'))) { blankDrawn = false; later(300); return; } // 不可见：不画
    analyser.getByteFrequencyData(buf);
    let any = 0; for (let i = 0; i < buf.length; i++) any |= buf[i];
    if (!any) { if (!blankDrawn) { blank(); blankDrawn = true; } later(200); return; } // 静音：只画一次空帧
    blankDrawn = false;
    const now = ts || performance.now();
    if (now - last < 33) { specRaf = requestAnimationFrame(draw); return; } // 有信号：最多 30fps
    last = now;
    specRaf = requestAnimationFrame(draw);
    blank();
    const w = cvs.width;
    const h = cvs.height;
    const n = buf.length;
    const step = Math.max(1, Math.floor(n / w));
    ctx2d.fillStyle = 'rgba(142,157,255,0.9)';
    for (let x=0; x<w; x++) {
      const i = x * step;
      const v = buf[i] / 255;
      const bh = Math.max(1, v * h);
      ctx2d.fillRect(x, h - bh, 1, bh);
    }
  };
  draw();
}

function stopSpectrum() {
  cancelAnimationFrame(specRaf); clearTimeout(specTimer);
  specRaf = 0; specTimer = 0;
}

// iOS gesture unlock flow

export { initWaveSurfer, startSpectrum, stopSpectrum };
