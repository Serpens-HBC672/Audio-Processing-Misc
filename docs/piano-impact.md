# 琴键触碰光效
彩色音高使用 12 色暖色、蓝紫、冷蓝，不使用单绿音符。左右手模式为左手琥珀、右手浅紫，未分配为蓝。钢琴卷帘、落音和着键高亮共用色源。
触键瞬间借鉴 Lumenote MIT 的「按起音发射、力度决定粒子强度、有限粒子池、彩色光晕」；沿用既有 Canvas 和 SVG，没有移植 WebGL 全屏后处理。音序按 AudioContext 时间只向前触发；重复音各自触发，恢复后台时不补播过期粒子。粒子＋短亮斑＋柔光薄雾采用小型缓存贴图，桌面最多 144 个同场粒子，触屏最多 84 个；移动显示目标 45 FPS 并在停止时清理。所设档位不是任何设备的实测 FPS 保证。光效可关闭，同时遵循系统减少动态效果。
源码依据：[Lumenote Renderer](https://github.com/LumenoteApp/lumenote/blob/e5d7449340d394a0ed4b484f0dea2696fb186957/src/render/Renderer.ts)，许可见 docs/licenses/Lumenote-MIT.txt。
测试：`node --test tests/*.test.cjs`；使用 Chromium 与 Playwright 运行 tests/piano-impact-browser.cjs，确认真实播放的触键次数、配色种类、停止或关闭与减少动态行为。独立量的是粒子绘制时间，不是总帧耗时或音频延迟。
