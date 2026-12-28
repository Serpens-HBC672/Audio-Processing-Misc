import { stopSpectrum } from './waveform.js';
import { panic } from '../piano/keyboard.js';
import { session } from '../session.js';
import { $ } from '../ui/common.js';

// ---------- Audio Lifecycle (fix leaks + iOS gesture) ----------
class AudioHost {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.limiter = null;
    this.mediaSource = null;
    this.mediaEl = null;
    this.analyser = null;
    this.isReady = false;
    this.activeVoices = new Set();
    this.samplePiano = null;
    this.synthPiano = null;
    this._disposed = false;
  }

  ensure() {
    if (this._disposed) return null;
    if (this.ctx) return this.ctx;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error('当前环境不支持 Web Audio（AudioContext），无法解码音轨或播放声音。仍可导入 MIDI、查看琴谱并导出。');
    this.ctx = new Ctx({ latencyHint: 'interactive' });
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.95;
    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -12;
    this.limiter.knee.value = 18;
    this.limiter.ratio.value = 8;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.18;
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;

    // chain: master -> limiter -> analyser -> destination
    this.master.connect(this.limiter);
    this.limiter.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);

    this.isReady = this.ctx.state === 'running';
    return this.ctx;
  }

  async unlockByGesture() {
    const ctx = this.ensure();
    if (!ctx || ctx.state === 'closed') return false;
    if (ctx.state !== 'running') {
      try { await ctx.resume(); } catch (e) {}
    }
    if (this._disposed || this.ctx !== ctx) return false;
    this.isReady = ctx.state === 'running';
    return this.isReady;
  }

  attachMediaElementForSpectrum(audioEl) {
    this.ensure();
    if (!this.ctx || !this.analyser) return;

    // Safari/iOS: MediaElementSource is one-per-element. If element changes, recreate.
    if (this.mediaSource && this.mediaEl === audioEl) return;

    // detach old
    if (this.mediaSource) {
      try { this.mediaSource.disconnect(); } catch (e) {}
      this.mediaSource = null;
      this.mediaEl = null;
    }

    try {
      this.mediaSource = this.ctx.createMediaElementSource(audioEl);
      this.mediaEl = audioEl;
      this.mediaSource.connect(this.master);
    } catch (e) {
      this.mediaSource = null;
      this.mediaEl = null;
    }
  }

  disconnectVoice(voice) {
    voice.src.onended = null;
    for (const node of [voice.src, voice.hammer, voice.filter, voice.gain]) {
      try { node?.disconnect(); } catch (e) {}
    }
    this.activeVoices.delete(voice);
  }

  track(voice) {
    this.activeVoices.add(voice);
    voice.src.onended = () => this.disconnectVoice(voice);
  }

  release(voice, seconds) {
    if (!this.activeVoices.has(voice)) return;
    const now = this.ctx?.currentTime ?? 0;
    let immediate = seconds <= 0 || voice.when > now || this.ctx?.state !== 'running';
    if (!immediate) {
      try {
        const level = voice.gain.gain;
        const current = level.value;
        // Exponential ramps need a strictly positive starting value.
        const positive = Number.isFinite(current) && current > 0;
        if (positive && level.cancelAndHoldAtTime) level.cancelAndHoldAtTime(now);
        else {
          level.cancelScheduledValues(now);
          level.setValueAtTime(positive ? current : .00001, now);
        }
        level.exponentialRampToValueAtTime(.00001, now + seconds);
      } catch (e) {
        // A failed envelope must not leave a held sample playing indefinitely.
        immediate = true;
      }
    }
    voice.stopAt = Math.min(voice.stopAt, immediate ? now : now + seconds + .01);
    try { voice.src.stop(voice.stopAt); } catch (e) { immediate = true; }
    if (immediate) {
      try { voice.hammer?.stop(now); } catch (e) {}
      this.disconnectVoice(voice);
    }
    // For a fade, keep the graph intact until the audio clock fires onended.
  }

  stopAllVoices(immediate=false, sequenceOnly=false) {
    for (const voice of this.activeVoices) {
      if (!sequenceOnly || !voice.interactive) this.release(voice, immediate ? 0 : .08);
    }
  }

  async dispose({ exiting = false } = {}) {
    if (this._disposed) return;
    this._disposed = true;
    panic();
    stopSpectrum();
    // MediaElementAudioSourceNode cannot be bound to a second AudioContext.
    // Keep the original object URL and wave peaks but release the bound element.
    const old = this.mediaEl;
    if (!exiting && old && old === $('audioOriginal')) {
      old.pause();
      const fresh = old.cloneNode(true);
      fresh.volume = old.volume;
      fresh.muted = old.muted;
      fresh.playbackRate = old.playbackRate;
      const position = old.currentTime;
      if (position > 0) fresh.addEventListener('loadedmetadata', () => {
        fresh.currentTime = position;
      }, { once: true });
      old.replaceWith(fresh);
      session.wavesurfer?.bindAudio(fresh);
      old.removeAttribute('src');
      old.load();
    }
    this.mediaEl = null;

    // disconnect graph
    try { this.mediaSource?.disconnect(); } catch (e) {}
    try { this.master?.disconnect(); } catch (e) {}
    try { this.limiter?.disconnect(); } catch (e) {}
    try { this.analyser?.disconnect(); } catch (e) {}

    this.mediaSource = null;
    this.master = null;
    this.limiter = null;
    this.analyser = null;

    // clear samples
    if (this.samplePiano) {
      try { this.samplePiano.dispose(); } catch (e) {}
    }
    this.samplePiano = null;
    this.synthPiano = null;

    // close ctx
    try {
      if (this.ctx && this.ctx.state !== 'closed') await this.ctx.close();
    } catch (e) {}
    this.ctx = null;
    this.isReady = false;
    this._disposed = false; // allow re-create
  }
}

const audioHost = new AudioHost();

async function ensureGestureUnlocked() {
  if (audioHost._disposed) return false;
  if (audioHost.isReady && audioHost.ctx?.state === 'running') return true;
  if (!await audioHost.unlockByGesture()) return false;
  if (audioHost.isReady && audioHost.ctx?.state === 'running') {
    $('gestureGate').classList.remove('show');

    // probe: ensure audio graph is actually live (helps some iOS/Safari edge cases)
    try {
      const ctx = audioHost.ctx;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      g.gain.value = 0.00008; // very quiet
      osc.frequency.value = 440;
      osc.connect(g);
      g.connect(audioHost.master);
      const t = ctx.currentTime;
      osc.start(t);
      osc.stop(t + 0.02);
      setTimeout(() => {
        try { osc.disconnect(); g.disconnect(); } catch (e) {}
      }, 50);
    } catch (e) {}

    return true;
  }
  return false;
}

function showGestureGate() {
  // Show only on iOS / Safari-like or if context suspended
  $('gestureGate').classList.add('show');
}

export { AudioHost, audioHost, ensureGestureUnlocked, showGestureGate };
