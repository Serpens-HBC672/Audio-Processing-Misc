# MR-MT3 多轨转录（实验）

这条路线使用 [MR-MT3 作者的 T5SegMemV2WithPrev](https://github.com/gudgud96/MR-MT3/blob/826ea84a933f93cd707d11e91af711f1d19c8d79/models/t5_segmem_v2_with_prev.py) 和 [scratch 系列 checkpoint](https://huggingface.co/gudgud1014/MR-MT3/tree/4605c926496b29391a22913f5afc6f49b0f66067/scratch)。上下文长度设为 64，训练配置为 prevaug_frame=3。内存中的上一段预测会参与下一段的解码。为保留跨段信息，单曲全部输入只调用一次 generate。长文件建议先截取开头测试，CPU 解码可能很慢。

## 依赖和检查点

下面是 Linux、CPython 3.12 的 CPU 安装示例。请从仓库根目录操作，先按[命令行指南](headless.md)构建二进制文件。单独保留此环境，避免与 YourMT3+ 的 Transformers 版本冲突。

~~~sh
export PIANO_MODELS="$PWD/models"
export PIANO_MR_MT3_PYTHON="$PIANO_MODELS/mr-env/bin/python"
python3.12 -m venv "$PIANO_MODELS/mr-env"
py="$PIANO_MR_MT3_PYTHON"
"$py" -m pip install --upgrade pip
"$py" -m pip install torch==2.8.0 torchaudio==2.8.0 torchvision==0.23.0 --index-url https://download.pytorch.org/whl/cpu
"$py" -m pip install -r tools/requirements-mr-mt3.txt
"$py" tools/model_code.py MR-MT3
"$py" tools/model_fetch.py mr-mt3
~~~

适配器对已跟踪源码和约 583 MB 的权重执行版本或摘要检查。模型来自单独下载的 Git 仓库，请使用可信本地目录。PyTorch 加载时使用 `weights_only=True`，要求所有记忆层与检查点严格匹配。原作者的训练和数据集评测工具无需安装。仅使用 [MT3-Infer 中的事件解码模块](https://github.com/openmirlab/mt3-infer/tree/2ea7d3ebbce9ea7bb65110a779e59ac357f2d7e4/mt3_infer/models/mt3_pytorch/contrib)，避免将普通 MT3 权重当成带记忆的模型。

~~~sh
piano=./target/release/piano
"$piano" --python "$py" models --probe input.wav --only mr-mt3
"$piano" --python "$py" convert input.wav -o mr-take --model mr-mt3 --device cpu --playable --export midi,xml,wav
~~~

## 检查结果

`source.mid` 是原始多轨转录，`piano.mid` 合并有音高的声部，按需应用双手简化。生成的谱面应与原音频对照，模型的作用是识别乐器和音符，不会主动重新编写伴奏。

使用 [11 秒 A4 重复单音](yourmt3.md#来源与复现)进行 CPU 检查，六段解码均完成。此输入上 MR-MT3 返回 19 个音符且多数高了一个半音，原始模型 token 中已出现偏差。YourMT3+ 对同一输入返回 20 个 A4。保留原始音高，未对其他输入统一移调。该对照只覆盖单一音色和音高，无法评价复杂混音或乐器串轨。
