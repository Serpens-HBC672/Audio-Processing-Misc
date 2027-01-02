# Audio-Fidelity 实验 #1 问题报告（Windows GPU/CPU 实测）

本报告记录在分支 `Experiment/TestNew-#1`（`e52d547afca8aa69367c36c985f17c5b49227e3b`）上使用《悪魔の子 - ヒグチアイ》完整跑通 `audio-fidelity` 预设并导出 `Playable + Lite + 1080p60`（`.mid` / `.mp4`）过程中发现的全部缺陷、根因证据与修复建议。

---

## 1. 测试环境与问题总览

- **测试分支 / Commit**：`Experiment/TestNew-#1` @ `e52d547afca8aa69367c36c985f17c5b49227e3b`
- **测试音频**：`tests/assets/MP3/悪魔の子 - ヒグチアイ.mp3`（`227.68s`）
- **运行参数**：`--preset audio-fidelity --language ja --device auto --playable --sound lite --height 1080 --fps 60 --export midi,mp4`
- **最终成品归档（`main`）**：commit `f1c1eb29dd4291ae8d4109f6e7b8443d90a00a10`
  - `tests/assets/MIDI/悪魔の子 - ヒグチアイ - Audio-Fidelity A Playable - Lite.mid`（`18,776` bytes）
  - `tests/assets/MP4/悪魔の子 - ヒグチアイ - Audio-Fidelity A Playable - Lite.mp4`（`31,417,264` bytes）
- **硬件与软件环境**：
  - OS：Windows
  - CPU / RAM：Intel Core i5-11400H（6C/12T）/ 15.84 GB RAM
  - GPU：NVIDIA GeForce RTX 3050 Laptop GPU（4096 MiB VRAM，Driver `581.80`，`cu126`）
  - Python：`3.12.10`；PyTorch：`2.8.0+cu126` / `2.8.0+cpu`；`symusic==0.6.0`；`onnxruntime-gpu==1.22.0`
  - Node.js：`v26.15.1`；Rust：`1.101.0`
- **上游依赖检出**：
  - `tsumugi` @ `f97690a37ee22d6bad0074bd0723cf6587758002`
  - `tsumugi-piano-cover` @ `7f25c70680cdeefc7fdcb340aad5bafaa48060bb`
  - `ROSVOT` @ `3c8332bf43adae35f6e4d64971862f2f6139b310`
  - `STARS` @ `f0e43e96cfe953f71a6cf9efd8b908b2c9d7e167`

### 问题清单总表

| 编号 | 级别 | 模块 / 位置 | 摘要 | 影响 |
|---|---|---|---|---|
| 1a | **P0** | `tools/gpu_plan.py:172` → `stem_splitter/transformer.py:16-19` | CPU 回退设置 `CUDA_VISIBLE_DEVICES=""`，Windows 下 `is_available()==True` 且 `device_count()==0` | `tsumugi` 在 `cover-cuda` 环境按 CPU 调度时 7s 即崩溃 |
| 1b | **P0** | `tools/gpu_plan.py:172` → `tools/vocal_worker.py:88` | 同一 `CUDA_VISIBLE_DEVICES=""` 根因导致 ROSVOT CPU 补丁被绕过 | `rosvot` 在显存不足退回 CPU 时于第 ~37 分钟崩溃 |
| 1c | 潜在 | `tools/cover_generate.py:21` | 仅检查 `torch.cuda.is_available()`，未检查 `PIANO_STAGE_DEVICE` 与 `device_count()` | 在 `CUDA_VISIBLE_DEVICES=""` 的 CUDA 环境中可能误选 `cuda` |
| 2 | **P0** | `PianoTokenizer.events_to_score` / `tools/cover_generate.py:77` → `tools/prepare.mjs:48` | 弱起小节产生负时间 `CC64=127`，经 `symusic==0.6.0` `dump_midi()` 回绕为 `tick=134,243,517`（约 49.8 小时） | 全推理（约 41 分钟）完成后在导出阶段被 `Invalid control event` 阻断 |
| 3 | **P1** | `tools/gpu_plan.py:107`（被 `tools/model_setup.py:112,210` 调用） | `probe(..., game=True)` 无条件先 `import torch` | 仅安装 `onnxruntime-gpu` 的旧版/自定义 `game-cuda` 环境被降级到 CPU |
| 4 | **P2** | `tools/gpu_plan.py:19-20` 与流水线体验 | 4 GB 显存笔记本下 `FREE_MIB["lyrics"]=2400`（纯 RMVPE 场景偏保守）及长流程无断点续跑 | `lyrics` 被踢回 CPU；排查两处 P0 缺陷需重跑或手动绕过 |

