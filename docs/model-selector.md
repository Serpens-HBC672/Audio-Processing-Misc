# 按用途选模型

先按[命令行指南](headless.md)在仓库根目录构建 `piano`。选择器需要 Python 3.11+，自动安装以 Linux x86-64、CPython 3.12 和 CPU 为主要目标。可在 `choose` 前加 `--python /path/to/python`。普通的 Basic Pitch 转换仍然无需 Python。

~~~sh
piano=./target/release/piano
"$piano" choose song.mp4
"$piano" choose --list --goal cover
"$piano" choose song.mp4 --preset memory --seconds 15 --export midi,xml
~~~

不带方案时，在交互终端按提示依次选择目标、方案、文件格式和操作。使用 `--preset` 时默认仅显示计划。需要执行转换时明确加 `--run`，默认使用以输入文件名和方案命名的新目录。输入音视频时可选 1 到 600 秒。已有 MIDI 或音符 JSON 只显示后两种方案。这个选择器根据使用者说明的需求筛选，不会试听并猜测歌曲风格。

| 方案 | 适合的输入和目标 | 执行路径 |
| --- | --- | --- |
| `quick` | 快速检查输入与导出 | 内置 Basic Pitch |
| `solo` | 独奏钢琴，需要踏板和复音 | Transkun，保留演奏 |
| `piano-stem` | 只取混音中的钢琴 | Demucs 钢琴轨 → Basic Pitch |
| `game` | 已分离人声，直接找音高和起止时间 | GAME Large 1.0.3，ONNX Runtime |
| `rosvot` | 独唱，检查连音和切音 | RMVPE 音高、RWBD 词边界、ROSVOT |
| `vocal-check` | 校对同一份人声 | GAME 和 ROSVOT 独立运行，输出分歧清单 |
| `vocalparse` | 试验从演唱估计节拍、音高与时值 | VocalParse 1.7B，时轴近似 |
| `voice` | 只取人声 | Demucs 人声轨 → Basic Pitch |
| `instrument` | 清晰乐器或乐队转录 | Tsumugi |
| `band` | 按乐器转录混音 | YourMT3+ |
| `memory` | 试验跨段乐器识别 | MR-MT3，需校对音高 |
| `pop` | 流行歌生成式钢琴伴奏 | Pop2Piano |
| `cover` | 整首歌改编 | Tsumugi 多轨、SheetSage2 节拍与旋律、Piano Cover V2 |
| `full` | 改编并用神经网络制谱 | 同 cover 再接 Perf2Score |
| `full-vocal` | 从混音改编并保留人声 | 在 Full 的 Tsumugi 多轨阶段增加 SheetSage2 人声旋律融合 |
| `full-fidelity` | 主唱、器乐动机与伴奏交错的混音 | Full-Lead 分析 + 保守 V2 参数 + Rust 双线复核与局部修复 |
| `full-lead` | 单主唱混音，保护钢琴主旋律 | Full-Vocal + GAME / ROSVOT 共识复核与力度调整 |
| `etude` | 另一种改编方案 | Etude 和 Demucs，需手动配置 |
| `midi` | MIDI 或音符 JSON | 跳过转录，内置制谱或重放 |
| `engrave` | 钢琴演奏 MIDI 或音符 JSON | 跳过转录，用 Perf2Score 制谱 |

`cover`、`full`、`full-vocal`、`full-lead`、`full-fidelity` 默认保留完整演奏，可用 `--playable` 单独打开双手简化。`solo`、`game`、`rosvot`、`vocal-check`、`vocalparse`、`midi`、`engrave` 也不默认删音。其余方案保留原默认行为，可加 `--raw`。双手限制不保证指法可行。可用 `--score kernel` 或 `--score perf2score` 覆盖制谱选择，后者要求在 `--export` 中包括 xml 或 pdf。PDF 默认使用 [MuseScore Studio](engraving.md)，可加 `--pdf-engine verovio` 选择备用引擎。多轨转录与生成式改编会产生不同的音符，不能用伴奏音符数判断转写准确度。

## 单独检查人声

