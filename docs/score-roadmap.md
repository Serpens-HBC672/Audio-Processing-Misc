# 钢琴谱导出：现状、首轮实现、验收线

## 查到的问题

- 原入口 `parseMidiFile → midiToNoteSeq → exportMusicXML`：内置 MiniMidi 读到速度与拍号，但后续只用开头 BPM；调号事件没保存。用恒速倒推音符所在拍、小节，遇到中途变速或 6/8 即错位。固定 4/4、C 调、单高音谱表不能代表实际输入。
- 原导出以“同起点”合并和弦，并拿最长音作为整组时值。遇到两个声部错开时，XML 光标继续走而没有补偿；跨小节持续音没有拆分与延音线。它们是 [Issue #1](https://github.com/Serpens-HBC672/Audio-Processing-Misc/issues/1) 所涉数据正确性的问题，不是 OSMD 的绘图能力不足。
- 现有 OpenSheetMusicDisplay/VexFlow 已能消费 MusicXML。PNG 和 PDF 都来自预览 SVG；PDF 目前是图片 PDF，移动端分页内存与矢量清晰度仍需做真实测试。预览旧状态与新导出可能不同；页面应在编辑后失效旧 SVG，重渲染后才能导出 PNG/PDF。

## 首轮：保留既有渲染器，只换乐谱数据合同

`src/score-kernel.js` 从同一个 MIDI 字节缓冲读取标准 MIDI 0/1 型的 PPQ、速度、拍号、调号。分段映射秒到拍，不修改播放或波形的秒。也兼容 Tone.js 的 header 结构，但原仓库实际使用 MiniMidi。缺调号不宣称 C 大调；缺拍号或速度才使用显式默认 4/4、四分音符 = 120。若声明的 MIDI 类型或时间基准不支持，不能默默当作 PPQ。

谱面默认量化到 1/16，可供调用方选择 1/8、1/32、1/64；按开始和结束分别量化。通过多 voice、精确 backup、分小节续音和延音线保证时轴重合，不将同起点但不同时值的音变成长和弦。大谱表优先用明确的 staff/hand；未知时可用 C4 分谱表作为展示启发式，**不叫已识别手别**。弱起、反复只能由调用方明确传入；前导静音不是弱起，听见重复也不推出反复记号。中途变拍落在现有小节中间时，按变拍位置开始新小节；只变调号不开始新小节。

把同一个 XML 作为 MusicXML 下载和 OSMD 渲染输入，PNG/PDF 保持从相同快照出的页。不要替换 OSMD、自写排谱或引入第二套图像库。验证依据：[MusicXML backup](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/backup/)、[MusicXML repeat](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/repeat/)、[OpenSheetMusicDisplay](https://github.com/opensheetmusicdisplay/opensheetmusicdisplay)。

## 接入

- 用普通本地 `<script src="./src/score-kernel.js"></script>` 暴露 `ScoreKernel`。
- `parseMidiFile` 在同一 ArrayBuffer 上获取 `ScoreKernel.readMidiMeta(ab)`；元数据与当前项目/历史快照绑定。换成音频分析或清空时清除 MIDI 来源元数据，不能沿用上一次导入的曲调。另存 MIDI 会写出速度图、拍号、调号和保留音符的通道；按手别编排轨道，不是原文件的无损往返。第 10 通道鼓音默认排除，可手动包含。双钢琴轨的自动手别来自轨名或平均音高，可手动调整或关闭。
- `ScoreKernel.exportMusicXml(seq,{meta,tempo,title,grandStaff:true})` 返回 XML 字符串。休止、谱表和反复仅由这个导出生成，现有 PNG/PDF 按同一渲染结果出图。弱起和反复可在「谱面设置」中手动填写，不自动猜测。
- `node --test tests/score-kernel.test.cjs tests/midi-import.test.cjs tests/score-export.test.cjs`。用显式 MIDI 字节和时轴真值验证，不用实现自身的输出当真值；另用 MusicXML 3.1 官方 XSD 验证含大谱表、速度变化、延音线、弱起和反复的样例。涉及真实页面的改变仍需补导入、编辑、分页、导出和 320/390/桌面尺寸的实测，特别测键盘可达、焦点可见、缩放与导出中可继续操作。
- 参考用户提供的 [Archify Test Value](https://github.com/tt-a1i/archify/blob/main/.agents/skills/test-value/SKILL.md) 把节奏保真放在最小回归层，参考 [better-accessibility](https://github.com/jakubkrehel/skills/tree/main/skills/better-accessibility) 和 [viewport-audit](https://github.com/jakubkrehel/skills/tree/main/skills/viewport-audit) 将谱页滚动、焦点和多屏可达列为界面验收，不以一个截图代替。

## 第二轮：小节中途转调与复拍子的八分音符

- **只变调号不划小节。** 例如，4/4 小节的第 3 拍转调，小节仍在第 4 拍结束，预先指定的反复小节号不变。在第一声部的实际谱面时值走到调号位置时，只写一次 `<attributes><key>`；必要时切分该声部的休止或持续音，其他声部无需重复写调号。同一次发音从升号调进入降号调，延音两端保留同一拼写；变调后重弹可改按新调拼写。这遵从 [MusicXML attributes 的谱面时间顺序](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/attributes/)。
- **6/8、9/8、12/8 的连续普通八分音符按三个一组写连桁**，两音也可组成不跨拍的短组；不足一小节的显式弱起按距下一条小节线的位置分组。休止、延音、小节内调号和其他时值都能截断连桁。和弦只在主音写一次 [beam](https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/beam/)。这不等于支持三连音、混合时值连桁或任意奇数拍分组。
- **实测而非仅校验 XML。** 在实际网页导入手工构造的标准 MIDI（480 PPQ，首节 6/8 含六个八分音符，后两小节为 4/4；第二小节第 3 拍从一个升号变为四个降号）。Linux Chromium 中实际点击渲染和导出，得到 3 小节 MusicXML、两组可见连桁、PNG 和单页 A4 PDF。实际下载的 MusicXML 通过 [W3C MusicXML 3.1 XSD](https://github.com/w3c/musicxml/blob/v3.1/schema/musicxml.xsd) 验证；没有页面脚本错误。
- **目前查看位置要区分格式。** 在这条样例中，MusicXML 中途调号在第二小节相对第 960 tick（第 3 拍）；项目使用的 OSMD 1.8.9 接受该文件，却在 SVG 中把调号提前画到该小节开头。因此网页预览、PNG、PDF 都不能作为小节内调号位置的可靠依据；保留正确的 MusicXML，不用假小节或错误音高迁就渲染器。此次测试不是移动真机验收，未验证其他记谱软件和 OSMD 新版本。

## 下一轮边界

1. 人声混音得到的音符还不是具备拍号、调式和反复的乐谱；可加人工编辑和置信度，不能把猜测当 MIDI 元数据。拍号/调号/反复之外，三连音、踏板、力度符号、指法、同音重复、跨谱表配声都需分层测试。首轮不声称解决这些。
2. 验收曲目至少包含复拍子、变速变拍、不同长度同起点和弦、跨小节低音，以及需要二页以上的谱。比对每页 PDF/PNG 与同源 MusicXML，查调号、拍号、低音谱和页边距。PNG 多页已有顺序处理，再测内存、取消和移动端文件保存；PDF 矢量化另立 A/B，不先加库。
3. Notation 可读性需要精细化按拍分组、更多调号拼写与临时记号规则、三连音等处理；不要将 1/16 网格当作无损实时演奏时间。谱面不改原始试听 noteSeq，现场能听回真实时间。