---

## 2. P0 问题 1：Windows + PyTorch `2.8.0+cu126` 下 `CUDA_VISIBLE_DEVICES=""` 击穿 CPU 回退

### 共同根因

`tools/gpu_plan.py:172` 在将任务调度到 CPU 时传入空字符串 `CUDA_VISIBLE_DEVICES=""`：

```python
child = dict(env, CUDA_VISIBLE_DEVICES=card["uuid"] if device=="cuda" else "",
             PIANO_STAGE_DEVICE=device, PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1")
```

在 Windows + PyTorch `2.8.0+cu126` 实测复现结果：

| 环境变量设置 | `torch.cuda.is_available()` | `torch.cuda.device_count()` | `torch.cuda.is_bf16_supported()` |
|---|---|---|---|
| `CUDA_VISIBLE_DEVICES=""` | **`True`** | **`0`** | 抛 `AssertionError: Invalid device id` |
| `CUDA_VISIBLE_DEVICES="-1"` | `False` | `0` | N/A（正确进入 CPU 分支） |

由于多处代码只判断 `torch.cuda.is_available()`，空字符串导致它们误判 GPU 可用，在 CUDA 虚拟环境中按 CPU 调度时直接崩溃。

### 症状 1a：`tsumugi` 在 `cover-cuda` 环境按 CPU 调度时崩溃

- **日志证据**：`[tsumugi] cpu attempt 1`，运行 `7.187s` 后 `returncode=1`。
- **堆栈**：
  ```text
  File "...\stem_splitter\transformer.py", line 19, in choose_low_precision_dtype
    if torch.cuda.is_bf16_supported():  # PyTorch 2.1+
  File "...\torch\cuda\__init__.py", line 201, in is_bf16_supported
    if cuda_version is not None and torch.cuda.get_device_properties(device).major >= 8:
  File "...\torch\cuda\__init__.py", line 619, in get_device_properties
    raise AssertionError("Invalid device id")
  AssertionError: Invalid device id
  ```
- **原因**：`stem_splitter/transformer.py:16-19` 中的 `if not torch.cuda.is_available(): return torch.float32` 被绕过。

### 症状 1b：`rosvot` 在 `rosvot-cuda` 环境退回 CPU 时崩溃

- **触发条件**：`game` 结束后当时空闲显存为 `2105 MiB`，低于 `FREE_MIB["rosvot"] = 2200`，被 `gpu_plan.py` 调度为 `cpu`。
- **日志证据**：`[rosvot] cpu attempt 1`，运行 `16.156s` 后 `returncode=1`（此时前置 `vocal-sheet` + `tsumugi` + `lyrics` + `game` 已耗时约 37 分钟）。
- **堆栈**：
  ```text
  File "tools\vocal_worker.py", line 117, in rosvot
    for key, result in worker.run().items():
  File "ROSVOT\inference\rosvot.py", line 257, in run_worker
    pe = RMVPE(self.hparams['pe_ckpt'], device=device)
  File "ROSVOT\modules\pe\rmvpe\inference.py", line 24, in __init__
    ckpt = torch.load(model_path, map_location=self.device)
  RuntimeError: Attempting to deserialize object on CUDA device 0 but torch.cuda.device_count() is 0. Please use torch.load with map_location to map your storages to an existing device.
  ```
- **原因**：`tools/vocal_worker.py:88` 的 `if not torch.cuda.is_available():` 同样被绕过，导致 `upstream.torch = CPU()` 与 `upstream.move_to_cuda` 猴子补丁未生效；`ROSVOT/inference/rosvot.py:251` 仍构造 `device = torch.device("cuda:0")`，并在 `RMVPE.__init__` 加载权重时失败。

