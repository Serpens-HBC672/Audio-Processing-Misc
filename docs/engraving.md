# 用 MuseScore Studio 打印钢琴谱

已有未压缩的 MusicXML（`.musicxml` 或 `.xml`，score-partwise）就能打印。这个步骤只需要 Python 3.11+ 和排版程序。先进入仓库根目录。目标路径必须是尚未存在的 PDF。省略 `-o` 会使用同目录、同名的 PDF。

~~~sh
python tools/score_pdf.py score.musicxml -o piano.pdf
# 如果已经编译了 Rust 命令行
./target/release/piano pdf score.musicxml -o piano-2.pdf
~~~

## 首次使用

- 已装 MuseScore Studio 4 的用户可以直接打印。程序查找常用 Windows、macOS 安装目录和 PATH。可用环境变量 `PIANO_MUSESCORE` 或 `pdf --musescore` 指定可执行文件的绝对路径。
- Linux x86-64 和 ARM64 使用 `python tools/score_pdf.py score.musicxml --install` 可从[官方 4.7.8 发行页](https://github.com/musescore/MuseScore/releases/tag/v4.7.8)下载、校验并运行 AppImage。文件放在 `$PIANO_MODELS/tools/musescore/4.7.8/`，默认根目录为仓库的 `models/`。后续无需联网。校验不通过会停止，不会执行或覆盖该文件。
- Windows x64 和 macOS 尚未装 Studio 时，`--install` 会下载并校验官方 MSI 或 DMG，输出文件位置。用系统安装器完成安装后再执行打印命令。也可以先自行安装 Studio。日文谱面须有支持日文的字体，建议安装 Noto Serif CJK JP。
- Ubuntu 24.04 无桌面机器可以按下面的示例安装依赖。系统已有 Qt 运行库时可省去相应包。Linux 无显示服务时优先调用 Xvfb，否则尝试 Qt offscreen。

~~~sh
sudo apt-get update
sudo apt-get install -y fonts-noto-cjk poppler-utils libopengl0 libegl1 libgles2 libgl1 libxcomposite1 libxrandr2 libxtst6 libasound2t64 libpulse0 libnss3 libxkbcommon0 libxrender1 libxext6 libxi6 libxss1 libxcursor1 libxdamage1 libxfixes3 libx11-xcb1 libxcb-shape0 libxcb-xkb1 libxkbfile1 libxcb-randr0 libxcb-render0 libxinerama1 libsndfile1 libjack-jackd2-0 libpipewire-0.3-0t64 libportaudio2 libdbus-1-3 libxcb-cursor0 libxcb-icccm4 libxcb-image0 libxcb-keysyms1 libxcb-render-util0 libxcb-xinerama0 libxkbcommon-x11-0 xvfb xauth
python tools/score_pdf.py tests/assets/XML/ChoQMay-Anata-no-Koibito-ni-Naritai-Full.musicxml --install -o example.pdf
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

稳定发行版的文件名和 SHA-256 记录在 [tools/musescore.py](../tools/musescore.py)。MuseScore Studio 的[代码许可证为 GPLv3](https://github.com/musescore/MuseScore/blob/v4.7.8/LICENSE.txt)。本项目通过独立进程和文件调用，不内置其 C++ 源码或二进制。上游 [main](https://github.com/musescore/MuseScore/tree/main) 仅用于可选对照。自行按上游构建文档编译后可指定开发版绝对路径，不改变默认发行版。

~~~sh
./target/release/piano pdf score.musicxml --musescore /absolute/path/to/mscore -o candidate.pdf
~~~

升级发行版时核实各平台资产摘要，在相同的输入上保留稳定版和候选版，逐页检查图像和音符语义后再更新版本。运行 `python -m unittest tests/test_score_pdf.py` 可检查本地打印副本，不需要音频模型。