已有人声干轨时，优先试 `game`。要核对切音，直接用 `vocal-check`。以上三种转录器都接收选择器解码后的音轨，直接传入混音时不会自动分离人声。混音可先用 `full-vocal` 取得人声。它和原来的 `full` 均使用 Tsumugi 和 SheetSage2。新增步骤在钢琴改编前用人声轨辅助融合旋律与和声，保留 `vocals.wav` 和 `vocal-fusion.json`。上游若退回普通 Tsumugi，这个预设会报告失败。分轨本身也可能漏音或混入伴奏。

~~~sh
piano=./target/release/piano
"$piano" choose --list --goal melody
# 只有混音时可先准备人声并生成钢琴改编
"$piano" choose song.mp4 --preset full-vocal --install --run --seconds 30 --export midi,xml -o mix
# 已有独唱 WAV 时，从这一步开始，把文件名换成自己的即可
PIANO_GAME_LANGUAGE=ja "$piano" choose mix/vocals.wav --preset vocal-check --install --run --export midi,xml -o check
# 也能单独试另一条路线
"$piano" choose mix/vocals.wav --preset vocalparse --install --run --export midi,xml -o ast
~~~

- `vocal-check` 的主输出是 GAME，另一份 MIDI 和音符 JSON 在 `check/rosvot/`。按秒查看 `check/vocal-review.json` 的 `flags`。两音符重合达到较短时值的一半才配对。将相差至少一个整八度、其他音高差、起音或时值差超过 80 ms、单边识别、一个音对应多个起音分别标记。计数按分歧行统计，不能视作错误率。工具保留两份原始结果，不擅自覆盖。已有两次转换也可用 `python tools/vocal_review.py GAME目录 ROSVOT目录` 重算。
- GAME 默认使用通用语言 ID 0。可设 `PIANO_GAME_LANGUAGE` 为 `ja`、`zh`、`yue` 或 `en`。模型文件采用 CC BY-NC-SA 4.0。ROSVOT 的权重使用普通话数据训练，其他语种要实测。
- VocalParse 以预测的 BPM 和时值累加定位音符，跳过休止与换气，不能提供精确的原唱起止时间。当前只导出音符，不保存歌词。它没有参加自动对齐校对。CPU 内存占用高，建议使用 GPU。
- 三种模型按 15 至 20 秒的低能量切点分段，片段时间沿用输入位置。跨片长音可能被切开。检测不到有效音符时转换会报错。建议先试听片段，核对原始 `source.mid`，再导出视频。
- 新权重由 `--install` 或 `--fetch` 直接从[上游](model-redistribution.md)获取，使用默认来源或 `--source upstream`。检查点可复用。网络受限时，先从官方链接下载原版压缩包，再把 `PIANO_GAME_ZIP` 或 `PIANO_ROSVOT_ZIP` 设为本地文件路径。压缩包和解包内容均核验 SHA-256。已下载的 VocalParse 文件可放入 `$PIANO_MODELS/vocalparse-weights`。
- 除 Full-Fidelity 的托管路径外，CUDA 使用自己的解释器。GAME 安装匹配的 `onnxruntime-gpu` 代替 CPU 版，其他模型安装匹配的 PyTorch、torchaudio 及 `tools/requirements-模型名.txt`。把 `PIANO_GAME_PYTHON`、`PIANO_ROSVOT_PYTHON`、`PIANO_VOCALPARSE_PYTHON` 分别设为对应 Python 的绝对路径，使用 `--device cuda --fetch --run`。

## 从音视频到完整钢琴改编

在仓库根目录运行。首次执行建议先转换 12 秒，输出目录必须尚不存在。视频合成依赖根目录的 Canvas 原生模块，PDF 导出需要独立排版程序。

~~~sh
npm ci --ignore-scripts
cargo build --release --locked
./target/release/piano --python python3.12 choose input.mp4 --preset full \
  --source release --install --device cpu --seconds 12 --run \
  --export midi,xml,pdf,wav,mp4 -o first-cover
~~~

