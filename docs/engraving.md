# 用 MuseScore Studio 打印钢琴谱

## 单文件命令行

从 [Standalone piano CLI](https://github.com/Serpens-HBC672/Audio-Processing-Misc/actions/workflows/portable-score.yml) 的成功运行页面下载对应系统的产物，解压后在终端运行。自动构建覆盖 Windows x64 和 Linux x86-64。macOS 可手动触发并勾选 `include_macos`。下载 Actions 产物需要登录 GitHub。Linux 和 macOS 解压后若缺少执行权限，先执行 `chmod +x ./piano`。也可在源码根目录用当前 Rust stable 执行 `cargo build --release --locked`，可执行文件位于 `target/release/`。

~~~powershell
.\piano.exe pdf "我的乐谱.musicxml"
~~~

~~~sh
./piano pdf score.musicxml -o score.pdf
./piano pdf score.musicxml --offline -o offline.pdf
~~~

默认引擎直接运行 Rust 打印流程与外部 MuseScore Studio。这个入口可在任意目录使用，无需 Python、Node.js、模型、仓库脚本或安装桌面前端。输入为未压缩 UTF-8 MusicXML（score-partwise，最大 32 MiB）。目标文件必须尚不存在，输出目录应支持硬链接。省略 `-o` 时在输入文件旁边生成同名 PDF。内置 [A4 样式](../tools/piano.mss)，可用 `--style` 传入自己的样式。

## 引擎管理

~~~sh
./piano engines list
./piano engines install musescore
./piano engines update musescore
./piano doctor
~~~

- 默认按顺序查找 `--musescore` 或 `PIANO_MUSESCORE` 指定的绝对路径、已缓存的锁定版本、系统安装的程序。均不可用时自动从[官方发行页](https://github.com/musescore/MuseScore/releases/tag/v4.7.8)下载。使用 `--offline` 可禁止下载，`--install` 可优先使用锁定版本。第一次下载约 135–207 MB，解包需要额外空间。
- `install` 和 `update` 都同步至当前 CLI 锁定的版本，已有正确文件时不会重复下载。更新 CLI 后各版本独立缓存。要回退，可用 `--musescore` 指定旧版本可执行文件。显式选择和系统安装的程序由用户自行信任。
- 下载器使用 HTTPS、进度显示、断点续传和 SHA-256 校验。未完成的 `.part` 留待续传。下载服务忽略 Range 时从头重下。校验失败的正式文件保持原样，请将其移出缓存后再试。`doctor` 在本地检查引擎路径及缓存，并检查常见日文字体。Windows 和 macOS 仅扫描常见字体文件名，不保证实际字形覆盖。
- 缓存目录为 `$PIANO_MODELS/tools/musescore/4.7.8`。未设置时使用系统用户缓存下的 `piano/musescore/4.7.8`，Windows 位于 `%LOCALAPPDATA%`，Linux 位于 `$XDG_CACHE_HOME`（默认 `~/.cache`），macOS 位于 `~/Library/Caches`。只使用自己可控的缓存目录。
- Windows x64 使用系统 `msiexec /a` 将 MSI 解包至缓存，企业策略可能阻止此操作。macOS 使用 `hdiutil` 只读挂载 DMG 并用 `ditto` 复制应用，仍遵守系统安全提示。Linux x86-64 和 ARM64 使用 AppImage。缺少系统库或解包受限时，可指定现有 Studio 4 可执行文件。
- 日文谱面需要系统支持对应字形，建议安装 Noto Serif CJK JP。仓库的传统 Python 入口仍可通过 `python tools/score_pdf.py score.musicxml` 运行，Windows 和 macOS 的 Python 入口需预先安装 Studio。音视频处理、模型选择器和备用引擎继续使用各自的运行环境。

- Ubuntu 24.04 无桌面机器可以按下面的示例安装依赖。系统已有 Qt 运行库时可省去相应包。Linux 无显示服务时优先调用 Xvfb，否则尝试 Qt offscreen。

~~~sh
sudo apt-get update
sudo apt-get install -y fonts-noto-cjk poppler-utils libopengl0 libegl1 libgles2 libgl1 libxcomposite1 libxrandr2 libxtst6 libasound2t64 libpulse0 libnss3 libxkbcommon0 libxrender1 libxext6 libxi6 libxss1 libxcursor1 libxdamage1 libxfixes3 libx11-xcb1 libxcb-shape0 libxcb-xkb1 libxkbfile1 libxcb-randr0 libxcb-render0 libxinerama1 libsndfile1 libjack-jackd2-0 libpipewire-0.3-0t64 libportaudio2 libdbus-1-3 libxcb-cursor0 libxcb-icccm4 libxcb-image0 libxcb-keysyms1 libxcb-render-util0 libxcb-xinerama0 libxkbcommon-x11-0 xvfb xauth
./target/release/piano pdf tests/assets/XML/ChoQMay-Anata-no-Koibito-ni-Naritai-Full.musicxml --install -o example.pdf
~~~

## 从其他输入打印

~~~sh
# 读取已有 MIDI，由内置制谱器生成 MusicXML 再打印
./target/release/piano choose performance.mid --preset midi --export xml,pdf --install --run -o print
# 音视频流程同样支持标题和歌手
./target/release/piano convert input.wav -o edition --title "作品名" --artist "演唱者" --export midi,xml,pdf
~~~

`--score` 选择音符如何转成 MusicXML。`--pdf-engine` 选择 MusicXML 如何排版。直接打印现有 XML 时引擎参数名为 `--engine`。缺少排版程序时不会自动换引擎，已有的 XML 可在环境准备好后直接用 `piano pdf` 重试。

## 版式与校对

- 默认使用 [piano.mss](../tools/piano.mss) 的 A4 大谱表样式。使用 `--style custom.mss` 比较不同边距、间距和字体。标题和演唱者来自原有 credit，也可在命令行传 `--title`、`--artist` 覆盖打印副本。
- 原 XML 保持不变。默认只在临时打印副本处理已识别的扩展和弦、导出器写在声部之后的八度指示以及可以完整对齐的左手声部。MuseScore 需要补充结构化 degree 数据，Verovio 保留原有和弦文字。需要检查原始记谱可用 `--literal` 跳过这些整理。独立节奏保留，合并前后核对每小节音高、起始位置、时值和连音线。
- 请检查首页文字、和弦扩展音、谱表间距、翻页点、八度线、踏板和尾页。对于仓库的 ChoQMay，重点看第 3、7–21、106–107 和 122 小节。[旧版失败样本和历史对照](../tests/assets/PDF/)用于回归，不能被新打印件覆盖。
- [PDF 回归工作流](../.github/workflows/score-pdf.yml)使用已有 MusicXML 和 MIDI，无需音频或模型。下载运行产物 `engraved-piano` 可逐页查看两份 PDF 和对应 PNG。自动检查不能取代人工校对。

### 为什么要核对最后一个字

在 Linux 上测试 4.7.8 时，解包该版本导出的 MSCZ 可见，performer 元数据保留了「チョーキューメイ」，但显示的副标题只有「チョーキューメ」。切换衬线和无衬线字体都没有恢复末字。在打印副本的假名末尾加零宽空格后，导入和 PDF 均保留了最后一个字。检查脚本会归一化 PDF 中的兼容汉字和零宽空格，再核对完整文字。仍然需要打开首页确认实际字形。

## 备用引擎与上游版本

~~~sh
python -m pip install -r tools/requirements-verovio.txt
python -m playwright install chromium
python tools/score_pdf.py score.musicxml --engine verovio -o browser.pdf
~~~

Verovio 6.5.0 将 MusicXML 排成 SVG，Chromium 加载 Leipzig 和日文字体后再打印。可通过 `PIANO_CHROME` 指定 Chrome。使用选择器时，`choose --install --pdf-engine verovio --export xml,pdf` 会在托管环境内安装备用依赖。如果配置了外部解释器，请自行在该环境执行上面的安装命令。此选项用于对照，版式、和弦和八度指示可能随引擎不同。安装依赖时应使用实际运行 PDF 的 Python，`PIANO_PDF_PYTHON` 可指定该解释器。

稳定发行版的文件名和 SHA-256 记录在 [Rust 引擎管理器](../cli/engines.rs) 和 [Python 兼容入口](../tools/musescore.py)。MuseScore Studio 的[代码许可证为 GPLv3](https://github.com/musescore/MuseScore/blob/v4.7.8/LICENSE.txt)。本项目通过独立进程和文件调用，不内置其 C++ 源码或二进制。上游 [main](https://github.com/musescore/MuseScore/tree/main) 仅用于可选对照。自行按上游构建文档编译后可指定开发版绝对路径，不改变默认发行版。

~~~sh
./target/release/piano pdf score.musicxml --musescore /absolute/path/to/mscore -o candidate.pdf
~~~

升级发行版时核实各平台资产摘要，在相同的输入上保留稳定版和候选版，逐页检查图像和音符语义后再更新版本。运行 `cargo test --locked` 和 `python -m unittest tests/test_score_pdf.py` 可检查本地打印副本，不需要音频模型。
