# 时间轴校对：不用双击，也不用物理删除键

在「时间轴」用「上一音」「下一音」选音，查看当前位置和音名，或直接调整手别、起点、时长和 MIDI 音高。「新增音符」在所选音符结束处插入同音高、时长和手别的音符；没有选择时在可视时间轴左端插入四分之一秒的 C4。新增后立即选中，便于修正漏识的音符。「删除所选音符」删除误报；撤销和重做都会同步可导出的音符。不会改变原始音频或 MIDI 文件。

鼠标仍可双击画布加音。只有画布拥有键盘焦点时，Delete / Backspace 才删除所选音符，不能在看谱时误删。触屏「浏览」模式不把双触解释成新增；新增和删除均有原生按钮，不需要触控键盘。仅点选一个音符不会产生撤销记录。

## 可复验的检查

安装 Playwright 与其 Chromium 后，在仓库根目录运行：

```bash
node tests/piano-ux-editor.cjs
```

用现有 Chromium 可设置 `CHROMIUM=/path/to/chrome`。测试只启动 loopback 临时服务；页面的 CDN 依赖可用 `QA_VENDOR_MAP` 指向“精确 URL → 本地文件路径”的 JSON。可选 `QA_SHOTS=/path/to/output` 保存桌面和手机视口截图。测试自己生成含 C4、E4 的两个音符的 MIDI，不需要上传录音。要验证修复前的缺陷，可在同一个测试上设置 `QA_OLD_EDITOR=1` 和指向旧 HTML 的 `QA_HTML`。

| 检查 | 旧版本 | 本次实测 |
| --- | --- | --- |
| 时间轴外按 Delete | 选择一音后切琴谱，2 个音符变为 1 个 | 切琴谱按 Delete、Backspace；3 个保持 3 个 |
| 触屏新增/删除 | 无原生增删按钮 | 390 CSS 像素视口，删除按钮高 44 px；触摸浏览双击不插音 |
| 可逆校对与导出 | — | 增为 3 → 改新音为 F5 → 删除为 2 → 撤销为 3 → 重做为 2；重新导入删除前导出的 MIDI 得到 3 音，包含 F5 |

验证环境是 Linux Chromium 156.0.8078.79，桌面 1440×900 和 390×664 触摸模拟，启用减少动画。两个视口均无页面横向溢出或未捕获的页面异常。另跑原有 `tests/browser-smoke.cjs` 的 WAV/MP3 → 分析 → 校对 → 谱面 PNG/PDF 回归。这不是安卓、iOS、Windows 真机或屏幕阅读器测试，也不衡量混音识别准确率。

设计参考：[Hallmark](https://github.com/Nutlope/hallmark)、[Better Accessibility](https://github.com/jakubkrehel/skills)、[UI UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill)。只采用与现有界面相符的控件分组、键盘作用域和触摸尺寸原则，未导入第三方脚本或资源。
