# 钢琴独奏：可选的本地 Transkun 精转

用于需要复核和弦、连奏、短音的钢琴录音。它不分离人声、不排指法，不是从乐队混音自动还原钢琴声部的通用方案。默认 Basic Pitch、网页操作和便携版不变。

## 运行

需要 Node.js 22/24、FFmpeg 和独立 Python 环境。先自行安装可信来源的 [Transkun 2.0.1](https://pypi.org/project/transkun/2.0.1/) 和配套 CPU PyTorch。以下示例中的 Python 路径请改成该环境的解释器。两个输出前缀不能已存在。

~~~sh
node tools/transcribe.mjs piece.wav fast --max-seconds 16
node tools/transcribe.mjs piece.wav piano --mode transkun-piano --python /path/to/venv/bin/python --max-seconds 16
~~~

第二条命令写入 `piano.json` 和 `piano.mid`。JSON 以秒表示音符的 `start` 和 `dur`；`release: physical-key` 指估计的松键，不包含踏板余响。`sustain` 独立记录延音踏板区间 `{start,end}`，MIDI 按同一琴轨上的 CC64（127/0）导出，柔音踏板不算作按键。网页重新导入时只识别琴键，不能保留踏板；试听踏板效果请用支持 CC64 的播放器或 DAW 打开原始 MIDI。文件内固定 120 BPM 用于映射秒数，不是拍速识别。输出仍需校对。

- 只用 CPU。不要同时传入 `--compare`、`--playable`、`--min-ms`、`--onset` 或 `--frame`。
- 沿用本地文件校验和 FFmpeg 白名单，读取第一条音轨为 44.1 kHz 双声道 PCM16。长度上限参数 1–600 秒，默认只取前 180 秒。Python 超时 15 分钟。先试短片段，未经长曲压力测试。
- 运行时不执行安装、不联网获取权重、不静默回退。缺包或配置、权重的 SHA-256 不符时失败。使用 `weights_only=True`、`strict=True`，不动态导入配置文件写的模块名。
- [作者项目](https://github.com/Yujia-Yan/Transkun) 及 PyPI wheel 的 LICENSE 为 MIT。分支不附模型、音乐、逐音标注或第三方实现；权重再分发条件需另核。

测试环境：Linux、Python 3.12.16、torch/torchaudio 2.5.1+cpu、NumPy 2.3.5、SciPy 1.17.0、pretty-midi 0.2.11、mir-eval 0.8.2。作者 `transkun-2.0.1-py3-none-any.whl`（SHA-256 `7d7f5bf88b0d21f7da0415b089cff3bcbcbdda04e1a3c9719964947942c859fe`）自带 No Ext 的 `2.0.pt`。子进程使用两条 CPU 计算线程，仅合并独立的注意力批次维以减少内存开销；上下文和步长仍为 16/8 秒。

## 选型实验（此前同条件原型结果，不是整曲准确率）

[Google MAESTRO v3.0.0](https://magenta.withgoogle.com/datasets/maestro)，CC BY-NC-SA 4.0。官方 CSV 先筛 `split=test`，按原顺序取从 0 开始第 30、81、104 行。输入原音频 [8,24) 秒，计分只取原 [10,22) 秒的起音。用同录音 MIDI 按键和松键作参考，不加踏板。同音高，起音误差 ≤50 ms，按最大一一匹配计数；起止匹配另要求结束误差不大于 50 ms 与参考时长 20% 中较大者。

|片段|按键数|Basic Pitch 默认起音 F1|Transkun 起音 F1|
|---|---:|---:|---:|
|Liszt / Waldesrauschen|195|59.0%|98.2%|
|Chopin / Nocturne Op. 27 No. 1|47|68.8%|100.0%|
|Bach / Prelude and Fugue No. 22 WTK II|98|86.1%|99.5%|
|合并计数|340|69.7%|98.8%|

分别命中 232 / 333 个，多报 94 / 1 个，漏报 108 / 7 个，起止 F1 为 21.3% / 76.0%。短于 128 ms 的按键召回由 37/104 提至 97/104，其中 101 个参考短音来自第一首。Xeon Platinum 8573C 上每段独立冷启动，Basic Pitch 约 0.8–1.1 秒，Transkun 约 23–33 秒。并发负载影响计时。

- 踏板另评：松键时若 CC64 ≥64，延至松踏板或同键下一击中较早者。只用模型自己预测的踏板做同样处理，浮点起止 F1 为 84.9%，实际 MIDI 480 PPQ 取整后独立解码为 84.6%。这不是物理按键准确率，也不代表声学衰减。
- [Kong Note_pedal](https://zenodo.org/records/4034264) 同三段的起音 F1 为 97.2%，[其目标含踏板](https://github.com/bytedance/piano_transcription/blob/master/utils/data_generator.py#L100)，延音口径起止 F1 为 73.7%。仅作对照，未引入依赖。
- [Schubert Winterreise 2.1](https://zenodo.org/records/10839767)，Weiß 等，SC06（Randall Scarlata、Jeremy Denk，Isabella Stewart Gardner Museum）第 02、07 首，同样时间窗。110 个半自动对齐的钢琴伴奏起音，默认 / Transkun 的 F1 合计 42.0% / 63.9%，但第二首从 56.0% 降至 52.5%。不作流行歌曲、主唱或交响乐的推断。

## 本版 CLI 复核

仅复跑表中的第一段及默认路线。16 秒完整片段导出 255 个琴键、21 对 CC64，独立解析 MIDI 后所有按键与踏板均已关闭，和 JSON 的时间误差均小于 0.53 ms。按上述 12 秒窗口计，默认起音命中 95/195、多报 32，Transkun 为 189/195、多报 1，起音 F1 与表中第一行一致；起止 F1 从 18.0% 提到 73.2%。两条命令当次冷启动分别为 0.78 秒和 18.92 秒。其余片段数据仍来自此前选型实验。

基础测试：`node --test tests/transkun-cli.test.cjs`。另设环境变量 `TRANSKUN_PYTHON`（独立环境解释器）和 `TRANSKUN_TEST_WAV`（有琴声的本地 WAV），同一命令会增加真实模型测试。
