# Audio Processing Misc

从音频、视频或已有 MIDI 生成钢琴 MIDI、MusicXML、PDF、WAV 和落音 MP4。主入口是本地命令行，一次转换可输出多种格式。默认包含 Basic Pitch，导出视频无需安装桌面应用或启动网页。

本分支提供 [Audio-Fidelity 实验 1](docs/audio-fidelity.md)。显式使用 `--preset audio-fidelity`，由 GAME、ROSVOT 与 RMVPE 在 Cover V2 之前重建人声参考轨，无需歌词。

## 已有 MusicXML 时直接打印

从 [Standalone piano CLI](https://github.com/Serpens-HBC672/Audio-Processing-Misc/actions/workflows/portable-score.yml) 下载对应系统的构建产物并解压，或用 `cargo build --release --locked` 编译。默认打印可以脱离仓库运行，不需要 Python 或 Node.js。首次缺少引擎时自动下载校验官方 MuseScore Studio。系统库、字体、缓存和离线选项见[打印指南](docs/engraving.md)。

~~~sh
# Windows PowerShell 使用 .\piano.exe
./piano pdf score.musicxml -o score.pdf
~~~

## 快速开始

在仓库根目录安装 Node.js 22/24、Rust stable 和 FFmpeg 后运行。下面使用 Bash，输出目录必须是新目录。

~~~sh
npm ci --ignore-scripts
cargo build --release --locked
./target/release/piano convert input.mp4 -o take1 --playable --export midi,xml,wav,mp4
~~~

- [命令行指南与可选模型](docs/headless.md)介绍 PDF 依赖、模型安装、校验和试跑。输入音视频默认取第一条音轨的前 600 秒。先用 `--seconds 15` 试一小段。
- 多乐器混音可试 [YourMT3+](docs/yourmt3.md) 或实验性的 [MR-MT3](docs/mr-mt3.md)。钢琴改编可试 Pop2Piano 或 Etude。多轨转录、双手简化与生成式改编各有用途，结果请试听校对。
- [性能与验证](docs/cli-performance.md)说明线程上限、原生渲染和回归命令。未启用外部模型或 PDF 时无需安装 PyTorch 或 Python。

## 按用途选择模型

在仓库根目录构建上面的 `piano` 后，安装 Python 3.12 即可打开终端选择器。它会按输入格式和设备筛选方案，列出转录、改编、双手简化与制谱步骤，最后选择预览、安装或转换。

~~~sh
./target/release/piano choose input.mp4
./target/release/piano choose --list
./target/release/piano choose input.mp4 --preset instrument --source release --install --run --seconds 15 -o take2
~~~

[模型权重 Release](https://github.com/Serpens-HBC672/Audio-Processing-Misc/releases/tag/models-v1) 提供 MR-MT3、Tsumugi、Piano Cover V2、SheetSage2 和 Perf2Score 的固定权重与配置。Basic Pitch 随仓库提供。选择器按需取文件，可使用 [模型组合、依赖和使用条件](docs/model-selector.md) 中的命令直接运行。完整改编还需独立的分轨等资源。

[Lyrics-Fidelity 实验预设](docs/lyrics-fidelity.md)支持本地计时歌词。中文和英文可用 STARS 检查词边界与音高，日语使用行时间和 RMVPE 基频。只在显式选择该预设时启用。

[人声转录与校对](docs/model-selector.md#单独检查人声)可使用 GAME Large、ROSVOT 和 VocalParse，首次按需从上游取权重。已有独唱文件可直接试下面的命令。只有混音时可用 `full-vocal` 导出人声轨，Full 系列默认保留原始复音。单主唱混音可用 [full-lead](docs/model-selector.md#单主唱混音的旋律保护) 复核同一条分离人声，在伴奏较强时轻微提升唯一匹配的旋律音。主唱和器乐都重要时，试用 [Full-Fidelity](docs/model-selector.md#编曲风格与演奏方式)。它分别检查人声和器乐旋律，默认保留完整演奏。首次安装需要下载模型，仅限非商用。

~~~sh
./target/release/piano choose song.mp3 --preset full-fidelity --device cpu --install --run --export midi,wav -o song-B
./target/release/piano convert song-B/source.mid --fidelity-guide song-B/fidelity-guide.json --playable --export midi,wav -o song-A
~~~

第二条命令直接从同一份编曲生成双手版。结合两份 `fidelity-report.json` 查看人声、器乐分别保留了哪些音。

~~~sh
./target/release/piano choose vocals.wav --preset vocal-check --install --run --seconds 15 --export midi,xml
~~~

## 兼容入口

[旧网页版](https://serpens-hbc672.github.io/Audio-Processing-Misc/)、本地工作室和既有 Windows 便携版仍可单独使用。下文仅适用于这些旧入口。

## 本地钢琴工作室（源码启动）

先读 [钢琴工作室需求与验收](docs/钢琴工作室需求与验收.md)：在仓库根目录按说明安装 Python、Node.js 和 FFmpeg，执行 `npm --prefix desktop ci --ignore-scripts`、`node desktop/stage.cjs`、`python -m pip install -r tools/requirements-studio.txt`，再用 `python tools/studio.py` 启动。浏览器打开终端显示的回环地址。**网页版和 Windows 便携版不包含本机 Python 后端。**

可选连贯的器乐主旋律草稿或最强音对照，默认继续保留原音符。琴谱支持编辑曲名与作曲者。导入 MIDI 后，在“播放与导出”可下载带钢琴声的 16:9 MP4。

- 更新旧工作室后，重新运行 `node desktop/stage.cjs` 并重启 Python 服务。网页、桌面版和本地工作室的打包版本都包含 [Salamander Grand Piano](docs/licenses/Salamander.txt)（Alexander Holm，CC BY 3.0）30 个采样。首次播放时自动加载，也可提前点“加载采样”。选择“合成器（轻量）”可节省资源。
- 在“钢琴键盘”选择纯净卷帘、左上角歌曲信息或带进度条的顶部通栏，填写歌曲名与歌手 / 演奏者。两个字段独立于琴谱。推荐在本机安装思源宋体或 Noto Serif CJK SC，缺少时使用系统宋体或衬线字体。
- 本地工作室使用同一套浏览器音源渲染试听和视频声音，将 44.1 kHz 双声道 PCM 发送到本机回环地址。仅传音符的旧 JSON 接口仍可用合成音色。长曲会占用额外内存。

训练权重的许可和使用条件参见 [模型清单](docs/model-redistribution.md)；研究用分轨权重不打包、不自动下载。另见 [真实声乐＋钢琴反例](docs/swd-benchmark.md)。

## Windows x64：便携版下载

1. 打开 [v0.2.0 Release](https://github.com/Serpens-HBC672/Audio-Processing-Misc/releases/tag/v0.2.0)，下载 Windows x64 便携版 ZIP 和 `SHA256SUMS.txt`。[查看更新记录](CHANGELOG.md)。
2. 按[打包说明](docs/windows-release.md)核对 SHA-256，再解压 ZIP。EXE 未签名，Windows 可能提示未知发布者。
3. 双击 `Audio-Processing-Misc-Piano-Windows-x64-Portable.exe`。许可和编码器源码随 ZIP 提供。

便携版可离线转写、试听和导出音频与琴谱，无需安装 Node.js、Python 或浏览器。MP4 视频渲染需要启动本地钢琴工作室。Transkun 和 Demucs 需单独配置。当前没有 Android APK。

## 从音频到琴谱

1. **导入**：选择 MP3、WAV、FLAC、Ogg/Opus、M4A、带音轨的 MP4 或 WebM，解码后点击「分析音符」；已有 `.mid` / `.midi` 时，直接导入并点击「加载 MIDI」。
2. **试听和修正**：点击「播放结果」，在音符时间轴上检查节奏、漏音和误报；可用「新增音符」「删除所选音符」校对，也可逐音指定左手、右手或保留未分配。顶部「当前 N 音」随编辑、撤销和重做更新；「导入 N 音」指最初载入的数量。需要更容易弹的版本时，可勾选「两手简化（仅 Basic Pitch）」，原始识别结果仍可保留。钢琴落音按音高配色，触键时有发光、粒子和薄雾，动效可关闭。
3. **出谱**：在「琴谱视图」检查双谱表、节奏和小节，修改后点「重新渲染琴谱」。已有 MIDI 的调号、拍号、速度变化会保留；弱起和反复可按需填写，不会自动推断。如果有小节中途转调，MusicXML 保存准确位置；图像预览和 PNG/PDF 可能把调号画在小节开头，界面会提示。
4. **导出**：用 MIDI / MusicXML 继续编辑；「琴谱」页可直接导出 MusicXML，也可导出 PNG 或多页 PDF。

## 适用范围

- 钢琴独奏可以在命令行选用 [Transkun 精转（本地可选）](docs/transkun-piano.md)，分别导出松键和延音踏板；默认模型不变。
- 直接转写优先用 Basic Pitch；YIN / FFT-HPS 更适合单主旋律。识别在后台执行，可取消，音频不会上传到模型服务。
- 有人声和伴奏的混音更容易多报、漏报。可在命令行用可选的 Demucs 钢琴／人声分轨做对照；分轨只能帮助定位原声部，不能把任意歌曲自动编成双手谱。
- 双手简化限制每手同时音数和跨度，不保证指法或演奏难度。已在 Windows Actions 用合成 WAV 验证 EXE 启动、识别、出谱及 PNG/PDF 导出；已抽测一首真实人声混音的主唱音高；真实复杂歌曲的端到端成谱、移动真机的性能仍待验收。

## 本地开发

[网页模块与共享代码](web/README.md)列出了各目录的职责和验证命令。在仓库根目录启动静态服务器，再打开 `http://localhost:8000/index_optimized_v6.html`。直接运行源码时，六个浏览器依赖从锁定版本的 CDN 地址加载并校验完整性；Pages 使用构建时锁定的本地副本。离线使用优先选 Windows 便携版。

```sh
python3 -m http.server 8000
# 在另一终端，安装上述工作室依赖，确认 FFmpeg 可用，再运行回归测试
ffmpeg -version
python -m unittest tests/test*.py
node --test tests/*.test.cjs
# 构建并验证 Pages 子路径（默认 Chrome，也可设 CHROMIUM 指定浏览器）
node desktop/stage.cjs --pages
node desktop/pages-smoke.cjs
```

- [音频模型取舍、基准和复测命令](docs/transcription-refactor.md)
- [制谱内核、已支持的谱面信息和限制](docs/score-roadmap.md)
- [落音特效、性能策略和开源来源](docs/piano-impact.md)
- [Windows 构建、验证和第三方许可说明](docs/windows-release.md)
- [真人录音混音对照与评分工具](docs/real-audio-benchmark.md)
- [可选的音符时值修正实验](docs/piano-duration-eval.md)
- [双手钢琴编配试验：单旋律＋明确和弦](docs/piano-arrangement.md)
- [音频和弦草稿：先试听校对，再生成双手编配](docs/chord-draft.md)
- [真实人声混音的旋律基准与分轨对照](docs/vocal-mix-benchmark.md)
- [人工确认的和声变化如何进入双手编配](docs/arrangement-annotation-check.md)
- [从歌曲或视频生成可审核的双手编配草稿](docs/song-to-piano.md)
