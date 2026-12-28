// ======================= Worker 线程池（v2） =======================
// 设计取舍：
//  1) 线程数 = 逻辑核数 - 1（给主线程/UI/音频线程留一个核），再按内存与移动端上限收紧；
//  2) 只有"音高逐帧检测"可并行（帧之间独立）；WAV 受内存带宽限制、MP3 是顺序流，各用一个 Worker；
//  3) 工作量太小就不拆（线程唤醒+数据拷贝有固定成本），用校准得到的单核速度估算耗时再决定块数；
//  4) 每次并行后用"并行效率"自适应调整线程上限：效率低（被其他标签页/降频抢占）就减一，效率高再加回去。

class WorkerPool {
  constructor(url) {
    this.url = url;
    this.maxN = this.detectSize();
    this.limit = this.maxN;
    this.workers = []; this.queue = []; this.nextId = 1;
    this.macsPerMs = 2e5; this._calib = null;
  }
  detectSize() {
    const hc = navigator.hardwareConcurrency || 4;
    let n = hc - 1;
    const mem = navigator.deviceMemory;
    if (mem && mem <= 2) n = Math.min(n, 2); else if (mem && mem <= 4) n = Math.min(n, 3);
    const touchMac = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    if (touchMac || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)) n = Math.min(n, 3);
    return Math.max(1, Math.min(n, 4));
  }
  get size() { return this.limit; }
  calibrate() {
    if (!this._calib) {
      let timeout;
      const bench = this.run('bench', {}, [], { group: 'calib' })
        .then(r => { if (r.macsPerMs > 0) this.macsPerMs = r.macsPerMs; });
      const deadline = new Promise((_, reject) => { timeout = setTimeout(() =>
        reject(new Error('后台 Worker 启动超时；未改用主线程。')), 4000); });
      this._calib = Promise.race([bench, deadline]).catch(err => {
        this.cancel('calib', err.message);
        this._calib = null;
        throw err;
      }).finally(() => clearTimeout(timeout));
    }
    return this._calib;
  }
  adapt(sumMs, wallMs, chunks) {
    if (chunks < this.limit || wallMs < 50) return; // 样本太小不调整
    const eff = sumMs / (this.limit * wallMs);
    if (eff < 0.6 && this.limit > 1) this.limit--;
    else if (eff > 0.85 && this.limit < this.maxN) this.limit++;
  }
  _spawn() {
    if (!this.url || typeof Worker === 'undefined') throw new Error('此浏览器不支持后台分析；请换支持 Web Worker 的浏览器。');
    const w = new Worker(this.url);
    const rec = { w, task: null, idleTimer: null, net: null };
    rec.w.onmessage = (e) => {
      const m = e.data, t = rec.task; if (!t || m.id !== t.id) return;
      if (m.type === 'progress') { if (t.onProgress) t.onProgress(m); return; }
      rec.task = null;
      if (m.type === 'done') {
        if (t.payload?.net) rec.net = t.payload.net;
        t.resolve(m.result);
      } else {
        rec.net = null;
        t.reject(new Error(m.error || 'Worker 执行失败'));
      }
      rec.idleTimer = setTimeout(() => { if (!rec.task) this._drop(rec); }, 30000);
      this._pump();
    };
    rec.w.onmessageerror = rec.w.onerror = (err) => {
      const t = rec.task; rec.task = null; this._drop(rec);
      if (t) t.reject(new Error('Worker 错误: ' + (err && err.message || '执行失败')));
      this._pump();
    };
    this.workers.push(rec); return rec;
  }
  _drop(rec) {
    clearTimeout(rec.idleTimer);
    rec.w.onmessage = rec.w.onerror = rec.w.onmessageerror = null;
    rec.net = null;
    try { rec.w.terminate(); } catch (e) {}
    const i = this.workers.indexOf(rec);
    if (i >= 0) this.workers.splice(i, 1);
  }
  _pump() {
    while (this.workers.length > this.limit) { const idle = this.workers.find(r => !r.task); if (!idle) break; this._drop(idle); }
    while (this.queue.length) {
      let rec = this.workers.find(r => !r.task);
      if (!rec && this.workers.length < Math.max(1, this.limit)) {
        try { rec = this._spawn(); }
        catch (error) {
          for (const t of this.queue.splice(0)) t.reject(new Error('后台 Worker 不可用：' + error.message));
          return;
        }
      }
      if (!rec) break;
      const t = this.queue.shift(); rec.task = t;
      clearTimeout(rec.idleTimer);
      const message = Object.assign({}, t.payload, { id: t.id, type: t.type });
      // A worker keeps BPENG until termination. Only skip a confirmed, identical payload.
      if (message.net && message.net === rec.net) delete message.net;
      try { rec.w.postMessage(message, t.transfer); }
      catch (e) { rec.task = null; this._drop(rec); t.reject(new Error('发送数据到Worker失败: ' + e.message)); }
    }
  }
  run(type, payload, transfer, opt) {
    opt = opt || {};
    return new Promise((resolve, reject) => {
      this.queue.push({ id: this.nextId++, type, payload, transfer: transfer || [], group: opt.group || '', onProgress: opt.onProgress, resolve, reject });
      this._pump();
    });
  }
  cancel(group, reason) {
    const err = () => new Error(reason || 'Worker 任务已取消');
    this.queue = this.queue.filter(t => { if (t.group === group) { t.reject(err()); return false; } return true; });
    for (const rec of this.workers.slice()) if (rec.task && rec.task.group === group) { const t = rec.task; rec.task = null; this._drop(rec); t.reject(err()); }
    this._pump();
  }
  terminate() {
    for (const rec of this.workers.slice()) { const t = rec.task; rec.task = null; this._drop(rec); if (t) t.reject(new Error('Worker 已终止')); }
    for (const t of this.queue.splice(0)) t.reject(new Error('Worker 已终止'));
    this._calib = null;
    this.url = null;
  }
}

export { WorkerPool };
