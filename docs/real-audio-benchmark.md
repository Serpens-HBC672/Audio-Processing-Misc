# 钢琴转写：真人演奏和人声叠加对照

这轮只评估「找回原有钢琴音符」。把已有同步 MIDI 的真人钢琴和另一段真人唱声叠加，保留钢琴的参考答案。录音是真实的，**叠加的混音不是原本一起演出的真实编曲**；不验证鼓、贝斯、全曲改编或移动真机。

## 样本和口径

- 钢琴取 [MAESTRO v3.0.0](https://magenta.withgoogle.com/datasets/maestro) 的 test split，三位作曲家各一段；用各文件前 18 秒音频，配同名同步 MIDI。数据由 Google LLC 提供，CC BY-NC-SA 4.0。
- 唱声取 Wilkins、Seetharaman、Wahl 与 Pardo 的 [VocalSet v1.2](https://zenodo.org/records/1442513) 页面下的 `VocalSet11.zip`。是独立的演唱摘段（straight），没有用语音合成器。音频、参考 MIDI 和模型权重均不随仓库分发。
- 每段以 44.1 kHz 双声道处理。钢琴峰值超过 0.78 才下调；唱声按与重叠钢琴的均方根比调节，用 20 ms 入尾淡化、轻微左右偏置（声道比例 1:0.85 或 0.85:1），超出 18 秒的部分裁掉。混音后的实际钢琴:人声比见表。
- 对 `[0, 17.5)` 内发声的音符评分，错开输入截尾。相同 MIDI 音高、起音相差 ≤50 ms 才能一对一匹配；第二个 F1 还要求释放点误差 ≤max(50 ms, 参考时值的 20%)。参考时值是 MIDI 按键到松键，不是加上踏板后的音响尾音。以下 F1 先汇总全部三段再算；短音指参考时值 <128 ms。

| 样本（参考音数） | MAESTRO MIDI 档案路径 | VocalSet 档案路径与叠加时刻 |
|---|---|---|
| Scarlatti K. 525（206） | `2008/MIDI-Unprocessed_09_R3_2008_01-07_ORIG_MID--AUDIO_09_R3_2008_wav--2.midi` | `FULL/female1/excerpts/straight/f1_row_straight.wav`，2.10 s，+3.65 dB |
| Rachmaninoff Op. 32 No. 8（163） | `2015/MIDI-Unprocessed_R1_D1-9-12_mid--AUDIO-from_mp3_11_R1_2015_wav--5.midi` | 同上，2.80 s，+0.65 dB |
| Schubert Op. 90 No. 4（175） | `2015/MIDI-Unprocessed_R2_D1-2-3-6-7-8-11_mid--AUDIO-from_mp3_03_R2_2015_wav--1.midi` | `FULL/female2/excerpts/straight/f2_row_straight.wav`，3.50 s，+3.65 dB |

## 复测命令

使用本仓库实际的 Basic Pitch WASM 推理和 MIDI 读写。命令里的 `p1-clean.wav`、`p1-mixed.wav`、`p1-reference.mid` 代表上面的第一组本地样本；另外两组同理。评分为 JSON Lines，可直接比较多份转写。需要 Node.js、ffmpeg；分轨可选，另需 [本地 Demucs 环境](transcription-refactor.md#复测)。

```sh
node tools/transcribe.mjs p1-clean.wav out-clean-128
node tools/transcribe.mjs p1-mixed.wav out-mix-128
node tools/transcribe.mjs p1-mixed.wav out-mix-80 --min-ms 80
node tools/transcribe.mjs p1-mixed.wav out-mix-higher-frame --min-ms 80 --onset 0.50 --frame 0.42
node tools/transcribe.mjs p1-mixed.wav out-ab-128 --mode demucs-piano --compare --python /path/to/venv/bin/python
node tools/score-transcription.mjs p1-reference.mid out-{clean-128,mix-128,mix-80,mix-higher-frame,ab-128.demucs-piano}.json --end 17.5 --voice-start 2.1 --voice-end 16.25451247
node --test tests/*.test.cjs
```

## 实测结果（2026-12-09，Linux 云端 CPU）

F1 同时考虑漏音和误报；100% 才表示两者均为零。起音对上并不等同于时值对上。

| 输入 / 路线 | 命中 | 漏报 | 误报 | 起音 F1 | 起音＋释放 F1 |
|---|---:|---:|---:|---:|---:|
| 纯钢琴直转，128 ms | 366 | 178 | 92 | 73.1% | 5.0% |
| 纯钢琴直转，80 ms | 456 | 88 | 128 | 80.9% | 10.1% |
| 混音直转，128 ms | 296 | 248 | 185 | 57.8% | 5.5% |
| 混音直转，80 ms | 387 | 157 | 240 | 66.1% | 11.1% |
| 混音直转，80 ms，持续阈值 0.42 | 300 | 244 | 197 | 57.6% | 11.9% |
| 混音先分钢琴轨，128 ms | 302 | 242 | 107 | 63.4% | 5.0% |
| 混音先分钢琴轨，80 ms | 386 | 158 | 134 | 72.6% | 10.3% |

按相同默认 128 ms 比，Demucs 把误报减了 78 个，但漏报只少 6 个，已匹配时值平均绝对误差仍约 201 ms。处理一段 18 秒 WAV，直接转写步骤约 0.8–0.9 秒，先分轨另增加约 18–22 秒；这是云端命令行单次测量，不是 EXE 或真机的等待时间。

80 ms 是快音较多时可试的设定：混音三段都找回更多目标音，合计少漏 91 个、多报 55 个；纯钢琴有一段的起音 F1 小幅变差。把持续阈值调高也会舍弃许多正确音符，不能当通用修复。在 80 ms 下做同条件比较，分轨比直转少 106 个误报，多漏 1 个；时值依旧没有改善（160 ms 对 162 ms）。这支持有需求时分轨，不支持默认强制分轨或继续只调检测阈值。

下一步把「音高和起音是否正确」与「按键释放和可读节奏是否正确」分开测：先用原 MIDI 做制谱对照，再固定同一批起音比较钢琴专用时值估计，避免把踏板声尾直接量化成过长的谱面音符。后续用没参与调参、含真实伴奏的完整歌曲另验，不能把这里的合成混音推广到整曲改编。
