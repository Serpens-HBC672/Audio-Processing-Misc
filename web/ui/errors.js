// 兜底：即使主脚本在后面某处抛错，也保证弹窗能关闭，并把错误显示在页面顶部（点击可消除）
(function () {
  function hide() { var g = document.getElementById('gestureGate'); if (g) g.classList.remove('show'); }
  var skip = document.getElementById('btnUnlockSkip'), unlock = document.getElementById('btnUnlock');
  if (skip) skip.addEventListener('click', hide);
  if (unlock) unlock.addEventListener('click', function () { setTimeout(hide, 300); });
  var shown = false;
  window.addEventListener('error', function (e) {
    if (shown) return; shown = true;
    var d = document.createElement('div');
    d.style.cssText = 'position:fixed;left:8px;right:8px;top:8px;z-index:100;background:#7f1d1d;color:#fff;font:12px/1.5 system-ui;padding:8px 12px;border-radius:8px;white-space:pre-wrap;cursor:pointer';
    d.textContent = '页面脚本出错（可截图反馈，点击关闭）：' + (e.message || '') + '  @' + (e.lineno || '?') + ':' + (e.colno || '?');
    d.setAttribute('role', 'alert');
    d.onclick = function () { d.remove(); shown = false; };
    (document.body || document.documentElement).appendChild(d);
  });
})();
