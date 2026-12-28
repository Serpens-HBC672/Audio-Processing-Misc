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
| `voice` | 只取人声 | Demucs 人声轨 → Basic Pitch |
| `instrument` | 清晰乐器或乐队转录 | Tsumugi |
| `band` | 按乐器转录混音 | YourMT3+ |
| `memory` | 试验跨段乐器识别 | MR-MT3，需校对音高 |
| `pop` | 流行歌生成式钢琴伴奏 | Pop2Piano |
| `cover` | 整首歌改编 | Tsumugi 多轨、SheetSage2 节拍与旋律、Piano Cover V2 |
| `full` | 改编并用神经网络制谱 | 同 cover 再接 Perf2Score |
| `etude` | 另一种改编方案 | Etude 和 Demucs，需手动配置 |
| `midi` | MIDI 或音符 JSON | 跳过转录，内置制谱或重放 |
| `engrave` | 钢琴演奏 MIDI 或音符 JSON | 跳过转录，用 Perf2Score 制谱 |

除 `solo`、`midi`、`engrave` 外，默认应用双手简化，可加 `--raw` 保留原始复音。双手限制不保证指法可行。可用 `--score kernel` 或 `--score perf2score` 覆盖制谱选择，后者要求在 `--export` 中包括 xml 或 pdf。输出 PDF 仍需系统 Cairo。多轨转录与生成式改编会产生不同的音符，不能用伴奏音符数判断转写准确度。

## 从音视频到完整钢琴改编

在仓库根目录运行。首次执行建议先转换 12 秒，输出目录必须尚不存在。视频合成依赖根目录的 Canvas 原生模块，PDF 导出需要系统 Cairo。

~~~sh
npm ci --ignore-scripts
cargo build --release --locked
./target/release/piano --python python3.12 choose input.mp4 --preset full \
  --source release --install --device cpu --seconds 12 --run \
  --export midi,xml,pdf,wav,mp4 -o first-cover
~~~

后续转换可省略 `--install`。多轨识别结果是 `multitrack.mid`，钢琴改编结果是 `source.mid`，双手简化后的导出文件以 `piano` 命名。首次完整运行还会从上游获取分轨等辅助模型，单独执行 `--fetch` 不能保证离线运行。可在 [Full piano pipeline](https://github.com/Serpens-HBC672/Audio-Processing-Misc/actions/workflows/full-smoke.yml) 查看 12 秒测试录音的端到端检查。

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
- `--fetch` 先准备固定 Git 提交，再下载所需权重。`--install` 还会联网创建独立 CPU 环境。保留 `PIANO_MODELS` 路径不变，后续用 `choose` 可复用 `models/runtimes/`。设置了模型专属解释器时沿用已有环境，选择器不会向其中安装依赖。直接使用 `convert` 时应按[指南](headless.md)指定相同的解释器。
- `--device cuda` 会排除 CPU 专用的 Basic Pitch 和 Transkun。请先自行安装与显卡匹配的 PyTorch，设置相应的 `PIANO_*_PYTHON` 绝对路径，再用 `--fetch --run`。重量级组合可能需要数 GB 额外空间和内存。选择器显示的体积不含运行环境。
- `--list` 只统计本地文件。完整性检查和转录发生在后续步骤。要检查某个组合可以先运行 12 秒，再查看 MIDI、MusicXML 和对应音高。若失败，保留错误信息，不静默改用 Basic Pitch。
- Pop2Piano 和 YourMT3+ 直接取自上游。Transkun 权重在 Python 包内。Demucs 和 Etude 仍需按[安装指南](headless.md)准备缓存与授权检查点。Cover、SheetSage2、Perf2Score 仅供非商用。完整 Cover 的上游程序还可能自行拉取分轨、节拍、修正等数据，请查看[模型说明](model-redistribution.md)。

## 怎样判断安装成功

[CPU 回归测试](https://github.com/Serpens-HBC672/Audio-Processing-Misc/actions/workflows/model-smoke.yml)只用同一个 A4 琴键，重复 20 次。它检查实际调用、MIDI 文件头和 MusicXML 中的音符。运行 `python tests/model_smoke.py instrument` 会安装 Tsumugi 和 Perf2Score，并下载完整改编方案的所有固定文件进行离线校验。测试使用临时输入输出，模型和环境会保留在 `PIANO_MODELS` 目录下。

在[首轮回归](https://github.com/Serpens-HBC672/Audio-Processing-Misc/actions/runs/52213844295)中，Basic Pitch 和 Tsumugi 都返回 20 个 MIDI 69，MR-MT3 返回 19 个音，包含 MIDI 69 和 70。Perf2Score 成功从 Tsumugi 生成的钢琴 MIDI 制谱。这项测试无法评判整首歌的改编质量或混音中各乐器的准确率。
