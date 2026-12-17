// UI glue only. The Python server marks its own local page; a static web page
// or Electron build never probes a local port or sends audio to one.
(function (root) {
  const $ = id => document.getElementById(id);
  const local = !!document.querySelector('meta[name="piano-studio"][content="local"]') &&
    location.protocol === 'http:' && location.hostname === '127.0.0.1';
  const toggle = $('themeToggle');
  function theme(light) {
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
    if (!toggle) return;
    toggle.textContent = light ? '深色' : '浅色';
    toggle.setAttribute('aria-label', light ? '切换至深色模式' : '切换至浅色模式');
    try { localStorage.setItem('piano-theme', light ? 'light' : 'dark'); } catch {}
  }
  let selected;
  try { selected = localStorage.getItem('piano-theme'); } catch {}
  theme(selected ? selected === 'light' : root.matchMedia?.('(prefers-color-scheme: light)').matches);
  if (toggle) toggle.onclick = () => theme(document.documentElement.dataset.theme !== 'light');
  const route = $('studioRoute');
  // A partial/static shell must never expose a local action or upload a file.
  const ready = local && ['studioBox','studioRoute','studioSeconds','transcriptionOptions',
    'studioHint','studioLimit','btnAnalyze'].every(id => $(id));
  const movieReady = local && ['moviePanel','exportMovie','movieStatus','movieFps',
    'movieHeight','pianoPalette','chkLabels'].every(id => $(id));
  let controller = null;
  function displayRoute() {
    const client = route.value === 'browser';
    $('transcriptionOptions').hidden = !client;
    $('studioHint').textContent = ({
      browser: '保留和弦或双手声部。已有 MIDI 可直接播放，不必分析。',
      instrument: '适合旋律突出的混音。优先连贯的中高音线，低声部主奏时请对照原录音。',
      direct: '取同一时刻力度最大的音作对照。伴奏较响时容易选错。',
      vocals: '仅限科学研究。使用已验证的本地 Demucs 模型分离人声，CPU 较慢，也可能保留和声。'
    })[route.value];
    $('studioLimit').hidden = client;
    $('btnAnalyze').textContent = client ? '分析音符' : '提取主旋律';
  }
  if (movieReady) $('moviePanel').hidden = false;
  if (ready) {
    $('studioBox').hidden = false;
    fetch('/api/studio').then(r=>r.json()).then(info=>{
      if(info.vocals)route.add(new Option('主唱分轨 · 仅研究','vocals'));
    }).catch(()=>{ $('studioHint').textContent='本地服务没有响应'; });
    route.onchange = displayRoute;
    displayRoute();
  }
  async function post(url, type, body, signal) {
    const res = await fetch(url, {method:'POST', body, signal,
      headers:{'X-Piano-Studio':'1','Content-Type':type}});
    if (!res.ok) {
      const info = await res.json().catch(()=>null);
      throw new Error(info?.error || '本地工作室请求失败：'+res.status);
    }
    return res;
  }
  // UTF-8 JSON line followed by headerless interleaved stereo PCM. Avoid
  // base64 expansion and keep scratch space bounded on longer pieces.
  function movieBody(data, audio) {
    const parts=[JSON.stringify(data)+'\n'];
    const left=audio.getChannelData(0), right=audio.getChannelData(1);
    const pcm=x=>Math.round(Math.max(-1,Math.min(1,x))*32767);
    for (let i=0;i<audio.length;i+=65536) {
      const count=Math.min(65536,audio.length-i);
      const bytes=new DataView(new ArrayBuffer(count*4));
      for(let j=0;j<count;j++){
        bytes.setInt16(4*j,pcm(left[i+j]),true);
        bytes.setInt16(4*j+2,pcm(right[i+j]),true);
      }
      parts.push(bytes);
    }
    return new Blob(parts);
  }
  root.PianoStudio = {
    get active() { return ready && route.value !== 'browser'; },
    abort(){ controller?.abort(); },
    async analyze(file) {
      if (!ready || route.value === 'browser') throw Error('本机主旋律分析不可用');
      const limit = $('studioSeconds');
      if(!limit.value || !limit.validity.valid)throw Error('分析时长应为 1–600 秒的整数');
      controller?.abort();
      const job = controller = new AbortController();
      const mode = route.value, seconds = limit.valueAsNumber;
      try {
        const kind = await root.pianoFileKind(file);
        if (job.signal.aborted) throw new DOMException('分析已取消', 'AbortError');
        const res = await post('/api/lead/'+mode+'/'+kind+'/'+seconds,
          'application/octet-stream', file, job.signal);
        const {notes, meta} = await res.json();
        if (job.signal.aborted) throw new DOMException('分析已取消', 'AbortError');
        return {seq:notes, chords:[], meta};
      } finally {
        if (controller === job) controller = null;
      }
    },
    movie(actions) {
      if (!movieReady) return;
      const button = $('exportMovie');
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.id = 'cancelMovie';
      cancel.className = 'btn-line w-full mt-2';
      cancel.textContent = '取消导出';
      button.onclick = async () => {
        const notes = actions.notes();
        if (!notes.length || button.disabled) return;
        button.disabled = true; button.setAttribute('aria-busy','true');
        const status = $('movieStatus');
        const job = new AbortController();
        cancel.onclick = () => job.abort();
        button.after(cancel);
        try {
          const data = {fps:$('movieFps').value*1, height:$('movieHeight').value*1,
            notes:notes.map(n=>({...n})), card:actions.card(), instrument:$('selInstrument').value,
            labels:$('chkLabels').checked, palette:$('pianoPalette').value, particles:actions.effects()};
          status.textContent='正在生成与试听一致的双声道音轨…';
          const audio=await actions.renderAudio(data,job.signal);
          if (job.signal.aborted) return;
          status.textContent='正在本机逐帧渲染，长曲请保留此页…';
          const res = await post('/api/movie','application/octet-stream',movieBody(data,audio),job.signal);
          const movie = await res.blob();
          if (job.signal.aborted) return;
          if (!movie.size || movie.type !== 'video/mp4') throw Error('视频响应无效');
          actions.save(movie, 'piano.mp4');
          status.textContent = '已导出 '+data.height+'p · '+data.fps+' 帧/秒 · '+(data.instrument==='sample'?'真实钢琴采样':'合成钢琴');
        } catch(e) {
          if (!job.signal.aborted) status.textContent = '未导出：'+e.message;
        } finally {
          if (job.signal.aborted) status.textContent = '已取消导出';
          cancel.remove();
          cancel.onclick = null;
          button.removeAttribute('aria-busy');
          button.disabled = !actions.notes().length;
        }
      };
    }
  };
})(window);
