import { $, setStatus } from '../ui/common.js';

// ---------- Presets ----------
const PRESET_KEY = 'piano_fft_presets_v2';

function loadPresets() {
  try {
    const raw = localStorage.getItem(PRESET_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

function savePresets(obj) {
  try {
    localStorage.setItem(PRESET_KEY, JSON.stringify(obj));
    return true;
  } catch {
    setStatus('无法保存预设，请检查浏览器的存储权限和剩余空间。', 0);
    return false;
  }
}

function refreshPresetSelect() {
  const presets = loadPresets();
  const sel = $('selPreset');
  sel.innerHTML = '';
  const names = Object.keys(presets).sort();
  const builtins = [
    ['默认（均衡）', 'builtin_default'],
    ['更快（FFT+大Hop）', 'builtin_fast'],
    ['更准（YIN+更高采样率）', 'builtin_accurate'],
  ];

  for (const [label, value] of builtins) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    sel.appendChild(opt);
  }

  if (names.length) {
    const sep = document.createElement('option');
    sep.disabled = true;
    sep.textContent = '—— 自定义 ——';
    sel.appendChild(sep);
  }

  for (const n of names) {
    const opt = document.createElement('option');
    opt.value = n;
    opt.textContent = n;
    sel.appendChild(opt);
  }
}

function applyBuiltinPreset(key) {
  const p = getParamsFromUI();
  if (key === 'builtin_default') {
    setParamsToUI({
      ...p,
      algo: 'bp',
      targetSr: 11025,
      frameSize: 2048,
      hopSize: 1024,
      minFreq: 55,
      maxFreq: 1500,
      thrRel: 0.18,
      smoothWin: 3,
      yinThreshold: 0.12,
      chordEnabled: true,
      chordFftSize: 2048,
      chordPeaks: 6,
      chordConfidence: 0.55,
      maxSec: 180,
    });
  } else if (key === 'builtin_fast') {
    setParamsToUI({
      ...p,
      algo: 'fft',
      targetSr: 8000,
      frameSize: 1024,
      hopSize: 2048,
      minFreq: 80,
      maxFreq: 1400,
      thrRel: 0.25,
      smoothWin: 3,
      yinThreshold: 0.12,
      chordEnabled: true,
      chordFftSize: 1024,
      chordPeaks: 5,
      chordConfidence: 0.6,
      maxSec: 180,
    });
  } else if (key === 'builtin_accurate') {
    setParamsToUI({
      ...p,
      algo: 'yin',
      targetSr: 16000,
      frameSize: 4096,
      hopSize: 1024,
      minFreq: 40,
      maxFreq: 1800,
      thrRel: 0.18,
      smoothWin: 5,
      yinThreshold: 0.10,
      chordEnabled: true,
      chordFftSize: 4096,
      chordPeaks: 8,
      chordConfidence: 0.5,
      maxSec: 180,
    });
  }
}

// ---------- Params helpers ----------
function getParamsFromUI() {
  return {
    algo: $('selPitchAlgo').value,
    targetSr: Number($('selTargetSr').value),
    frameSize: Number($('selFrame').value),
    hopSize: Number($('selHop').value),
    minFreq: Number($('minFreq').value),
    maxFreq: Number($('maxFreq').value),
    thrRel: Number($('thr').value),
    smoothWin: Number($('smooth').value),
    yinThreshold: Number($('yinThreshold').value),
    maxSec: Number($('maxSec').value),
    chordEnabled: $('chkChord').checked,
    chordFftSize: Number($('selChordFft').value),
    chordPeaks: Number($('chordPeaks').value),
    chordConfidence: Number($('chordConfidence').value),
    pianoPlayable: !!$('pianoPlayable')?.checked,
    bpOnset: Number($('bpOnset')?.value ?? 0.5), bpFrame: Number($('bpFrame')?.value ?? 0.3), bpMinLenMs: Number($('bpMinLen')?.value ?? 127.7),
  };
}

function setParamsToUI(p) {
  if (!p) return;
  $('selPitchAlgo').value = p.algo ?? $('selPitchAlgo').value;
  $('selTargetSr').value = String(p.targetSr ?? Number($('selTargetSr').value));
  $('selFrame').value = String(p.frameSize ?? Number($('selFrame').value));
  $('selHop').value = String(p.hopSize ?? Number($('selHop').value));
  $('minFreq').value = String(p.minFreq ?? Number($('minFreq').value));
  $('maxFreq').value = String(p.maxFreq ?? Number($('maxFreq').value));
  $('thr').value = String(p.thrRel ?? Number($('thr').value));
  $('thrLabel').textContent = Number($('thr').value).toFixed(2);
  $('smooth').value = String(p.smoothWin ?? Number($('smooth').value));
  $('smoothLabel').textContent = String($('smooth').value);
  $('yinThreshold').value = String(p.yinThreshold ?? Number($('yinThreshold').value));
  $('maxSec').value = String(p.maxSec ?? Number($('maxSec').value));

  if (p.pianoPlayable != null && $('pianoPlayable')) $('pianoPlayable').checked = !!p.pianoPlayable;
  $('chkChord').checked = !!p.chordEnabled;
  $('selChordFft').value = String(p.chordFftSize ?? Number($('selChordFft').value));
  $('chordPeaks').value = String(p.chordPeaks ?? Number($('chordPeaks').value));
  $('chordConfidence').value = String(p.chordConfidence ?? Number($('chordConfidence').value));
  if ($('bpOnset')) {
    $('bpOnset').value = String(p.bpOnset ?? $('bpOnset').value); $('bpOnsetLabel').textContent = Number($('bpOnset').value).toFixed(2);
    $('bpFrame').value = String(p.bpFrame ?? $('bpFrame').value); $('bpFrameLabel').textContent = Number($('bpFrame').value).toFixed(2);
    $('bpMinLen').value = String(p.bpMinLenMs ?? $('bpMinLen').value);
  }
  $('selPitchAlgo').dispatchEvent(new Event('change')); // 让界面按算法显示/隐藏对应参数
}

export { applyBuiltinPreset, getParamsFromUI, loadPresets, refreshPresetSelect, savePresets, setParamsToUI };
