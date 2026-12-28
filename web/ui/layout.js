// ===== UI v3 布局层：只做 DOM 移动与外观，原有 id 与事件绑定保持不变；每步独立 try，失败不影响页面 =====
(function () {
  var $ = function (i) { return document.getElementById(i); };
  var MutationObserver = window.MutationObserver || function () { this.observe = function () { }; }; // 极旧环境缺少 MutationObserver 时降级为无操作
  function el(t, c, h) { var e = document.createElement(t); if (c) e.className = c; if (h != null) e.innerHTML = h; return e; }
  function step(fn) { try { fn(); } catch (e) { console.warn('[UI 布局]', e); } }
  var panels = [], show = function () {};

  // 1) 顶栏：把状态文字与进度条放进吸顶栏
  step(function () {
    var top = document.querySelector('header'); top.id = 'topbar';
    var st = el('div', 'top-status'), meter = $('progress').parentElement;
    var count = el('output', '', '当前 0 音'); count.id = 'currentNoteCount'; count.setAttribute('aria-live', 'off');
    meter.classList.add('top-meter'); st.append(count, $('status'), meter); top.appendChild(st);
  });

  // 2) 导入区：一个拖放区 + 原生 <label for> 回退；两个 <input> 移入其中（不依赖任何脚本也能选文件）
  step(function () {
    var fileCard = $('importCard'), step1 = el('div', 'step');
    step1.innerHTML = '<h2 class="step-h"><span class="stepno">1</span>导入</h2>' +
      '<div id="dropzone" class="dropzone"><div class="dz-title">拖入歌曲、带音轨的视频或 MIDI</div>' +
      '<div class="dz-sub">MP3、WAV、FLAC、Ogg，或带可解码音轨的 MP4/M4A、WebM。文件在本机读取，上限 200 MiB；MIDI 直接载入。混音识别后需要校对，暂不支持整首歌自动改编。</div>' +
      '<div class="dz-actions"><button type="button" id="pickMedia" class="btn-solid">选择音频或视频</button><button type="button" id="pickMidi" class="btn-line">选择 MIDI</button></div>' +
      '<div id="dzMsg" class="dz-sub" role="status" style="margin:10px 0 0"></div></div>' +
      '<details id="fileAdvanced" class="adv"><summary>解码、试听与 MIDI 轨道</summary></details>';
    var dz = step1.querySelector('#dropzone'), box = el('span', 'sr-only-in');
    box.appendChild($('fileInput')); box.appendChild($('midiInput')); dz.appendChild(box);
    step1.querySelector('details').appendChild(fileCard);
    var side = $('sidebar'); side.insertBefore(step1, side.children[0]);
    // 隐藏旧的卡片标题里的编号（1) 1b)）
    [].forEach.call(fileCard.querySelectorAll('.text-sm.font-medium'), function (d) { d.textContent = d.textContent.replace(/^1b?\)\s*/, ''); });

    function msg(t) { $('dzMsg').textContent = t || ''; }
    var pickSerial = 0;
    function ready(inp) {
      inp.addEventListener('change', function () {
        const serial = ++pickSerial;
        msg('');
        if (!window.__appReady && inp.files?.length) {
          window.__flushPicks = function () {
            if (serial === pickSerial) inp.dispatchEvent(new Event('change', { bubbles:true }));
          };
        }
      });
    }
    for (const [pick, input] of [['pickMedia','fileInput'],['pickMidi','midiInput']]) {
      $(pick).addEventListener('click', () => $(input).click());
      $(input).tabIndex = -1;
      $(input).setAttribute('aria-label', $(pick).textContent);
    }
    ready($('fileInput')); ready($('midiInput'));
    function deliver(file) {
      const serial = ++pickSerial;
      window.pianoFileKind(file).then(function (kind) {
        if(serial!==pickSerial) return;
        var inp = $(kind === 'midi' ? 'midiInput' : 'fileInput');
        try { var dt = new DataTransfer(); dt.items.add(file); inp.files = dt.files; }
        catch (e) { msg('此浏览器不支持拖放，请点“选择音频 / 选择 MIDI”'); return; }
        msg(''); inp.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    ['dragenter', 'dragover'].forEach(function (ev) { document.addEventListener(ev, function (e) { if (e.dataTransfer && [].indexOf.call(e.dataTransfer.types || [], 'Files') >= 0) { e.preventDefault(); dz.classList.add('dz-on'); } }); });
    ['dragleave', 'drop'].forEach(function (ev) { document.addEventListener(ev, function (e) { if (ev === 'drop' || e.target === document.documentElement || !e.relatedTarget) dz.classList.remove('dz-on'); }); });
    document.addEventListener('drop', function (e) { var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) { e.preventDefault(); deliver(f); } });
    // 载入 MIDI 后需要选轨道：自动展开
    new MutationObserver(function () { if (!$('selMidiTrack').disabled) $('fileAdvanced').open = true; }).observe($('selMidiTrack'), { attributes: true, attributeFilter: ['disabled'] });
  });

  // 3) 分析区：基础参数 + 主按钮；高级参数折叠；操作改名
  step(function () {
    var algo = $('pitchCard'), act = $('analysisCard');
    algo.firstElementChild.innerHTML = '<span class="step-h" style="margin:0"><span class="stepno">2</span>转写录音</span>'; algo.firstElementChild.className = '';
    var adv = el('details', 'adv', '<summary>高级参数（采样率、帧长、频率范围…）</summary><div class="adv-body"></div>'), body = adv.lastChild;
    ['selTargetSr', 'selFrame', 'selHop', 'minFreq', 'maxFreq', 'yinThreshold', 'maxSec'].forEach(function (id) { var l = $(id) && $(id).closest('label'); if (l) body.appendChild(l); });
    algo.appendChild(adv);
    var playable = el('label','text-sm flex items-center gap-2 py-2','<input type="checkbox" id="pianoPlayable"> 两手简化（仅 Basic Pitch）');
    playable.classList.add('bp-only'); algo.appendChild(playable);
    var opt = el('div',''); opt.id='transcriptionOptions';
    for(const child of Array.from(algo.children).slice(1)) if(child.id!=='studioBox')opt.appendChild(child);
    algo.append($('studioBox'),opt);
    act.appendChild($('moviePanel'));
    var b = $('btnAnalyze'); b.textContent = '分析音符'; b.className = 'primary-wide bg-indigo-600 disabled:opacity-50'; algo.appendChild(b);
    var cancel = el('button','btn-line w-full mt-2','取消分析'); cancel.id='cancelAnalysis';
    cancel.type='button'; cancel.disabled=true; algo.appendChild(cancel);
    var rm = $('renderMeta'); if (rm) { rm.parentElement.style.display = 'block'; rm.style.cssText = 'display:block;margin:2px 0 6px 28px'; } // 统计文字另起一行，避免把标题挤成两行
    $('btnStopPlayback').classList.add('col-span-2');
    var h = act.querySelector('.text-sm.font-medium'); if (h) h.innerHTML = '<span class="step-h" style="margin:0"><span class="stepno">3</span>播放与导出</span>';
    $('selPitchAlgo').closest('label').classList.add('col-span-2'); // 下拉框占满一行，避免文字被截断
    // Basic Pitch 专属参数；并按所选算法显示/隐藏不相关的参数
    var algoSel = $('selPitchAlgo'), algoLabel = algoSel.closest('label'), sl = 'class="mt-1 w-full accent-indigo-500"';
    var bpBox = el('div', 'bp-only col-span-2', '<div class="dz-sub" style="margin:2px 0 8px;color:var(--faint);text-align:left">神经网络（Spotify Basic Pitch），支持和弦与多声部；比 YIN 慢，已用多线程并行。</div>' +
      '<label class="block"><div class="flex items-center justify-between text-xs text-slate-300"><span>起音灵敏度（越低越敏感）</span><span id="bpOnsetLabel">0.50</span></div><input id="bpOnset" type="range" min="0.2" max="0.9" step="0.05" value="0.5" ' + sl + '></label>' +
      '<label class="block" style="margin-top:8px"><div class="flex items-center justify-between text-xs text-slate-300"><span>持续灵敏度（越低音符越长）</span><span id="bpFrameLabel">0.30</span></div><input id="bpFrame" type="range" min="0.1" max="0.6" step="0.05" value="0.3" ' + sl + '></label>');
    algoLabel.parentElement.insertBefore(bpBox, algoLabel.nextSibling);
    ['bpOnset', 'bpFrame'].forEach(function (id) { $(id).addEventListener('input', function () { $(id + 'Label').textContent = (+$(id).value).toFixed(2); }); });
    var bpAdv = el('label', 'block bp-only', '<div class="text-xs text-slate-300">最短音符（毫秒）</div><input id="bpMinLen" type="number" min="0" max="1000" step="10" value="128" class="mt-1 w-full rounded-lg bg-slate-900 border border-white/10 px-2 py-2">');
    function syncAlgo() {
      var isBp = algoSel.value === 'bp';
      [].forEach.call(document.querySelectorAll('.bp-only'), function (e) { e.style.display = isBp ? '' : 'none'; });
      ['thr', 'smooth', 'yinThreshold', 'selTargetSr', 'selFrame', 'selHop', 'minFreq', 'maxFreq'].forEach(function (id) { var l = $(id) && $(id).closest('label'); if (l) l.style.display = isBp ? 'none' : ''; });
    }
    algoSel.addEventListener('change', syncAlgo);
    adv.querySelector('.adv-body').appendChild(bpAdv); syncAlgo(); // bpAdv 在此处才定义，须在它之后使用
    var side = $('sidebar'), step1 = side.querySelector('.step');
    side.querySelector('.space-y-3').insertBefore(algo, side.querySelector('.space-y-3').firstChild);
    side.querySelector('.space-y-3').insertBefore(act, algo.nextSibling);
    var more = el('details', 'adv', '<summary>和弦识别与参数预设</summary><div class="space-y-3" style="margin-top:8px"></div>'), mb = more.lastChild;
    [$('chordCard'), $('presetCard')].forEach(function (c) { if (c) mb.appendChild(c); });
    side.querySelector('.space-y-3').appendChild(more);
    side.insertBefore(side.querySelector('.space-y-3'), step1.nextSibling);
    var hdRow = side.querySelector(':scope > .flex'), hint = side.querySelector(':scope > .mt-2'); // 旧的“参数面板 + 撤销/重做”行与说明
    if (hdRow) { if (hdRow.firstElementChild && hdRow.firstElementChild.tagName === 'H2') hdRow.removeChild(hdRow.firstElementChild); hdRow.style.cssText = ''; document.getElementById('topbar').appendChild(hdRow); } // 撤销/重做放进顶栏：它们是全局操作
    if (hint) { hint.style.marginTop = '8px'; algo.insertBefore(hint, b.nextSibling); }
  });

  // 4) 工作区标签页
  step(function () {
    var s1 = $('waveWrap').closest('section'), s2 = $('timelineCanvas').closest('section'), s3 = $('btnScoreRender').closest('section'), s4 = $('btnCopyJson').closest('section');
    s1.firstElementChild.style.display = 'none'; // 标签已说明内容；同时去掉旧的开发日志式副标题
    s1.classList.add('p-wave'); s1.children[1].style.cssText = 'grid-template-columns:1fr;margin-top:0';
    var oldT = s1.querySelector('.text-sm.font-medium'); if (oldT) oldT.style.display = 'none';
    var hint = el('div', 'empty-hint', '导入音频后，这里显示波形与频谱'); $('waveWrap').appendChild(hint);
    new MutationObserver(function () { hint.style.display = $('fileMeta').dataset.state === 'loaded' ? 'none' : ''; }).observe($('fileMeta'), { attributes: true, attributeFilter: ['data-state'] });
    var defs = [['波形 / 频谱', s1], ['时间轴', s2], ['琴谱', s3], ['结果', s4]], bar = el('div', 'tabbar'); bar.setAttribute('role', 'tablist'); bar.setAttribute('aria-label','转谱工作区');
    defs.forEach(function (d, i) { var b = el('button', 'tab', d[0] + '<small>' + (i + 1) + '</small>'); b.type = 'button'; b.setAttribute('role', 'tab'); b.id='work-tab-'+i; b.setAttribute('aria-controls','work-panel-'+i); b.onclick = function () { show(i); }; bar.appendChild(b); d[1].setAttribute('role', 'tabpanel'); d[1].id='work-panel-'+i; d[1].setAttribute('aria-labelledby',b.id); panels.push(d[1]); });
    bar.addEventListener('keydown', function (e) { var k = e.key, i = [].indexOf.call(bar.children, document.activeElement); if (['ArrowRight','ArrowLeft','Home','End'].includes(k)) { i = k==='Home'?0:k==='End'?bar.children.length-1:(i + (k === 'ArrowRight' ? 1 : bar.children.length - 1)) % bar.children.length; show(i); bar.children[i].focus(); e.preventDefault(); } });
    show = function (i) { panels.forEach(function (p, j) { p.classList.toggle('tab-off', j !== i); bar.children[j].classList.toggle('on', j === i); bar.children[j].setAttribute('aria-selected', j === i); bar.children[j].tabIndex = j === i ? 0 : -1; }); try { window.dispatchEvent(new Event('resize')); } catch (e) { } };
    var col = s1.parentElement; col.classList.add('tabcol'); col.insertBefore(bar, col.firstChild); show(0);
    // Only a successful, current action may switch tabs. A canceled action must
    // not fire when some later operation happens to enable the same button.
    document.addEventListener('transcription-ready', function ({detail}) {
      show(detail === 'midi' ? 2 : 1);
      if (window.innerWidth < 1024) bar.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
    });
    $('btnDecode').addEventListener('click', function () { show(0); });
  });

  // 6) 交互打磨：全页拖放遮罩 / 快捷键 / 空状态 / 钢琴滚动条
  step(function () {
    var ov = el('div', '', '<div>松开以导入<small>音乐、带音轨的视频或 MIDI</small></div>'); ov.id = 'dropOverlay'; document.body.appendChild(ov);
    var depth = 0, hasFiles = function (e) { return e.dataTransfer && [].indexOf.call(e.dataTransfer.types || [], 'Files') >= 0; }, off = function () { depth = 0; ov.classList.remove('on'); };
    document.addEventListener('dragenter', function (e) { if (hasFiles(e)) { depth++; ov.classList.add('on'); } });
    document.addEventListener('dragleave', function (e) { if (hasFiles(e) && --depth <= 0) off(); });
    document.addEventListener('drop', off); window.addEventListener('blur', off);
    document.addEventListener('keydown', function (e) {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || ov.classList.contains('on')) return;
      var t = e.target, tag = t && t.tagName;
      if (t?.isContentEditable || t?.closest?.('input,select,textarea,audio,video,[role="textbox"]')) return;
      if (document.querySelector('#gestureGate.show,dialog[open],[aria-modal="true"]:not([hidden])')) return;
      var mod = e.ctrlKey || e.metaKey, k = e.key, b;
      if (mod && (k === 'z' || k === 'Z')) { b = e.shiftKey ? $('btnRedo') : $('btnUndo'); if (b && !b.disabled) { e.preventDefault(); b.click(); } return; }
      if (mod && (k === 'y' || k === 'Y')) { b = $('btnRedo'); if (b && !b.disabled) { e.preventDefault(); b.click(); } return; }
      if (mod || e.altKey) return;
      if (k === ' ' && tag !== 'BUTTON' && tag !== 'A' && tag !== 'SUMMARY') { b = $('btnPlayNotes'); if (b && !b.disabled) { e.preventDefault(); b.click(); } }
      else if (k === 'Escape') { b = $('btnStopPlayback'); if (b && !b.disabled) b.click(); }
      else if (k >= '1' && k <= '4') show(+k - 1);
    });
    var tips = { btnPlayNotes: '播放结果（空格）', btnStopPlayback: '停止（Esc）', btnUndo: '撤销（Ctrl+Z）', btnRedo: '重做（Ctrl+Shift+Z）' };
    for (var id in tips) { if ($(id)) $(id).title = tips[id]; }
    // Compact only after a successful import, never for a rejected file.
    var dz = $('dropzone'), fl = el('div', 'dz-file', ''); fl.style.cssText = 'margin:0 0 8px;color:var(--dim);font-size:12px;overflow-wrap:anywhere'; dz.insertBefore(fl, dz.querySelector('.dz-actions'));
    var sources = [$('fileMeta'), $('midiMeta')];
    function compact() {
      const loaded = sources.find(m => m.dataset.state === 'loaded');
      fl.textContent = loaded ? '已载入：' + loaded.textContent : '';
      dz.classList.toggle('compact', !!loaded);
    }
    for (const m of sources) new MutationObserver(compact).observe(m, { attributes: true, attributeFilter: ['data-state'] });
    var rm2 = $('renderMeta'); if (rm2) { var rmv = function () { rm2.style.display = rm2.textContent.replace(/[—\s]/g, '') ? 'block' : 'none'; }; rmv(); new MutationObserver(rmv).observe(rm2, { childList: true, characterData: true, subtree: true }); }
    var rb = $('btnRender'); if (rb) rb.className = rb.className.replace(/bg-indigo-\S+/g, 'bg-slate-800').replace(/hover:bg-indigo-\S+/g, '');
    // 时间轴空状态
    var tw = $('timelineCanvas').parentElement; tw.id = 'timelineWrap';
    var th = el('div', 'empty-hint', '分析音频或导入 MIDI 后，音符显示在这里'); tw.appendChild(th);
    var sync = function () { th.style.display = $('btnPlayNotes').disabled ? '' : 'none'; }; sync();
    new MutationObserver(sync).observe($('btnPlayNotes'), { attributes: true, attributeFilter: ['disabled'] });
    // 钢琴：键宽固定（24px），窄屏横向滚动，附滑块（触摸拖动琴键时无法滑动容器）
    var wrap = $('pianoVisualWrap'), sl = el('input'); sl.type = 'range'; sl.id = 'pianoScroll'; sl.min = 0; sl.max = 1000; sl.value = 500; sl.setAttribute('aria-label', '横向滚动键盘');
    wrap.parentElement.appendChild(sl);
    function psync() { var m = wrap.scrollWidth - wrap.clientWidth; sl.classList.toggle('on', m > 4); if (m > 0) sl.value = Math.round(wrap.scrollLeft / m * 1000); }
    sl.addEventListener('input', function () { wrap.scrollLeft = sl.value / 1000 * (wrap.scrollWidth - wrap.clientWidth); });
    wrap.addEventListener('scroll', psync, { passive: true }); window.addEventListener('resize', psync);
    requestAnimationFrame(function () { wrap.scrollLeft = Math.max(0, (wrap.scrollWidth - wrap.clientWidth) / 2); psync(); });
  });
  // 5a) 说明区：移到页面最底部，整体折叠
  step(function () {
    var main = document.querySelector('main'), piano = $('pianoSection');
    var help = [].filter.call(main.children, function (c) { return c !== piano && !c.contains($('sidebar')) && c.querySelector('details'); })[0];
    if (!help) return;
    var all = el('details', 'help-all', '<summary>使用说明与常见问题</summary>'); while (help.firstChild) all.appendChild(help.firstChild);
    all.appendChild(el('p', 'text-xs text-slate-400', 'Basic Pitch 神经网络模型权重与算法：© 2022 Spotify AB，Apache License 2.0（github.com/spotify/basic-pitch）。本页在浏览器内用纯 JS 完整实现其推理与音符生成，不上传任何音频。'));
    help.appendChild(all); help.style.order = 3;
  });
  // 5) 钢琴：下沉为底部可折叠面板
  step(function () {
    var p = $('pianoSection'), head = p.firstElementChild, t = head.querySelector('h2'); if (t) t.textContent = '钢琴键盘';
    var b = el('button', 'fold-btn px-3 py-1.5 rounded-lg bg-slate-800 text-xs', '收起'); b.type = 'button'; b.setAttribute('aria-expanded', 'true');
    b.onclick = function () { var open = b.getAttribute('aria-expanded') === 'true'; [].forEach.call(p.children, function (c) { if (c !== head) c.style.display = open ? 'none' : ''; }); b.setAttribute('aria-expanded', !open); b.textContent = open ? '展开' : '收起'; };
    head.appendChild(b);
  });
})();
