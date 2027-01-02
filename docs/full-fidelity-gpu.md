# Full-Fidelity 的 NVIDIA 混合推理

适用于 `piano choose` 的 `full-fidelity`、`audio-fidelity` 和启用人声复核的 `lyrics-fidelity`。沿用同一套音乐参数、复核与双手规则。其他预设、直接调用 `convert`、普通视频和 Black MIDI 不启用这套调度。首次使用建议 CPython 3.12 x64，并先按[命令行指南](headless.md)构建 CLI、安装 FFmpeg 和视频依赖。沿用各模型的许可，仅供非商业用途。

## 首次试跑

在仓库根目录运行。Windows PowerShell 可把 `piano` 替换为 `.\target\release\piano.exe`，Linux 用 `./target/release/piano`。先检查驱动，再用含主唱的短片段检查模型和复核路径。以下使用占位文件名。

```sh
piano choose --gpu-info
piano choose song.mp3 --preset full-fidelity --device auto --verify-with yourmt3,transkun --seconds 45 --export midi --install --run -o check
piano choose song.mp3 --preset full-fidelity --device auto --verify-with yourmt3,transkun --playable --export midi,wav,mp4 --height 1080 --fps 60 --run -o playable
```

第二条命令会下载模型和多个独立推理环境，可能需要数十 GB 磁盘。后续使用相同的模型集合和设备时省略 `--install`。如需 XML 或 PDF，首次安装时也在 `--export` 中包含相应格式，让安装器准备 Perf2Score 和 MuseScore。没有指定 `--playable` 时保留完整编排。语言默认 auto，日语可设置 `PIANO_GAME_LANGUAGE=ja`。

## 设备选择

- `--gpu-info` 只读 nvidia-smi，报告型号、UUID、显存、驱动、计算能力和候选 wheel。安装阶段另外在选中的 Python 环境执行一个小型 CUDA 张量计算，GAME 检查 ONNX CUDA provider，实际运行时再逐会话确认。驱动探测本身不能证明模型可运行。
- `--device auto` 优先选剩余显存最多的一张卡。可用 `CUDA_VISIBLE_DEVICES` 指定 nvidia-smi 的索引或完整 UUID。无可用 GPU 时沿用 CPU 安装路径。Windows/Linux x86-64 的托管 CUDA 环境使用 PyTorch 2.8.0、匹配的 torchaudio 和 YourMT3 所需 torchvision，按卡和驱动选择 cu126 或 cu128。驱动需要用户事先安装。GAME 使用 onnxruntime-gpu 1.22.0。自备 GAME 解释器可只使用 ONNX Runtime GPU 与所需 CUDA、cuDNN 库，不强制安装 PyTorch。启动时检查提供程序注册，建立每个会话后再次检查。设置了绝对路径的 `PIANO_*_PYTHON` 不会被安装器改写。
- `--device cuda` 强制可加速的阶段使用 CUDA，Transkun 始终 CPU。显式指定 CUDA 的阶段失败时直接报告错误。建议 4 GB 设备先用 auto。
- 单独覆盖时使用 `--device-map sheetsage2=cpu,cover=cpu`。可选键为 tsumugi、sheetsage2、cover、game、rosvot、lyrics（启用 RMVPE 时），以及本次已选的 yourmt3、transkun、perf2score。值为 auto、cpu 或 cuda。CPU 模式不能强制某阶段上 GPU。
- Audio-Fidelity 即使指定 `--device cpu` 也会启用分阶段调度，以支持恢复。Full-Fidelity 的 `--device cpu` 保留原有单一 CPU 路径。如需在无 GPU 环境测试分阶段路径，另加 `--device-map sheetsage2=cpu`。
- CLI 预览中打印的底层 convert 命令不包含子进程调度环境。复现时请保留完整的 choose 命令。

| 阶段 | 初始空闲显存门槛（MiB） |
| --- | ---: |
| GAME | 1400 |
| lyrics（仅 RMVPE） | 1800 |
| lyrics（RMVPE 加 STARS） | 2400 |
| ROSVOT | 2200 |
| Tsumugi（含分轨）、YourMT3、Perf2Score | 3000 |
| Piano Cover V2 | 5100 |
| SheetSage2（人声预测和编排特征两个进程） | 5600 |

这些门槛是启动策略，尚未在各显卡上标定。若 GPU 空闲 3255 MiB，自动安排 SheetSage2 和 Cover V2 在 CPU 上运行，分轨与六轨转录可以尝试 CUDA。每个自动 GPU 阶段开始前重新检查空闲显存。不同设备的数值结果可能略有区别。

## 日志与恢复

调度路径在输出目录追加 `device-events.jsonl`，记录阶段、执行设备、耗时、返回码、OOM 与回退，GPU 阶段每 3 秒采样整卡占用（含其他应用，可能漏掉瞬时峰值）。`run.json` 的 device 仅指最终 Cover 生成。自动模式下识别到 CUDA OOM 或 GAME 会话缺少 CUDA provider 时，只在 CPU 重试失败的工作进程一次。分轨、六轨转录和融合仍属于一个工作进程。其他异常会报错。

Audio-Fidelity 的断点与导出恢复见[实验说明](audio-fidelity.md#失败后恢复)。Lyrics-Fidelity 暂不支持断点恢复。以下是 Full-Fidelity 分阶段路径的恢复方式。

中断后保留原目录和 `stages.json`，在原 choose 命令上增加 `--resume-stages check` 并将 `-o` 改为新目录。使用相同输入、截取长度、设备计划、复核组合、语言、模型和适配器版本。只从自己信任的工作目录恢复。录音指纹和各阶段文件哈希必须匹配。可恢复人声预测、Tsumugi、GAME、ROSVOT、YourMT3、Transkun 和编排特征。最终编排与导出重新执行。已经有完整 `analysis.json` 的工作目录仍可使用 `--reuse-analysis`，两种复用方式互斥。
