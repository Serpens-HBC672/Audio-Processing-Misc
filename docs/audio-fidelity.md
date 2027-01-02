# Audio-Fidelity 实验 1

研究问题是，当人声专用模型在编曲前就可以修正主旋律，Cover V2 能保留多少这些音符？目前没有真实歌曲盲听结论。

分支从 `ef7cd694a5f4740c736424403ecb3fc5a57051b4` 创建。选择器只在指定 `audio-fidelity` 时使用新流程。保持 Tsumugi 的分轨后端、SheetSage2 分析、Fidelity 生成参数、Rust 双手规则以及 Lite 音色不变。

## 运行

在仓库根目录按 [命令行指南](headless.md) 准备 Node、Rust、Python 3.12、Git 和 FFmpeg。仅用有权处理的本地录音。下方命令适用于 Bash。建议先用 `--seconds 30` 验证环境，正式运行使用新的输出目录。

```sh
git switch 'Experiment/TestNew-#1'
cargo build --release --locked
./target/release/piano choose input.wav --preset audio-fidelity --language ja --device cpu --playable --sound lite --export midi,mp4 --install --run -o listen-1
```

省略 `--install --run` 只预览，完成安装后用 `--run`。默认完整演奏，`--playable` 开启双手简化。可选语言有 `ja`、`zh`、`yue`、`en`、`auto`，仅用于 GAME 的切分。无需 LRC。复用已有 RMVPE 安装和推理环境，所以日志、文件名与设备阶段中保留 `lyrics`，会安装 STARS 仓库中的 RMVPE 代码，不加载 STARS 双语模型。GAME、ROSVOT 仍用各自的上游权重，遵守各模型的非商用等许可限制。

初次实验建议关闭额外的器乐验证，保留默认参数。可以单独改变 `--game-steps 8|16|32`、`--game-boundary 0.2` 或 `--game-voicing 0.2`。默认 8 次迭代，两个阈值均为 0.2，范围为开区间 (0, 1)。大步数和不同阈值的听感尚未验证。可用 `--device auto` 配合现有设备调度，例如 `--device-map lyrics=cpu`。支持下述 `--resume-stages`，不支持 `--reuse-analysis`。

## 失败后恢复

在本版用 `choose --preset audio-fidelity --run` 启动即可，CPU 和自动调度都将已完成阶段写入 `stages.json`。若上例在 `listen-1` 中断，保留整个目录并换一个新的输出目录。

```sh
./target/release/piano choose input.wav --preset audio-fidelity --language ja --device cpu --playable --sound lite --export midi,mp4 --resume-stages listen-1 --run -o listen-2
```

- 仅使用可信的本地运行目录。保留同一构建、录音、截取长度、语言、GAME 设置、编排参数和验证组合。恢复会校验录音、模型版本、代码、CLI 二进制及阶段文件哈希。旧版没有这些记录的结果不能直接恢复。请保留原来的模型安装和运行环境。
- 恢复粒度为完整阶段。可复用 SheetSage2 人声分析、Tsumugi 分轨和多轨转录、RMVPE、GAME、ROSVOT、可选器乐检查、编排特征及 Cover V2 输出。阶段内部中断需重算该阶段。原始 `multitrack-original.mid` 和两份 `raw-notes.json` 都参与校验。导出时崩溃且 Cover 已完成的情况下，不用再做 Cover 推理。
- 空闲显存变化不影响 Audio-Fidelity 已完成阶段的恢复。查看 `device-events.jsonl` 的 `restored` 记录，设备名表示缓存产生时所用设备。仅缺失阶段使用当前设备计划。最终导出与 Rust 复核重新执行。恢复过 Cover 时 `run.json` 中 `restored_cover` 为真，旧阶段耗时在 `original_seconds` 中。
- Cover 写 MIDI 时把零秒前的控制事件折叠为零秒初始状态，保留每个控制器的最后一个值。跨零音符保留结束时间，完全在零秒前的音符计数后移除。每次写出后回读确认，处理数量见 `run.json` 的 `takes.fidelity.pickup`。已有 MIDI 输入仍走原有校验。

## 融合和防误改

1. GAME、带 RWBD 的 ROSVOT、RMVPE 使用同一份分离人声。保留检测器原始时间，GAME 保留浮点音高。ROSVOT 内部也估计基频，不能将外部 RMVPE 算成独立的第三票。
2. Rust 检查每个候选的绝对音高。去掉两端各 12%（每端最多 40 ms）后，统计落在目标音高 ±55 音分内的帧占比。分母包含无声帧。接近取整边界时，只在相邻音高的支持率高出超过 20 个百分点时调整取整方向。
3. 两路同音、起点相差不超过 90 ms、重叠至少为较长音的 55% 时，要求至少 80 ms 和 60% 支持。单独的 GAME 候选要求 140 ms 和 78%，ROSVOT 要求 180 ms 和 85%。有明确音高冲突时要求 160 ms 和 85%。仅接受 MIDI 36–88、最长 8 秒。先保留 GAME 的合格事件，再由 ROSVOT 补空缺。不凭基频单独造音。这些都是实验初值。
4. 生成前以原始 MIDI 速度图换算 tick。空位可以直接补入候选，也可以把同音和声转回主旋律。已有旋律的改写要求一对一、重叠至少为较长音的 70%。改音高额外要求两路同意、无冲突、基频支持至少 80%。多条主旋律、重叠复音和不明确的和声保持原状。不会整轨清空，无证据的部分继续使用原始编排输入。
5. Cover V2 读取处理后的多轨文件。参考旋律独立用于审计，不会作为又一张人声票加进下游双线复核。生成器仍能改变旋律。原有速度、力度、局部补音与双手限制逻辑不变。

## 复查

| 文件 | 用途 |
|---|---|
| `game/raw-notes.json`、`rosvot/raw-notes.json` | 取整和导出前的预测 |
| `lyrics-observations.json` | 每 10 ms 一个基频值 |
| `vocal-reference.json`、`vocal-reference.mid` | 已选旋律、来源和支持率，MIDI 用原速度图和参考力度 |
| `multitrack-original.mid`、`multitrack.mid` | 修正前后实际多轨输入 |
| `vocal-review.json` | 每个候选的处理动作、跳过原因和实际修改数 |
| `run.json` | `takes.fidelity.audio_audit` 中原始钢琴输出在 ±100 ms 内的同音高命中数 |
| `fidelity-report.json` | `audio_reference.before/after` 分别是 Cover 原始演奏和 Rust 处理后对参考轨的覆盖。沿用双线复核的 ±80 ms、时长重叠及八度判断，`exact` 是同音高命中数，`windows` 按 5 秒分组 |

`--melody-mode report` 保留判定和报告，关闭编曲前修正及编曲后复核编辑。双手简化仍由 `--playable` 独立决定。要做对照，可对相同录音以相同语言和设备再跑一次，加该标志并换输出目录。两次运行应先比较原始检测和参考轨，检查是否有推理波动。

只需重新计算参考轨 JSON 时可离线运行下面的命令，不改原目录，不调用任何模型。

```sh
./target/release/piano vocal-consensus listen-1 > replay.json
```

参考轨代表模型判断，覆盖率高不等于原曲还原准确。重点检查低覆盖时间窗、音符错位和实际听感。多人合唱、重叠声部及分离残留仍可能误导单声部检测器。
