# 命令行转换和本地模型

在仓库根目录运行。以下示例使用 Linux、Bash、Node.js 22/24、Rust stable、FFmpeg 和 ffprobe。先用自己的短录音测试。默认的 Basic Pitch 随仓库提供，导出 MIDI、MusicXML、WAV 和 MP4 不需要 Python、浏览器或桌面应用。

~~~sh
npm ci --ignore-scripts
cargo build --release --locked
piano=./target/release/piano
"$piano" convert input.mp4 -o first --seconds 30 --playable --export midi,xml,wav,mp4
"$piano" convert first/piano.mid -o second --export wav
~~~

每次指定**新的输出目录**，父目录要已存在。已有文件或上次失败留下的目录不会自动覆盖。媒体输入取第一条音轨，`--seconds` 的范围是 1–600 秒，默认 600 秒。已有 `.mid`、`.midi` 或音符 JSON 时可直接跳过转录。始终输出 `piano.mid` 和 `piano.json`，其他产物按 `--export` 选择。MP4 使用钢琴重放与落音画面，和它一起输出的 WAV 包含与画面同步的前奏留白。单独导出 WAV 保留原起音时间。

`--playable` 在转录或导入后做双手简化，每只手限制为同时最多五音、跨度最多一个八度，可能删音。它不验证指法和换位。建议先保留原始 MIDI，再单独简化一份做比较。默认 `--score kernel` 可直接生成双谱表 MusicXML，复杂节奏、拍号和分手仍需校对。

默认视频由 Rust 逐帧渲染，保留旧样式可加 `--renderer canvas`。两种样式都支持 `--no-effects`。用 `--height 1080 --fps 60` 输出 1080p60。需要限制 Basic Pitch 内存时可用 `PIANO_THREADS=1`。[性能数据及复测](cli-performance.md)。

## 更换钢琴音源

默认沿用轻量 MP3 音源。执行 `"$piano" install-samples` 后，给 `convert` 或 `choose` 添加 `--sound full` 启用 16 层 Salamander，`--sound clarity` 控制低音延音，`--sound concert` 叠加强拍和空间感。已有 MIDI 可直接换音源。[安装、踏板和力度控制、响度匹配与本地 SFZ](piano-audio.md)。

## 怎样选模型

需要按目标搭配时运行 `"$piano" choose input.mp4`。可先用 `"$piano" choose --list` 查看本地文件与各方案的适用范围。[终端选择器](model-selector.md)支持准备权重、隔离运行环境并调用下列真实参数。

