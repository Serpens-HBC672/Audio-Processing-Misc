# 用 YourMT3+ 将混音转录成多轨 MIDI

`--model yourmt3` 使用 YPTF.MoE+Multi (noPS) 检查点。适合先识别多种乐器，再把有音高的声部合并到钢琴。可在 `source.mid` 中检查原始分轨。要生成风格化钢琴伴奏，可参见[其他模型](headless.md)。

## 安装与验证

先按[命令行指南](headless.md)构建 `piano`。在仓库根目录运行以下 Linux CPU 示例，需要 Git 和 CPython 3.12。单独建一个虚拟环境可以避免和 Pop2Piano 使用的 Transformers 版本冲突。默认下载路径在 Git 忽略的 `models/` 下。

~~~sh
export PIANO_MODELS="$PWD/models"
export PIANO_YOURMT3_PYTHON="$PIANO_MODELS/yourmt3-env/bin/python"
python3.12 -m venv "$PIANO_MODELS/yourmt3-env"
"$PIANO_YOURMT3_PYTHON" -m pip install --upgrade pip
"$PIANO_YOURMT3_PYTHON" -m pip install torch==2.8.0 torchaudio==2.8.0 torchvision==0.23.0 --index-url https://download.pytorch.org/whl/cpu
"$PIANO_YOURMT3_PYTHON" -m pip install -r tools/requirements-yourmt3.txt
"$PIANO_YOURMT3_PYTHON" tools/model_fetch.py yourmt3
~~~

下载约 562 MB 的[模型权重](https://huggingface.co/spaces/mimbres/YourMT3/blob/fdc80a90b81a861cef6c8a4b8dd84cacf00e2612/amt/logs/2024/mc13_256_g4_all_v7_mt3f_sqr_rms_moe_wf4_n8k2_silu_rope_rp_b36_nops/checkpoints/last.ckpt)。适配器在每次推理前校验 SHA-256，并禁用上游自动下载。仅在可信目录安装，上游使用 PyTorch 反序列化检查点。再次打开终端时要重新设置上面两个环境变量。

以下命令使用自己的音频或视频。探测只跑开头最多 12 秒，建议选择开头就有乐音的文件。完整转换需要指定一个尚不存在的输出目录。

~~~sh
piano=./target/release/piano
"$piano" --python "$PIANO_YOURMT3_PYTHON" models --probe input.wav --only yourmt3
"$piano" --python "$PIANO_YOURMT3_PYTHON" convert input.wav -o take1 --model yourmt3 --device cpu --playable --export midi,xml,wav
~~~

`source.mid` 保留模型输出。`piano.mid` 和 `piano.json` 使用钢琴音域内的音符，排除鼓声，`--playable` 还会限制双手跨度和复音数。若要比较不同简化方案，可再次导入 `take1/source.mid`，跳过模型推理。若另有安装了 PDF 依赖的主环境，让 `--python` 指向该环境并保留 `PIANO_YOURMT3_PYTHON` 即可。

## 来源与复现

本仓库使用 [MT3-Infer 的 YourMT3 适配器](https://github.com/openmirlab/mt3-infer/blob/2ea7d3ebbce9ea7bb65110a779e59ac357f2d7e4/mt3_infer/adapters/yourmt3.py)，依赖与检查点按提交锁定。参阅[推理库许可及第三方说明](https://github.com/openmirlab/mt3-infer/blob/2ea7d3ebbce9ea7bb65110a779e59ac357f2d7e4/LICENSE)、[YourMT3 作者发布页](https://huggingface.co/spaces/mimbres/YourMT3/blob/main/README.md)和[论文](https://arxiv.org/abs/2407.04822)。本仓库未打包推理库或模型权重。

可以用仓库中的 A4 单音制作 11 秒的回归测试信号。每 550 毫秒重复一次，共 20 次。用生成的文件替换上面的 `input.wav`。这项测试检查输入、音高和 MIDI 导出，不衡量复杂混音的识别率。

~~~sh
ffmpeg -v error -i samples/salamander/A4.mp3 -af "atrim=end=0.45,afade=t=out:st=0.35:d=0.1,apad=whole_dur=0.55,aresample=44100,aloop=loop=19:size=24255" -t 11 -ar 44100 -ac 1 pulse.wav
~~~
