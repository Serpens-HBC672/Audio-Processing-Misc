import { setStatus } from './common.js';

// ========== 全局错误边界 ==========
// 捕获未处理的错误和Promise拒绝，防止应用崩溃
window.addEventListener('error', (event) => {
  console.error('[全局错误捕获]', event.error);
  try {
    const msg = event.error?.message || '未知错误';
    if (typeof setStatus === 'function') {
      setStatus(`❌ 错误: ${msg.slice(0, 80)}`, 0);
    }
  } catch (e) {
    console.error('[错误处理器失败]', e);
  }
  event.preventDefault(); // 防止浏览器默认错误处理
});

window.addEventListener('unhandledrejection', (event) => {
  console.error('[未处理的Promise拒绝]', event.reason);
  try {
    const msg = event.reason?.message || event.reason || '未知Promise错误';
    if (typeof setStatus === 'function') {
      setStatus(`❌ Promise错误: ${String(msg).slice(0, 80)}`, 0);
    }
  } catch (e) {
    console.error('[Promise错误处理器失败]', e);
  }
  event.preventDefault();
});