### 潜在风险 1c：`tools/cover_generate.py:21`

```python
device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
```

若在 `CUDA_VISIBLE_DEVICES=""` 且使用 CUDA 虚拟环境时按 CPU 调度执行 `cover_generate.py`，即便 `PIANO_STAGE_DEVICE=cpu`，也会误选 `cuda`。

### 本次测试临时绕过方式

- 将 `PIANO_TSUMUGI_PYTHON`、`PIANO_TSUMUGI_VOCAL_PYTHON`、`PIANO_TSUMUGI_COVER_PYTHON`、`PIANO_SHEETSAGE2_PYTHON` 指向纯 CPU 环境 `cover-cpu`。
- `rosvot` 等待空闲显存回升至 `2399 MiB` 后直接以 CUDA 运行（`14.741s`，`returncode=0`）。

### 建议修复方案

1. `tools/gpu_plan.py:172`：将 CPU 模式的 `CUDA_VISIBLE_DEVICES` 从 `""` 改为 `"-1"`（`gpu_plan.py` 自身的 `selected()` 已兼容 `"-1"`，Windows/Linux 的 NVIDIA CUDA 运行时也均将 `"-1"` 识别为无可见 GPU）。
2. `tools/vocal_worker.py:88`：增加纵深防御，将条件改为：
   ```python
   if device == "cpu" or not torch.cuda.is_available() or torch.cuda.device_count() == 0:
   ```
3. `tools/cover_generate.py:21`：优先尊重 `os.getenv("PIANO_STAGE_DEVICE") == "cpu"`，同时校验 `torch.cuda.is_available() and torch.cuda.device_count() > 0`。
4. 在 `tests/test_gpu_plan.py` 中补充断言，确保 CPU 调度子进程环境设置 `CUDA_VISIBLE_DEVICES == "-1"`。

---

## 3. P0 问题 2：弱起负时间 `CC64` 经 `symusic==0.6.0` 回绕为 49.8 小时事件，阻断导出

### 症状与报错

全量推理完成（约 41 分钟）并生成 `source.mid` 后，`piano.exe convert` 在 Node 桥接阶段失败：

```text
file:///E:/apm-test/Audio-Processing-Misc/tools/prepare.mjs:48
    !Number.isFinite(c.time)||c.time<0||c.time>601)) throw Error('Invalid control event');
Error: Invalid control event
```

### 精确数据与二进制证据

- `source.mid` 共包含：
  - `tracks`: `1`（`tpq=960`）
  - `tempos`: `85`（开头 `(tick=0, bpm=129.7297)`）
  - `notes`: `2,170`（`max_end = 320,881` ticks，正常区间约 `0.54s–229.35s`）
  - `controls`: `184`（全部为 `CC64`）
- 前 `183` 个控制事件均正常（`tick 2,761–290,964`，即 `1.330s–201.860s`），但第 1 个控制事件是孤立的 `CC64=0`（`tick=2,761, 1.330s`，前面无踩下事件）。
- 最后第 `184` 个控制事件异常：`tick=134,243,517`（`0x080064BD`），`CC64=127`，换算时间 **`179,267.17s`（约 49.8 小时）**。
- `source.mid` 末尾 40 字节原始十六进制：
  ```text
  58 04 02 02 18 08 00 ff 51 03 13 95 48 86 23 80 5d 3a 83 0c 3d 36 00 47 3e 8f 02 4c 3a bf ed fe 4c b0 40 7f 01 ff 2f 00
  ```
  其中 `bf ed fe 4c` 为 VLQ delta time，解码即 `133,922,636` ticks，紧接 `b0 40 7f`（`CC64=127`）。

### 已验证根因链