| 目标 | 选项 | 要点 |
| --- | --- | --- |
| 快速检查输入和输出 | `--model basic-pitch` | 内置，CPU |
| 单人歌声转录 | `--model game`、`--model rosvot`、`--model vocalparse` | 建议先用[人声选择器](model-selector.md#单独检查人声)，可独立安装或交叉校对 |
| 人声融合与钢琴改编 | `--model tsumugi-vocal` | `choose --preset full-vocal` 还会调用 Perf2Score |
| 钢琴独奏，需区分松键和踏板 | `--model transkun` | CPU，输出单独的延音区间 |
| 单独转录混音中的某一声部 | `--model demucs-piano` 或 `--model demucs-vocals` | 分离指定音轨后交给 Basic Pitch 转录 |
| 多乐器混音转录 | [`--model yourmt3`](yourmt3.md) | 保留分轨到 source.mid，后续合并为钢琴 |
| 检查跨段乐器识别 | [`--model mr-mt3`](mr-mt3.md) | 原作者记忆模型，实验选项，单音测试中有音高偏差 |
| 从有音高的乐器或清晰音轨提取音符 | `--model tsumugi` | 使用通用转录模型，不进行整套分轨与钢琴编配 |
| 歌曲改编成钢琴 | `--model pop2piano` 或 `--model etude` | 会生成编配，不能用逐音还原原曲的标准直接解释结果 |
| 多轨转录、节拍分析、钢琴改编 | `--model tsumugi-cover` | 实验路线，初次使用还会访问上游服务获取额外权重 |
| 从钢琴演奏 MIDI 生成谱面 | `--score perf2score --export xml` | 可与转录或改编模型组合，也可直接输入已有 MIDI |

## 按需安装

下面使用 CPython 3.12。各段命令在同一终端运行。安装需要 Git 和网络，安装前请核对上游来源与权重条件。建议把环境和权重放在不同目录。`PIANO_MODELS` 默认指向仓库内的 `models/`。

~~~sh
export PIANO_MODELS="$PWD/models"
python3.12 -m venv "$PIANO_MODELS/runtime"
source "$PIANO_MODELS/runtime/bin/activate"
python -m pip install --upgrade pip
"$piano" models
"$piano" models --probe input.wav --only basic-pitch
~~~

`models` 只检查文件和部分前置条件。`models --probe` 实际截取本地音视频前 12 秒尝试转换，临时产物会清理。用 `--only` 指定一个或多个名称，任一失败时命令返回非零退出码。建议测试开头就有声音的片段。安装了多个模型也可以逐个测试，避免内存竞争。

- 已有 XML 时用 `"$piano" pdf score.musicxml -o printed.pdf`。默认使用 MuseScore Studio 4，首次可加 `--install`。已有 MIDI 时用 `"$piano" convert first/piano.mid -o printed --export pdf` 同时得到 MusicXML 与 PDF。详见[打印指南](engraving.md)。
- 使用其他环境时，`"$piano" --python /绝对路径/bin/python convert ...` 指定默认解释器。可按模型单独设置 `PIANO_GAME_PYTHON`、`PIANO_ROSVOT_PYTHON`、`PIANO_VOCALPARSE_PYTHON`、`PIANO_TSUMUGI_VOCAL_PYTHON`、`PIANO_YOURMT3_PYTHON`、`PIANO_MR_MT3_PYTHON`、`PIANO_POP2PIANO_PYTHON`、`PIANO_TSUMUGI_PYTHON`、`PIANO_TSUMUGI_COVER_PYTHON`、`PIANO_PERF2SCORE_PYTHON` 或 `PIANO_ETUDE_PYTHON`。这里必须用绝对路径，因为上游程序会切换工作目录。
- `tools/model_code.py` 按固定 Git 提交拉取源码。已有目录只校验提交和受跟踪文件，不覆盖本地修改。请**先装源码，再取权重**，尤其是 `tsumugi/checkpoints/` 位于源码目录中。若已有同名非 Git 目录，先选择一个新的 `PIANO_MODELS`，原文件无需删除。
- `tools/model_fetch.py` 优先使用本项目的模型 Release，未镜像的文件从上游获取。可用 `--source release` 或 `--source upstream` 限定来源，始终按上游权重校验 SHA-256。中断后重新执行同一命令，已完成的文件会复核。两个工具都可加 `--verify-only` 离线检查。仅使用可信目录和来源，校验固定文件不包括额外缓存和未跟踪脚本。

### 通用推理环境

只装下列模型所需的包。推理使用预训练权重，免训练。PyTorch 提供张量运算，CPU 和 GPU 需要匹配的二进制包。下面为 CPU 示例，需要 CUDA 时按 [PyTorch 安装说明](https://pytorch.org/get-started/locally/) 选择同版本的 torch 和 torchaudio。

~~~sh
python -m pip install torch==2.8.0 torchaudio==2.8.0 --index-url https://download.pytorch.org/whl/cpu
python -m pip install -r tools/requirements-inference.txt
~~~

[Transkun](transkun-piano.md) 和部分适配器此前的 CPU 短片测试用的是 torch/torchaudio 2.5.1。不同组合请先用 `--probe` 验证。下面的命令只安装推理所需部分，跳过 Transkun 自带的训练和评估依赖。

~~~sh
python -m pip install --no-deps transkun==2.0.1
"$piano" models --probe piano.wav --only transkun
~~~

[Demucs 分轨](model-redistribution.md) 仅用于已有可信研究缓存的环境。安装 `python -m pip install demucs==4.0.1` 后运行 `python tools/check_vocals.py`。它按 torch.hub 检查 `checkpoints/5c90dfd2-34c22ccb.th` 的大小和摘要。请保持 `TORCH_HOME` 在检查和推理时一致。通过后再用 `"$piano" models --probe input.wav --only demucs-piano`。

### Pop2Piano

安装 [Pop2Piano](https://huggingface.co/sweetcocoa/pop2piano) 的 Transformers 适配器与音频特征依赖。Essentia 的预编译包可用性取决于系统和 Python 版本。

~~~sh
python -m pip install -r tools/requirements-pop.txt
python tools/model_fetch.py pop2piano
"$piano" models --probe input.wav --only pop2piano
"$piano" convert input.wav -o pop --model pop2piano --export midi,wav
~~~

### Tsumugi 与 Perf2Score

下面两套可以独立安装。用 [Tsumugi](https://github.com/anime-song/tsumugi) 转录时，`source.mid` 保留上游输出。用 [Perf2Score](https://github.com/anime-song/tsumugi-piano-cover/tree/main/piano_perf2score) 生成谱面时，可直接读取已有钢琴 MIDI，跳过多轨分离。

~~~sh
python tools/model_code.py tsumugi
python tools/model_fetch.py tsumugi
"$piano" models --probe input.wav --only tsumugi

python tools/model_code.py tsumugi-piano-cover
python tools/model_fetch.py perf2score
"$piano" convert first/piano.mid -o score --score perf2score --export xml
~~~

### Tsumugi Piano Cover V2（实验）

需要上面的通用推理环境。分轨和编配分成两个子进程，分别使用 `PIANO_TSUMUGI_PYTHON` 和 `PIANO_TSUMUGI_COVER_PYTHON`，默认都用当前解释器。使用 [SheetSage2-Refined](https://github.com/anime-song/SheetSage2-Refined) 推理时需 torch 和 torchaudio 2.8 或更高版本。分轨 WAV 默认由 TorchCodec 写入。当本机 FFmpeg 共享库与 TorchCodec 0.7 不兼容时，分轨子进程会自动改用 SoundFile 写入 16 位 PCM，不改动已安装的软件包。媒体解码和视频导出仍需 FFmpeg。此路径会处理数 GB 权重，建议先单独试短音频。

~~~sh
python tools/model_code.py tsumugi tsumugi-piano-cover
python tools/model_fetch.py tsumugi cover sheet
python -m pip install librosa==1.0.1 'torchcodec==0.7.*' stem-splitter==0.0.9 chord-romanizer==0.1.23 dlchordx==1.0.5 \
  'git+https://github.com/anime-song/SheetSage2-Refined.git@edb9e7562be134aac92d1eadf5bfe868453d9386'
"$piano" models --probe input.wav --only tsumugi-cover
~~~

默认批量探测跳过这一项。上游分轨程序可能另行下载分轨、乐器修正和节拍资源，单独执行 `model_fetch.py` 无法为整套流程准备完整离线缓存。若只看到 `multitrack.mid`，说明完成了多轨转录，仍需检查编配阶段和 `piano.mid`。要联合出谱，请另外下载 `perf2score` 并传 `--score perf2score --export xml`。[Cover V2 与 Perf2Score 权重](https://huggingface.co/anime-song/tsumugi-piano-cover-v2) 和 [SheetSage2 权重](https://huggingface.co/anime-song/SheetSage2-Refined) 适用各自的非商用条件。

### Etude（独立环境）

[Etude](https://github.com/anime-song/Etude) 使用不同版本的 Transformers。此处固定为 Demucs 分轨，要求同一份经过校验的研究缓存。编译 madmom 需要 GCC、G++ 和 Python 开发头文件。下面保留通用环境，单独为该模型建环境。

~~~sh
python tools/model_code.py Etude
python3.12 -m venv "$PIANO_MODELS/etude-env"
export PIANO_ETUDE_PYTHON="$PIANO_MODELS/etude-env/bin/python"
py="$PIANO_ETUDE_PYTHON"
"$py" -m pip install torch==2.8.0 torchaudio==2.8.0 --index-url https://download.pytorch.org/whl/cpu
"$py" -m pip install numpy==2.3.5 pandas pretty-midi mido PyYAML yt-dlp transformers==4.53.3 \
  pydantic librosa demucs==4.0.1 'setuptools<81' wheel cython
CC=gcc CXX=g++ LDSHARED="gcc -shared" "$py" -m pip install --no-build-isolation --no-deps \
  'git+https://github.com/CPJKU/madmom.git@27f032e8947204902c675e5e341a3faf5dc86dae'
"$py" tools/check_vocals.py
~~~

按作者说明获取 [检查点压缩包](https://github.com/Xiugapurin/Etude/releases/download/latest/checkpoints.zip)，遵循 [权重许可 CC BY-NC-SA 4.0](https://github.com/anime-song/Etude#license)。上游 `latest` 可能变化。将下载的 `checkpoints.zip` 放在当前目录，核对该版本的 SHA-256 后再解压。若摘要不符，请暂停并核对版本。

~~~sh
echo '2788ca56e431b1636d60be27b574c8c85ce271c3a2c851330c2807e34a247f8a  checkpoints.zip' | sha256sum -c - &&
  unzip -n checkpoints.zip -d "$PIANO_MODELS/Etude"
"$piano" models --probe input.wav --only etude
~~~

确认 `Etude/checkpoints/` 下包含 `beat_detector`、`decoder`、`extractor` 和 `hft_transformer` 四个目录。CPU 跑完整编配可能较慢，短片探测成功也不代表整首歌曲的音符准确率或可弹奏性。可用 `python tests/cli_smoke.py --pdf` 单独测试导出链，避免把模型错误与制谱、编码问题混在一起。
