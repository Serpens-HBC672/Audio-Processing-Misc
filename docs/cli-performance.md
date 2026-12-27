# 命令行性能与复测

## 运行时分工

- Rust 直接调用 FFmpeg 为外部多轨和改编模型抽取第一条音轨。Basic Pitch、Transkun 与 Demucs 的兼容入口仍由 Node 调用 FFmpeg。转录后的双手简化在 Rust 执行，按原始索引返回分手和调整后的时值，保留输入元数据。
- 默认 Basic Pitch 的网络使用已有的 WebAssembly SIMD。各线程从同一块内存读取单声道信号，写入不重叠的音符和起音矩阵，拼接后统一提取音符。10 秒以内用单线程。长片默认最多四线程，并参考 CPU、可用内存和窗口数量。可用 `PIANO_THREADS=1` 降低内存占用，也可以指定其他正整数，上限为 8。
- MP4 的默认 `--renderer native` 让 Skia 生成一次静态键盘和标题。Rust 混制钢琴采样，逐帧直接绘制 YUV420p 音符与粒子并流式写入 FFmpeg。相同尺寸下传输量从每像素 4 字节降到 1.5 字节。高光、边缘、粒子和旧画面有差异。用 `--renderer canvas` 保留旧画面，`--no-effects` 可关闭两种模式的发光和粒子。
- Node 保留 MIDI 解析、写出、乐谱内核和静态画面生成。Python 仅在选择外部模型、环境探测或 PDF 时使用。每个模型可单独配置解释器。

## 一次 Linux CPU 对照

基线为 [c411737](https://github.com/Serpens-HBC672/Audio-Processing-Misc/commit/c4117375f5b04135b58a2c33876795d4ca0a3d65)。环境为 AMD EPYC 9V74 云端虚拟机，可见 9 个 CPU，Node 24.24.0。测试使用合成的重复 A4 校准信号，未用歌曲评估准确率。不同负载与设备会改变结果。

| 工作负载 | 基线 | 新版 | 核对范围 |
|---|---:|---:|---|
| 120 秒 Basic Pitch，三次中位数 | 7.236 秒 | 2.666 秒 | 四线程，239 音符，MIDI 与音符相同 |
| 600 秒 Basic Pitch，单次 | 27.371 秒 | 10.568 秒 | 四线程，1192 音符，MIDI 与音符相同 |
| 1080p60、742 帧、libx264，单次 | 20.5 帧/秒 | 62.2 帧/秒 | 20 次 A4，WAV、MIDI、MusicXML 逐字节一致 |

转录取 `tools/transcribe.mjs` 报告的 `totalProcessMs`。视频计时包含向编码器传送帧与编码，不含前置转录和混音。多核有内存成本。120 秒时 Node 峰值中位数从约 132 MiB 升到 181 MiB，600 秒单次则从 373 MiB 降至 345 MiB。以上结果不能外推到 PyTorch 模型推理或完整歌曲。

## 回归与本机对照

按[命令行指南](headless.md)安装后执行。若已安装 PDF 依赖，给 `cli_smoke.py` 加 `--pdf`。双手简化测试对照 JavaScript 参考实现的音符 JSON 和 MIDI 字节，覆盖 64 和 30,000 个输入音符。

~~~sh
cargo test --locked --release
node --test tests/*.test.cjs
node tests/cli-reduction.cjs
python tests/cli_smoke.py
python -m unittest tests.test_yourmt3
~~~

用同一个本地文件分别测量转录与视频，避免把推理时间计入视频渲染。两个视频的输出帧率均为 60，日志中的帧率代表每秒处理的帧数。

~~~sh
piano=./target/release/piano
PIANO_THREADS=1 "$piano" convert input.wav -o single --export midi
PIANO_THREADS=4 "$piano" convert input.wav -o multi --export midi
cmp single/piano.mid multi/piano.mid
cmp single/piano.json multi/piano.json
for mode in native canvas; do
  "$piano" convert single/piano.json -o "$mode" --renderer "$mode" --height 1080 --fps 60 --export wav,mp4
done
cmp native/piano.wav canvas/piano.wav
~~~