1. 本曲存在弱起（`cover/input.sheetsage.json` 中 `beats[0]=0.0056s`，`bars[0].start=1.3875s`）。
2. `BeatGrid.frames_at` 在首拍前使用线性外推，可能得到 `< 0` 的帧时间。
3. 上游 `PianoTokenizer.events_to_score` 直接创建 `ControlChange(time, 64, 127, "second")`，未做 `max(0.0, time)` 下界钳位。
4. 在 `symusic==0.6.0` 中的最小复现证明负秒数 `ControlChange` 会回绕到 `0x0800xxxx`：
   ```python
   # 写入 ControlChange(-0.005, 64, 127, "second") -> dump_midi() -> 读回 tick=134245376 (0x08006c00)
   # 写入 ControlChange(-0.5,   64, 127, "second") -> dump_midi() -> 读回 tick=134247424 (0x08007400)
   ```
   与实际故障值 `134,243,517`（`0x080064BD`）高度一致。即原本位于曲首的负时间 `CC64=127` 在 `dump_midi()` 序列化后被回绕成了末尾 49.8 小时处的事件（同时在 `1.330s` 留下孤立抬踏板 `CC64=0`）。

### 本次测试临时绕过方式

保留原始 `source.mid` 未动，另存副本 `source-clean-cc.mid`，仅移除该单条 `tick=134,243,517` 的 `CC64=127` 事件（`184 -> 183` 控制事件，`2,170` 音符与 `85` 速度事件全部不变）。使用副本导出后的 `piano.mp4` 尾奏（`03:15–03:48`）经人工复听与画面核验，最后延音自然衰减归零，无卡踏板残留。

### 建议修复方案

1. `tools/cover_generate.py:77`（`result.dump_midi(str(target / "source.mid"))` 之前）：对秒级 `result` 的所有 `track.controls` 与 `track.notes` 做下界钳位（`time < 0` 时钳位到 `0.0`，或记录告警并修正）。
2. 在写入 `source.mid` 后增加轻量校验（例如检查控制事件与音符时间均位于 `[0, 601]` 秒内），避免异常拖到下游 `tools/prepare.mjs` 才以模糊错误中止。
3. 可选向上游 `tsumugi-piano-cover` 提议在 `PianoTokenizer.events_to_score` / `BeatTokenizer.patches_to_events` 中对 `onset`、`time` 增加 `max(0.0, ...)` 防护。

---

## 4. P1 问题 3：`gpu_plan.probe()` 对 `game` 阶段无条件 `import torch`

### 症状与报错

复用仅包含 `onnxruntime-gpu`、未安装 `torch` 的旧版/自定义 `game-cuda` 虚拟环境时，`tools/model_setup.py:112,210` 调用 `gpu_plan.probe(python, card, game=True)`：

```text
ModuleNotFoundError: No module named 'torch'
game: CUDA probe failed, using CPU
```

### 根因

`tools/gpu_plan.py:107` 的 `probe()` 始终先执行 `import torch` 再验证 `onnxruntime` 的 `CUDAExecutionProvider`。虽然新版本 `model_setup.py` 新建 `game-cu126` 时会同时安装 `torch==2.8.0+cu126`（以便提供 Windows CUDA DLL），但早期或自定义 `PIANO_GAME_PYTHON` 不一定装有 `torch`。

### 本次测试临时绕过方式

向现有 `game-cuda` 虚拟环境补装本地缓存的 `torch==2.8.0+cu126` 和 `torchaudio==2.8.0+cu126`，随后 `game` 在 GPU 上以 `26.547s` 正常完成（`board_peak_mib = 3895`，含桌面占用）。

### 建议修复方案

- **方案 A（推荐）**：`game=True` 时优先仅探测 `onnxruntime` 的 `CUDAExecutionProvider`（可附加最小 session/tensor 验证），仅当因缺少 CUDA DLL 失败时提示补装 `torch` 或系统 CUDA runtime。
- **方案 B**：若设计上明确要求 `game` 环境必须安装 CUDA 版 `torch`，则在捕获 `ModuleNotFoundError('torch')` 时打印明确说明（提示重装 `game-cu126` 或补装 `torch`），并写入 `docs/full-fidelity-gpu.md`。

---

## 5. P2 调度、耗时与实验 #1 审计数据

### 各阶段实测设备与耗时（RTX 3050 Laptop 4 GB VRAM）

