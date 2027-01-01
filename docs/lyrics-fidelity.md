# Lyrics-Fidelity 实验预设

目标是保留人声主线和器乐应答，观察歌词约束能否纠正 Cover V2 上游的声部分类。没有歌曲盲听结论。旧的 `full-fidelity`、`full-lead` 不会读取歌词，也不会安装这套依赖。

## 试跑

在仓库根目录使用 Python 3.12、Git、Node.js、ffmpeg、ffprobe 和 Rust。完整安装说明见[命令行指南](headless.md)。准备本地音视频及与当前演唱版本对应的 UTF-8 歌词。示例使用英文，中文请把 `en` 改为 `zh`。

```sh
cargo build --release --locked
./target/release/piano choose input.wav --preset lyrics-fidelity --language en --lyrics input.lrc --playable --sound lite --export midi,mp4
./target/release/piano choose input.wav --preset lyrics-fidelity --language en --lyrics input.lrc --playable --sound lite --export midi,mp4 --install --run -o listen
```

第一行编译，第二行仅预览。第三行按需安装并运行，请使用新输出目录。后续运行同一模型组合时去掉 `--install`。自备环境可用 `--fetch` 只准备源码和权重，另设 `PIANO_LYRICS_PYTHON` 指向已装好 PyTorch、torchaudio 和 [lyrics 依赖](../tools/requirements-lyrics.txt)的解释器绝对路径。只导出 MIDI 和视频时跳过 Perf2Score。省略 `--playable` 即保留完整演奏。可加 `--seconds 30` 检查开头。

## 计算分工

| 输入 | 人声检查 | 时间信息 |
| --- | --- | --- |
| 计时歌词，显式指定 `zh` 或 `en` | GAME Large、RMVPE、STARS 双语 | 逐行音素对齐，保留词边界与音符预测 |
| 计时歌词，`ja`、`yue` 或 `auto` | GAME Large、RMVPE | 仅行时间窗，不做逐字对齐 |
| 无歌词或无时间轴的 TXT | GAME Large、RMVPE、ROSVOT | 只统计文本行，不推测各行在录音中的位置 |
| `--language instrumental` | 走 `full`，跳过上述人声复核器 | 不接受歌词 |

`auto` 不猜测歌词语言。显式指定语言会传给 GAME。使用 `--verify-with rosvot` 可在有时间轴时加做校对，`yourmt3` 和 `transkun` 可选做器乐检查，多个名称用逗号分隔。Transkun 只用 CPU。默认顺序执行，复用同一条分离人声。RMVPE 基频曲线按 10 ms 记录，STARS 各行共用它。若额外启用 ROSVOT，其内部仍自行估计基频。可用 `--device cpu` 或通过 `--device-map lyrics=cpu` 单独指定新增阶段。GPU 的显存预算是初始估值。暂不支持 `--reuse-analysis`、`--resume-stages` 或同时比较多个风格。

接收 UTF-8（含 BOM）LRC、TXT、SRT 和标准 Dialogue 列顺序的 ASS/SSA，上限 1 MiB、5000 行。LRC 支持多时间戳、毫秒 offset 和空行结束标记，正 offset 提前显示。增强 LRC 去掉词内标签，仅使用行时间。每行最长取 12 秒。请去掉翻译、旁白和制作人员署名，尽量保持一句一行。英文用 CMUdict，中文用普通话拼音。多音字、缩写和混语可能出错。生僻词、过密音素或有声帧不足时会记录跳过原因。请检查实际对齐行数。

## 如何判断流程有没有改变输入

1. Tsumugi 分轨，SheetSage2 融合。保留 `multitrack-original.mid`。
2. 在同一份 `vocals.wav` 上计算基频和预测。既有 GAME 音必须有足够的同音高基频帧，不能只匹配八度。中英文还需 STARS 或显式开启的 ROSVOT 支持。只用行时间的语种要求音长至少 160 ms。无时间轴时要求 ROSVOT 支持。
3. 只有与上述候选匹配、主旋律没有同时发声且只有一条明确 melody 轨时，才将已有 vocal_harmony 音符转回 melody。保留原来的音高、起止和力度。没有匹配证据时允许零修改。生成器读取处理后的 `multitrack.mid`。这一步不保证 Cover 一定采用每个候选。
4. 沿用 Fidelity 生成参数与 Rust 双线复核。STARS 音符需通过基频和词区间检查才进入独立证据轨。器乐应答仍单独判断。下游原有的有限补音和力度调整仍可发生。加 `--melody-mode report` 关闭声部调整与复核编辑，双手简化由 `--playable` 独立控制。

检查 `vocal-review.json` 中的 `timed_lines`、`stars_lines`、`eligible`、`promoted`。查看 `lyrics-observations.json` 的基频与词时间、`fidelity-guide.json` 的各路证据和 `run.json` 里的 `takes.fidelity.lyrics_audit`。后者统计生成器原始钢琴输出中的极端音区、时值及相同音高在 100 ms 内出现的候选数量，不能当作主旋律准确率。歌词全文只写到本机临时请求文件，报告用行号和哈希。输出目录仍含音频和 MIDI，分享时请自行选择。

## 来源和验证

[STARS 源码](https://github.com/gwx314/STARS/tree/f0e43e96cfe953f71a6cf9efd8b908b2c9d7e167)使用 MIT 协议。两个[上游检查点](https://huggingface.co/verstar/STARS/tree/744a7ad02e1d788452293cd903ea6a933f7862c4)分别为 RMVPE 368,492,925 字节、STARS bilingual 678,490,557 字节。版本和 SHA-256 固定在 [下载器](../tools/model_fetch.py)。已安装 ROSVOT 时优先校验和复用其中相同的 RMVPE。权重从上游获取，不随仓库发布。模型页未单独标注权重许可，不能据源码许可推定权重再分发权。整套流程仍限非商用研究。

本地回归可执行 `python -m unittest discover -s tests -p test_lyrics.py`，安装 symusic 0.6.0 可覆盖实际 MIDI 声部操作。Actions 的 Lyrics Fidelity smoke 手动运行会使用合成朗读做模型集成检查。此检查不评价音乐听感。