后续转换可省略 `--install`。多轨识别结果是 `multitrack.mid`，钢琴改编结果是 `source.mid`，最终导出文件以 `piano` 命名。首次完整运行还会从上游获取分轨等辅助模型，单独执行 `--fetch` 不能保证离线运行。可在 [Full piano pipeline](https://github.com/Serpens-HBC672/Audio-Processing-Misc/actions/workflows/full-smoke.yml) 查看 12 秒测试录音的端到端检查。

## 编曲风格与演奏方式

Full-Fidelity 现支持 [NVIDIA 混合调度、安装和中断恢复](full-fidelity-gpu.md)。仅这个预设的 `choose` 入口会按阶段分配显卡和 CPU。

主唱和器乐交替或同时出现时，先试 `full-fidelity`。这是实验方案，仅限非商用。需要 Python 3.12、Node、FFmpeg 和在仓库内编译的 CLI。首次在 CPU 上安装后可省略 `--install`。

~~~sh
piano=./target/release/piano
"$piano" choose song.mp3 --preset full-fidelity --device cpu --install --run \
  --export midi,wav,mp4 --height 1080 --fps 60 -o song-B
"$piano" convert song-B/source.mid --fidelity-guide song-B/fidelity-guide.json \
  --playable --export midi,wav -o song-A
"$piano" convert song-B/source.mid --fidelity-guide song-B/fidelity-guide.json \
  --melody-mode report --export midi -o review
~~~

- A 和 B 是听测标签。B 默认保留完整演奏，A 对同一份修复结果做双手简化。两者都从同一个 `source.mid` 出发，避免重复增益。第二、三条命令无需重新推理。指定同一次生成的证据文件，回放不会自动校正其他录音或裁剪。旧对照包仍按原有说明解释。
- `--raw` 保留编曲音符、力度和踏板。`--melody-mode report` 只记录匹配，不补音或增强，若另加 `--playable` 仍做普通简化。Full-Fidelity 需要人声复核，不能使用 `--melody-mode off`。普通 Full-Lead 可用 off 跳过 GAME 和 ROSVOT。
- `--playability complete` 是完整演奏。旧参数 `--playability studio` 仅作为该选项的别名。Studio 和 Expressive 已从编曲风格中移除。无手别时视频按中央 C 分色。
- Full-Fidelity 用 `fidelity` 风格。Full、Full-Vocal、Full-Lead 保持 `legacy` 默认值。Full-Lead 开启复核时也可用 `--compare-styles legacy,fidelity`。两个子目录共用分析。参数和随机种子写入 `run.json`。

| 风格 | source_cfg | temperature | top_p | dynamics | density | fill | above | span |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| legacy | 2 | 1 | 0.9 | 1 | 1 | 0 | 0 | 0 |
| fidelity | 2.5 | 0.8 | 0.85 | 1 | 1 | -0.5 | 0 | 0 |

参数是试听起点。fill 以模型预测的标准差为单位，负值减少填充倾向但不禁止填充。仅无节拍网格时 fidelity 设置 onset_bias 为 4。可用 `--source-cfg`、`--temperature`、`--top-p`、`--fill=-0.5` 等覆盖。生成模型仍可能改写旋律。

### 双线复核

1. 首次分析在 `stems/` 保留各分轨的 MIDI。人声取 GAME、ROSVOT、融合前的 Tsumugi 主唱和全曲 SheetSage2 演唱旋律。器乐取 SheetSage2 演奏旋律与 Tsumugi 乐器声部。低音单独统计。融合后的人声不会作为另一张独立选票。
2. 需要更多器乐证据时，在首条命令上加 `--verify-with yourmt3,transkun`，也可仅选一个。YourMT3+ 分析混音，Transkun 使用分离的钢琴轨并要求 CPU。两者分别增加安装及推理成本，模型一致也可能来自同一个分轨错误。
3. Rust 在两条旋律内分别选取至少两个来源支持的音，允许两条同时发声。通常要求同音高、起音相距最多 75 毫秒、重叠至少达到较短音的一半。保留至少 20 毫秒的器乐短音。短于 60 毫秒的攻击音也可凭 35 毫秒以内的起音差确认。器乐相差一个八度时允许 35 毫秒以内的单一对应确认声部，标记为 `played_octave`，不用于补音。匹配钢琴时允许相差一个八度、80 毫秒。人声遇到两个几乎同时起音、相差八度的候选时，只有乐句前后至少三个唯一匹配共同支持同一音区，才标记为 `contextual`，最多增强 3 个力度单位。这些推断不参与下一轮判断或补音。其余歧义不改。伴奏或另一条旋律明显盖住当前声部时，人声最多提升 6 个力度单位，器乐最多 4 个，同键不叠加。
4. 只补前后音都能同音高定位的孤立缺口。需要至少三个紧密匹配的来源，检查音区、间隔、邻近按键和密度。默认两路器乐证据能保护和增强已有音，器乐补音需要额外复核。补音总量最多为原音符数的 1% 向上取整，间隔至少两秒。不会移动已有起音、替换其音高或改踏板。双手简化仍可能删音或缩短同键重叠。
5. 通过 `--reuse-analysis song-B` 在同一录音上重新生成，需保持截取范围、语言、设备、检查模型与版本一致。校验 PCM 和缓存文件后复用证据，不复制临时音轨。旧版缓存若没有证据需重新分析。

`fidelity-guide.json` 保存以秒为单位的原始观察值。`fidelity-report.json` 按 vocal、instrument、bass 分别列出处理前后匹配、歧义、缺口、起音偏差、音程一致性与五秒窗口。最低值与第十百分位只计算至少三个参考音的窗口，无数据返回 null。低覆盖可能是转录或对齐不确定，不能当作真实准确率。decisions 记录简化前的逐音决定，最终结果以 after 为准。

普通 Full-Lead 的 `lead-report.json` 仍用原先的单线复核规则。只有唯一匹配才参与力度调整，允许相差一个八度，单音增量不超过 8。旧版 `--vocal-guide` 文件和双线 `--fidelity-guide` 不可混用。

## 单主唱混音的旋律保护

`full` 适合一般混音或器乐，也是对照基线。`full-vocal` 在改编前加入 SheetSage2 的人声证据，并保留分离人声。`full-lead` 适合主唱较清晰、伴奏或高音装饰容易盖住旋律的歌曲。合唱、现场串音、双主唱或刻意移调的编曲先对比前两种。GAME 与 ROSVOT 在同一份分轨上也可能一起出错。

~~~sh
# 新目录，首次自动安装。先用开头 30 秒确认路径。
"$piano" choose song.wav --preset full-lead --source auto --install --run \
  --device cpu --seconds 30 --export midi,xml -o lead

# 对同一份编曲做 A/B，无需重新跑模型
"$piano" convert lead/source.mid --playable --export midi,wav -o baseline
"$piano" convert lead/source.mid --playable --vocal-guide lead/lead-guide.json \
  --export midi,wav -o protected
~~~

首次准备沿用 Full 的依赖，另取 GAME 和 ROSVOT，磁盘还需容纳各自的运行环境。使用默认 `--source auto`，这两个检查点没有打包到项目 Release。遵守各上游权重的非商用等条件。原始改编保留在 `source.mid`，使用 `--raw` 可保留力度并取得共识报告。只导出 MIDI、音频或视频时，Full 系列 自动跳过 Perf2Score 的下载和运行。上面的首次转换用 Perf2Score 制谱，以上 A/B 命令只比较同源 MIDI 与音频。

1. Tsumugi 和 SheetSage2 先完成人声融合，Piano Cover V2 生成钢琴编曲。GAME 与 ROSVOT 在各自环境中依次读取同一个 `vocals.wav`，不重复分轨。原始转写保存在 `game/` 和 `rosvot/`。
2. 检查 `vocal-review.json` 的分歧时间。只接受一一配对、同音高的音符，使用 GAME 时轴生成 `lead-guide.json`。要求重叠至少为短音的一半，GAME 时值至少 90 毫秒，音高在钢琴范围内。起音或时值差超过 80 毫秒仍会标记。若分歧仅在时间上，两个音均至少 200 毫秒、起音差不超过 180 毫秒且重叠达到较长音的 60%，则保留音高证据并计入 `timing_only_accepted`。缺少共识时保留所选演奏模式的基线。模型缺失或运行错误会明确失败。
3. 以下三步仅适用于 `--playable` 的原版保护策略。Rust 在 `source.mid` 中查找同音高、起音相差不超过 80 毫秒、至少 60 毫秒且满足相同重叠要求的音符。只有双向唯一匹配才参与保护。不会补入编曲中不存在的音、自动改八度或把钢琴起音挪到人声音轴上。
4. 如果基线丢失匹配音，再评估两种候选。第一种优先分配匹配音，第二种还提前最多 200 毫秒为即将到来的匹配音留出手位。保留原有单手最多五音、跨度不超过十二个半音和双手交叉约束。候选须增加匹配音保留数，保住基线已有的匹配音和低音区音符（MIDI ≤ 55），并且不增加快速跳跃或同键快速重复的计数。
5. 查看 `lead-report.json` 的 `baseline` 和 `final`。快速跳跃按同手相邻起音间隔大于 22 且小于 150 毫秒、音程超过八度统计，同键快速重复按间隔小于 80 毫秒统计。指标只用于对比同一份编曲，不能代替指法检查。逐项 `decisions` 中，`rescued` 表示基线漏掉但最终保留，`unmatched_or_ambiguous` 表示未找到唯一对应，`dropped` 表示最终方案没有保留。匹配率和两个模型的一致率均不能当成转写准确率。

已经用 `vocal-check` 做过独立校对时，可用 `python tools/lead.py check` 从 `check/piano.json` 和 `check/rosvot/piano.json` 生成新文件 `check/lead-guide.json`。仅将它用于同一首歌、相同起点和速度的编曲。回放直接复用音符数据，不会自动校正前奏裁剪或不同版本之间的时差。

## 下载和运行

~~~sh
# 只取指定组合的代码与权重，不安装 Python 依赖
"$piano" choose --preset full --source release --fetch

# 首次运行，独立 CPU 环境和模型一并准备，先试 15 秒
"$piano" choose song.mp4 --preset memory --install --run --seconds 15 -o trial --export midi,xml

# 后续使用已有环境
"$piano" choose song.mp4 --preset memory --run -o final --export midi,xml,wav,mp4

# 直接给钢琴 MIDI 制谱
"$piano" choose final/piano.mid --preset engrave --install --run -o score --export xml
~~~

- `--source release` 仅从本项目的 [models-v1](https://github.com/Serpens-HBC672/Audio-Processing-Misc/releases/tag/models-v1) 获取清单中的权重。默认 `auto` 遇到网络错误会尝试固定的上游版本。摘要不一致会中止。可用 `--source upstream` 直接访问作者源。此选项不控制 Git、pip 或改编器内部的其他下载。
- `--fetch` 先准备固定 Git 提交，再下载所需权重。`--install` 还会联网创建独立环境，Full-Fidelity 可按阶段选择 CUDA，其余预设默认安装 CPU 包。保留 `PIANO_MODELS` 路径不变，后续用 `choose` 可复用 `models/runtimes/`。设置了模型专属解释器时沿用已有环境，选择器不会向其中安装依赖。直接使用 `convert` 时应按[指南](headless.md)指定相同的解释器。
- 对其他预设，`--device cuda` 会排除 CPU 专用的 Basic Pitch 和 Transkun。请先自行安装与显卡匹配的 PyTorch，设置相应的 `PIANO_*_PYTHON` 绝对路径，再用 `--fetch --run`。重量级组合可能需要数 GB 额外空间和内存。选择器显示的体积不含运行环境。
- `--list` 只统计本地文件。完整性检查和转录发生在后续步骤。要检查某个组合可以先运行 12 秒，再查看 MIDI、MusicXML 和对应音高。若失败，保留错误信息，不静默改用 Basic Pitch。
- Pop2Piano 和 YourMT3+ 直接取自上游。Transkun 权重在 Python 包内。Demucs 和 Etude 仍需按[安装指南](headless.md)准备缓存与授权检查点。Cover、SheetSage2、Perf2Score 仅供非商用。完整 Cover 的上游程序还可能自行拉取分轨、节拍、修正等数据，请查看[模型说明](model-redistribution.md)。

## 怎样判断安装成功

[CPU 回归测试](https://github.com/Serpens-HBC672/Audio-Processing-Misc/actions/workflows/model-smoke.yml)只用同一个 A4 琴键，重复 20 次。它检查实际调用、MIDI 文件头和 MusicXML 中的音符。运行 `python tests/model_smoke.py instrument` 会安装 Tsumugi 和 Perf2Score，并下载完整改编方案的所有固定文件进行离线校验。测试使用临时输入输出，模型和环境会保留在 `PIANO_MODELS` 目录下。

在[首轮回归](https://github.com/Serpens-HBC672/Audio-Processing-Misc/actions/runs/52213844295)中，Basic Pitch 和 Tsumugi 都返回 20 个 MIDI 69，MR-MT3 返回 19 个音，包含 MIDI 69 和 70。Perf2Score 成功从 Tsumugi 生成的钢琴 MIDI 制谱。这项测试无法评判整首歌的改编质量或混音中各乐器的准确率。
