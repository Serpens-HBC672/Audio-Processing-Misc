# 《千本樱 - 初音ミク》Full-Fidelity 转录导出与 GPU/CPU 实测报告

> 本报告记录在本地 Windows 笔记本上，不修改仓库源码、模型参数或现有资产的前提下，对 `tests/assets/MP3/千本樱 - 初音ミク.mp3` 执行完整 `full-fidelity`（含 `--verify-with yourmt3,transkun`）A/B 双版本转录、制谱与 1080p60 导出的真实过程、GPU/CPU 实际调度情况、定量指标与人工验收结论。

---

## 一、测试概览与运行环境

| 项目 | 实际值 |
| --- | --- |
| 测试源码 Commit | `dcadb98a583b0bfb4bfdf829868343b8363c0198`（`main`） |
| 归档基线 Commit | `eaee4b1`（推送前 `git merge --ff-only origin/main` 对齐） |
| 输入音频 | `tests/assets/MP3/千本樱 - 初音ミク.mp3`（`242.893s`，`9,718,723` 字节） |
| 标题 / 歌手 | `千本樱` / `初音ミク`（原测试说明写作 `初音未来`，仓库实际文件名为片假名 `初音ミク`） |
| 预设与参数 | `--preset full-fidelity --device auto --verify-with yourmt3,transkun`（保留默认 `fidelity` 生成参数：`source_cfg=2.5`, `temperature=0.8`, `top_p=0.85`, `dynamics=1.0`, `density=1.0`, `fill=-0.5`, `seed=0`；`PIANO_GAME_LANGUAGE=ja`） |
| 操作系统与工作盘 | Windows x64，所有仓库、模型权重、虚拟环境与缓存均置于 `E:\apm-test\`（`C:\` 初始仅剩 `32.55 GB`） |
| CPU | Intel Core i5-11400H（6 核 12 线程 @ 2.70 GHz） |
| GPU | NVIDIA GeForce RTX 3050 Laptop GPU（**`4,096 MiB` 显存**，驱动 `581.80`） |
| 内存 | `15.84 GB`（桌面闲置约 `7 GB` 可用；`tsumugi` 阶段最低可用约 `1.05 GB`） |
| 工具链 | Rust `1.101.0`（`piano 0.3.0` release `--locked`）、Python `3.12.10`、Node.js `v26.15.1`（`@napi-rs/canvas 0.1.80`）、FFmpeg/FFprobe `9.1-full_build`、MuseScore Studio `4.7.8`（便携版校验通过，检测到日文字体）、VS 2022 Build Tools `17.14.47`（Win11 SDK `10.0.26100`） |

---

## 二、搭建过程、实测问题与 GPU/CPU 调度情况

### 2.1 模型获取与离线校验
- 使用仓库原生 `tools/model_code.py` 与 `tools/model_fetch.py` 拉取并离线校验全部 3 个固定提交源码与 7 组模型权重（`--verify-only` 全部通过，已校验权重未重复下载）：
  - 源码：`ROSVOT @ 3c8332bf`、`tsumugi @ f97690a3`、`tsumugi-piano-cover @ 7f25c706`
  - 权重：`tsumugi`、`cover`、`sheet`（4 分片合并校验）、`perf2score`、`game`、`rosvot`、`yourmt3`
- 期间 `cover-model.safetensors`（486 MB）首次下载遇瞬时断流触发 `SHA256 mismatch`，原生工具拒绝落盘并在单次重试后校验通过。
- `stem-splitter`（`stem_splitter.pt`, 350 MB）与 Tsumugi 子权重（bass/drums/guitar/other/vocal_harmony、instrument refinement、velocity、beat/chord/key）在首次运行时由上游自动拉取完成。

### 2.2 纯 GPU 15 秒试跑与 4 GB 显存 OOM 实录
首次尝试让所有可 GPU 化的阶段都走 CUDA（仅 `Transkun` 保持 CPU）：
- **成功跑通**：`stem-splitter` 分轨（`cuda`，`libtorchcodec` DLL 未加载时 `cover_worker.py` 自动回退 `SoundFile` 写 WAV）、6 轨 `Tsumugi` 转录（`cuda`）、乐器细化 / 力度预测 / 节拍和弦预测（`cuda`）。
- **明确报错中止**：在 `SheetSage2-Refined` 人声旋律融合阶段发生显存不足（仅差 `20 MiB`）：
  ```text
  Predicting vocal melody with SheetSage2-Refined...
  Loading SheetSage2-Refined melody head on cuda ...
  Warning: SheetSage2-Refined vocal melody fusion skipped due to error; falling back to tsumugi vocals:
  CUDA out of memory. Tried to allocate 20.00 MiB. GPU 0 has a total capacity of 4.00 GiB of which 110.01 MiB is free.
  2.90 GiB allowed; Of the allocated memory 2.88 GiB is allocated by PyTorch, and 23.13 MiB is reserved by PyTorch but unallocated.
  ...
  RuntimeError: SheetSage2 vocal fusion did not run. See upstream warnings or use --preset full
  ```
- 仓库的防静默降级保护生效：`tools/cover_worker.py` 直接抛出 `RuntimeError` 中止，未静默跳过人声融合，也未退回 Basic Pitch。
- `nvidia-smi` 显示当时桌面应用占用了约 `710 MiB` 显存（空闲 `3,255 MiB`）；同时考虑到后续 `cover_generate.py` 会在同一进程内同时加载 `Cover V2` 与 `SheetSage2`，`4 GB` 显存极易再次 OOM。

### 2.3 最终采用的混合 GPU/CPU 分工（零源码改动）
使用仓库原生的 `--device auto`（避免 `--device cuda` 拦截 CPU 专用的 `Transkun`）配合分模型解释器环境变量 `PIANO_*_PYTHON`，形成 6 个独立 Python 3.12 虚拟环境：

| 阶段 / 模型 | 虚拟环境 | 实际运行设备 | 说明 |
| --- | --- | --- | --- |
| `stem-splitter` + `Tsumugi`（6 轨/细化/力度/和弦） | `cover-cpu`（`torch 2.8.0+cpu`） | **CPU** | 与 `SheetSage2` 同进程，避免 4 GB 显存 OOM |
| `SheetSage2-Refined`（人声融合 + 节拍/旋律） | `cover-cpu`（`torch 2.8.0+cpu`） | **CPU** | 4 GB 显存实测 OOM，切换 CPU 后稳定完成 |
| `Piano Cover V2`（`fidelity` 生成） | `cover-cpu`（`torch 2.8.0+cpu`） | **CPU** | 与 `SheetSage2` 同进程调用 |
| `GAME Large 1.0.3` | `game-cuda`（`onnxruntime-gpu==1.22.0`） | **GPU（`CUDAExecutionProvider`）** | Windows cp312 PyPI 无 `1.22.1`，使用同系 `1.22.0`；将 `cover-cuda\Lib\site-packages\torch\lib` 加入 `PATH` 提供 CUDA/cuDNN DLL，单测确认 `bd2dur.onnx` 以 `CUDAExecutionProvider` 加载 |
| `ROSVOT`（含 RMVPE / RWBD） | `rosvot-cuda`（`torch 2.8.0+cu126`） | **GPU（CUDA）** | `torch.cuda.is_available() == True`，`--device auto` 执行 |
| `YourMT3+` | `yourmt3-cuda`（`torch 2.8.0+cu126`） | **GPU（CUDA）** | 日志明确输出 `Model loaded successfully on cuda`，推理 119 段检出 `9,695` 原始音符 |
| `Transkun 2.0.1` | `transkun-cpu`（`torch 2.8.0+cpu`） | **CPU** | 按仓库设计固定 CPU，对分离钢琴轨复核 |
| `Perf2Score`（制谱） | `cover-cuda`（`torch 2.8.0+cu126`） | **GPU（CUDA）** | 154 小节 `piano.musicxml` 约 `202.53s` |
| `MuseScore Studio 4.7.8`（PDF） | 便携版 CLI | **CPU** | 原生 Rust 调用导出 A4 PDF |
| 音源混音 + 原生落音 MP4 | Rust CLI + FFmpeg `libx264` | **CPU** | 1080p60 渲染速度 **`328.4 fps`**（B 版）/ **`285.6 fps`**（A 版） |

> 注：30 秒试跑时发现，原曲 `00:00–00:30` 为纯器乐前奏（`00:31` 初音才入唱），`Tsumugi` / `SheetSage2` / `GAME` / `ROSVOT` 四路一致判定 `is_instrumental_song: true`（0 人声音符）。同时发现直接用 `piano convert source.mid` 跑 A 版时，因目录内缺少 `cover/input.sheetsage.json` 与 `multitrack.mid`，`Perf2Score` 会丢失节拍网格与和弦符号（退化为 `2/4 Swing` 误标）。因此全曲 A 版严格遵循仓库 `tests/studio_compare.py` 的既有惯例：先复用 B 版 `source.mid` + `fidelity-guide.json` 生成 MIDI/WAV/MP4，再复制 `cover/input.sheetsage.json` 与 `multitrack.mid` 后调用 `Perf2Score` 与 `MuseScore Studio` 出谱。

---

## 三、全曲运行耗时拆解

### B 版（完整演奏，关闭双手简化）
总耗时：**`3,218.07s`（53 分 38 秒）**（数据来自 `run.json`）：

| 阶段 | 耗时 | 占比 |
| --- | ---: | ---: |
| `decode`（解码为 44.1 kHz WAV） | `0.30s` | <0.1% |
| `transcription`（CPU 分轨 + 6 轨 Tsumugi + SheetSage2 融合） | `2,297.19s`（38m17s） | 71.4% |
| `review`（GAME / ROSVOT / YourMT3+ GPU + Transkun CPU） | `358.63s`（5m59s） | 11.1% |
| `load`（Cover V2 加载） | `1.86s` | 0.1% |
| `prepare`（SheetSage2 特征与节拍） | `126.94s`（2m07s） | 3.9% |
| `fidelity`（Cover V2 生成） | `175.16s`（2m55s） | 5.4% |
| `export`（Perf2Score `202.53s` + PDF + 混音 `1.12s` + 1080p60 MP4） | `250.93s`（4m11s） | 7.8% |

- 渲染统计：`14,425` 帧 @ **`328.4 fps`**（约 44 秒完成 4 分钟 1080p60 视频）。

### A 版（双手简化 `--playable`，零重推理）
- 总耗时：**约 `4 分 17 秒`**（直接复用 B 版 `source.mid`、`fidelity-guide.json`、`cover/input.sheetsage.json` 与 `multitrack.mid`）。
- 渲染统计：`14,425` 帧 @ **`285.6 fps`**，混音 **`1.10s`**。

---

## 四、双线复核与定量指标

### 4.1 全部 9 路独立观测（`fidelity-guide.json`）

| 角色 | 观测来源 | 音符数 |
| --- | --- | ---: |
| 人声（4 路） | `game` / `rosvot` / `voice` / `sung` | `506` / `498` / `588` / `508` |
| 器乐与低音（5 路） | `played` / `band` / `bass` / `yourmt3` / `transkun` | `703` / `6,773` / `1,083` / `6,384` / `3,070` |

### 4.2 人声融合、双模型核对与 Cover V2 同步指标
- **`vocal-fusion.json`**：`is_instrumental_song: false`，`active_vocal_seconds: 131.63`，`vocal_p95_dbfs: -9.77`；SheetSage2 `1,211` 音 → 保留主唱 `509`、剔除器乐 `702`、救回演奏 `1`；Tsumugi `894` 音 → 剔除重复主唱 `528`、晋升和声 `76`、保留和声 `289`；最终 `melody: 509`、`harmony: 362`。
- **`vocal-review.json`**：`GAME 506`、`ROSVOT 498`、`eligible 241`、`timing_only_accepted 39`、`flags 307`（`onset: 189`, `duration: 175`, `more_game_attacks: 129`, `pitch: 134`, `more_rosvot_attacks: 54`, `game_only: 4`, `rosvot_only: 4`）。
- **Cover V2 同步指标**：`onset_sync: 0.9701`、`drift_std_ms: 0.0`、`melody_top: 0.9862`、`melody_late: 0.0138`、`melody_top_ss: 0.9595`、`melody_late_ss: 0.0281`。

### 4.3 `fidelity-report.json` B 版与 A 版对比

| 指标 | B 版（`complete`，`3,327` 音，删 `0`） | A 版（`playable`，`3,305` 音，删 **`22`**） |
| --- | --- | --- |
| **Vocal**（`528` anchors） | unique **`209`** + ctx **`20`**（exact `140`, `p95=65ms`, 音程保持 `178/182`），amb `267`，miss `32`，`worst_5s=0.0`，`p10_5s=0.0` | unique **`210`** + ctx **`20`**（exact `142`, `p95=65ms`, 音程保持 `176/179`），amb `264`，miss `34`，`worst_5s=0.0`，`p10_5s=0.0` |
| **Instrument**（`1,205` anchors） | unique **`790`**（exact `594`, `p95=22ms`, 音程保持 `552/622`），amb `181`，miss `234`，`worst_5s=0.053`，`p10_5s=0.273` | unique **`790`**（exact `594`, `p95=22ms`, 音程保持 `550/621`），amb `178`，miss `237`，`worst_5s=0.053`，`p10_5s=0.273` |
| **Bass**（`1,083` anchors） | unique **`603`**（exact `332`, `p95=24ms`, 音程保持 `206/384`），amb `83`，miss `397`，`worst_5s=0.0`，`p10_5s=0.333` | unique **`600`**（exact `332`, `p95=24ms`, 音程保持 `206/380`），amb `83`，miss `400`，`worst_5s=0.0`，`p10_5s=0.333` |
| **复核动作（简化前）** | `vocal`: kept `204`, lifted **`25`**, amb `267`, miss `32`；`instrument`: kept `679`, lifted **`111`**, amb `181`, miss `234`；`restored: 0` | 同源复用（双手简化仅删 `22` 音） |

---

## 五、音视频与 PDF 实测验收评价

### 5.1 MP4 技术校验
- B 版：`h264 1920x1080 @ 60/1 fps`、`aac 44100 Hz 2ch`、视频/音频时长均为 `240.416667s`、`47,094,858` 字节；`ffmpeg -v error -xerror -f null -` 返回 **`0`**（零解码错误）。
- A 版：`h264 1920x1080 @ 60/1 fps`、`aac 44100 Hz 2ch`、视频/音频时长均为 `240.416667s`、`46,812,895` 字节；`ffmpeg -v error -xerror -f null -` 返回 **`0`**（零解码错误）。

### 5.2 听感与演奏自然度评价
对 B 版成品进行了分段落实际观看与试听（覆盖前奏、主歌 1、副歌 1、间奏、主歌 2、副歌 2、转调尾声）：
- **亮点**：
  - 前奏（`00:01–00:31`）与间奏高速十六分音符（`01:21–01:34`）颗粒清晰、推进紧实，几乎听不到杂音或误触发。
  - 主歌 1（`00:32` 入唱）和主歌 2（`01:36`）的人声线条非常清晰地浮在伴奏上方；副歌 1（`00:58`）与副歌 2（`02:00`）八度展开饱满、层次明确。
  - `03:20` 转 E 小调升调后的尾奏及 `03:58` 终止和弦收束干脆自然，整体接近可直接演奏的完整改编谱。
- **诚实记录的不足**：
  - `vocal` 的 `ambiguous` 计数较高（`267/528`），且存在局部 `worst_5s=0.0`（副歌八度加厚和双声部重叠区容易产生歧义候选），不能把“运行成功”等同于逐音零误差。
  - `02:24–02:28` 节奏急停段听感略偏干脆；前奏开头 1–2 小节相比原曲失真吉他齐奏略显清淡。
  - 简体字 `樱`（`U+6A31`）在当前 Windows 衬线字体回退下显示为偏日文/繁体的 **`櫻`** 字形（清晰可读、无乱码）；歌手名 **`初音ミク`**（含末字 `ク`）在视频左上角与 PDF 标题区均完整居中无裁切。

### 5.3 PDF 制谱实看检查（MuseScore Studio `4.7.8` + `Perf2Score`）
- **B 版与 A 版均为 `7` 页 A4、`154` 小节**，均通过 `tests/studio_compare.py` 惯例注入了 `cover/input.sheetsage.json` 与 `multitrack.mid`。
- **首页**：`♩ = 155`、D 小调（1 降号）、`2/4` 弱起转 `4/4`、和弦符号（`Dm`, `G`, `Am`, `B♭M7`, `C`, `Dm7add11`, `Dm7`, `B♭`）、`8vb` 虚线框、`Ped.` 踏板线与三连音标记均清晰无重叠；第 7 页正确转调至 E 小调（1 升号）并以双竖线收尾。
- **版式小瑕疵**：B 版第 7 页仅余 3 小节（1 行）；A 版第 7 页第 150–154 小节中，第 154 小节单独落到第二行，属于轻微尾页稀疏，不影响正常读谱。

---

## 六、归档文件清单

本次归档包含以下 20 份成品资产 + 本报告（均小于 `100 MB`；模型权重、虚拟环境、缓存、分离音轨和临时目录均保留在仓库外 `E:\apm-test\`，未入库）：

- **MIDI**（`tests/assets/MIDI/`）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-multitrack.mid`（`74,411` B）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-source.mid`（`29,254` B）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-B.mid`（`31,686` B）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-A.mid`（`31,507` B）
- **MP4**（`tests/assets/MP4/`）
  - `千本樱 - 初音ミク - Full-Fidelity B Complete.mp4`（`47,094,858` B）
  - `千本樱 - 初音ミク - Full-Fidelity A Playable.mp4`（`46,812,895` B）
- **WAV**（`tests/assets/WAV/`）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-B.wav`（`42,409,544` B）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-A.wav`（`42,409,544` B）
- **MusicXML**（`tests/assets/XML/`）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-B.musicxml`（`1,088,807` B）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-A.musicxml`（`1,085,076` B）
- **PDF**（`tests/assets/PDF/`）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-B.pdf`（`222,537` B）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-A.pdf`（`222,764` B）
- **JSON 分析报告**（`tests/assets/JSON/`）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-Run.json`（`5,394` B）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-Vocal-Fusion.json`（`690` B）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-Vocal-Review.json`（`108,123` B）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-Fidelity-Guide.json`（`1,532,694` B）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-B-Fidelity-Report.json`（`498,164` B）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-A-Fidelity-Report.json`（`498,162` B）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-B-Piano.json`（`354,469` B）
  - `Senbonzakura-Hatsune-Miku-Full-Fidelity-A-Piano.json`（`400,353` B）
- **本报告**
  - `docs/senbonzakura-full-fidelity-report.md`