| 阶段 | 实际设备 | 耗时 | 备注 |
|---|---|---|---|
| `vocal-sheet` | CPU | `70.015s` | `returncode=0` |
| `tsumugi` | CPU | `2115.14s`（约 35m15s） | 改用 `cover-cpu` 后通过 |
| `lyrics`（仅 RMVPE，无 STARS） | CPU | `34.344s` | `RMVPE voiced frames = 16836` |
| `game` | **CUDA** | `26.547s` | `board_peak_mib=3895`（含桌面占用） |
| `rosvot`（初次回退 CPU） | CPU | `16.156s` | `returncode=1`，撞上 P0 问题 1b |
| `rosvot`（显存回升至 `2399 MiB`） | **CUDA** | `14.741s` | `returncode=0`，无 OOM |
| `cover_generate.py` | CPU | `218.85s`（`load 1.84s` + `prepare 116.13s` + `fidelity 100.88s`） | 生成 `source.mid`（`2,170` 音符） |
| `piano.exe convert`（`source-clean-cc.mid`） | CPU + 原生渲染 | 约 `40s` | `13,726` 帧（`364.8 fps`），`Playable + Lite + 1080p60` |

### 体验观察

1. **`lyrics` 阶段阈值偏高**：`audio-fidelity` 不加载 STARS（仅运行轻量 RMVPE），但仍复用 `FREE_MIB["lyrics"] = 2400`，在 4 GB 显存笔记本上几乎必然回退 CPU；可考虑为纯 RMVPE 设置单独阈值。
2. **长流水线失败后排障成本高**：两处 P0 问题分别在第 ~37 分钟和第 ~41 分钟触发。虽 `docs/audio-fidelity.md` 已注明不支持断点续跑，但后续若接入 `stage_cache` 或补充单步复跑说明，可明显提升本地测试效率。

### 本曲 `audio-fidelity` 审计快照（供效果评估参考）

- **`vocal-fusion.json`**：`final_melody_notes=505, final_harmony_notes=353, sheetsage_rejected_instrumental_notes=77, tsumugi_harmony_promoted_from_melody=22`
- **`vocal-reference.json`**：`game_events=569, rosvot_events=606, eligible=358`（`agreed=249, game_selected=323, rosvot_selected=35, resolved_conflicts=7`）；离线 `piano vocal-consensus` 复核结果与 `vocal-reference.json` 完全一致（`replay exact match: True`）。
- **`vocal-review.json`**：`applied=74`（`retimed=69, inserted=5`；跳过 `polyphonic=224, boundary_conflict=58, pitch_conflict=1, harmony_conflict=1`），`stars=False`。
- **`Cover` 指标（`run.json`）**：`onset_sync=0.8924, drift_std_ms=4.287, melody_top=0.8235, melody_late=0.0373, melody_top_ss=0.8589, melody_late_ss=0.0189`；`audio_audit`：`notes=2170, exact_pitch_within_100ms=216/358, below_c2=90, above_c7=5, shorter_than_50ms=0, longer_than_5s=4`。
- **`fidelity-report.json`（Playable 简化 `2,170 -> 2,045`，丢弃 `125`，`restored_before_reduction=0`）**：
  - `audio_reference.before`：`anchors=358, exact=73, unique=140, ambiguous=132, missing=77, p95_onset_ms=50`
  - `audio_reference.after`：`anchors=358, exact=71, unique=136, ambiguous=128, missing=86, p95_onset_ms=40`
  - `vocal`：`before` `exact=122, unique=222, ambiguous=234, missing=63` → `after` `exact=116, unique=223, ambiguous=230, missing=73`（`anchors=548`）
  - `instrument`：`before` `exact=41, unique=47, ambiguous=16, missing=4` → `after` `exact=34, unique=40, ambiguous=15, missing=12`（`anchors=67`）
  - `bass`：`before` `exact=21, unique=131, ambiguous=74, missing=227` → `after` `exact=19, unique=127, ambiguous=74, missing=231`（`anchors=432`）
- **成品验证**：`piano.mp4` 为 `h264 1920x1080 @ 60/1 fps` + `aac 44100 Hz 2ch`，音视频时长均为 `228.766667s`，`ffmpeg -v error -xerror` 解码退出码 `0`。
