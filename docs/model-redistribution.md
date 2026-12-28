# 模型与权重分发边界

Basic Pitch 内置。[models-v1](https://github.com/Serpens-HBC672/Audio-Processing-Misc/releases/tag/models-v1) 提供下表中的五组可选文件。具体版本、许可、署名和分片策略见[发行说明](releases/models-v1.md)，原始 SHA-256 和上游 URL 见[文件清单](releases/models-v1.tsv)。模型文件与运行环境分别安装。

| 组件 | 核对对象 | 发布处理 |
|---|---|---|
| GAME Large 1.0.3 | [模型系列和许可](https://github.com/openvpi/GAME/releases/tag/v1.0.0)、[ONNX 原件](https://github.com/openvpi/GAME/releases/tag/v1.0.3) | Team OpenVPI 的模型采用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)，项目代码为 MIT。仅从作者的 Release 下载约 362 MB。 |
| ROSVOT | [官方代码与三组权重](https://github.com/RickyL-2000/ROSVOT/tree/3c8332bf43adae35f6e4d64971862f2f6139b310)、[原包](https://drive.google.com/file/d/1JNtNT37KiLq9uFQqHk7JFs-3trxd3bRh/view) | 代码为 MIT，权重从作者提供的 Google Drive 取回。解包后约 633 MB，含 RWBD 和 RMVPE。本项目未镜像该包。 |
| VocalParse 1.7B | [代码](https://github.com/pymaster17/VocalParse/tree/e7b3946c940a9216a5314f9ba11a19fd70a6befb)、[模型卡和文件](https://huggingface.co/pymaster/VocalParse/tree/4c617b1a88c8e663351d9072c549d81d7f78a36f) | 代码与模型卡标注 Apache-2.0。从 Hugging Face 取约 4.1 GB，含处理器和词表，无需另取 Qwen 基座。 |
| Basic Pitch | [Spotify 官方 0.4.0 wheel](https://pypi.org/project/basic-pitch/0.4.0/#files) 内的 basic_pitch/saved_models/icassp_2022/nmp.onnx 与同包 LICENSE、NOTICE；见 [Apache 2.0 §4](https://www.apache.org/licenses/LICENSE-2.0#redistribution) | 按包内 Apache 2.0 条款保留版权、完整许可证和适用 NOTICE，注明固定形状、紧凑权重与 WASM 移植等改动。校验的是上游原件，不声称已复现全部转换链。 |
| Demucs 4.0.1 | [模型清单](https://github.com/facebookresearch/demucs/blob/e976d93ecc3865e5757426930257e200846a520a/demucs/remote/files.txt) 的 htdemucs_6s，5c90dfd2-34c22ccb.th；[维护者说明](https://github.com/facebookresearch/demucs/issues/327#issuecomment-1134828611) | MIT 代码不能覆盖权重。说明要求科学研究用途，且早于六轨版，未核到六轨版另行授权。限合规研究环境的现有可信缓存；不捆绑、不镜像、不自动下载。 |
| Pop2Piano | [作者仓](https://github.com/sweetcocoa/pop2piano/tree/f218c094c3e185d43fa700ed5724cc616be5608f)、[模型卡](https://huggingface.co/sweetcocoa/pop2piano/tree/142e8ed35614bcf77a3515b979e48ed528342349) | 未见明确权重再分发许可，不打包。输出是钢琴改编，不是真值人声转写。 |
| ROSVOT | [上游 MIT 代码及外部模型包](https://github.com/RickyL-2000/ROSVOT/tree/3c8332bf43adae35f6e4d64971862f2f6139b310#model-weights) | 外部压缩包含 ROSVOT、RWBD 和 RMVPE，未核到三项逐一再分发授权，不打包。 |
| Magenta MT3 | [Apache 2.0 代码](https://github.com/magenta/mt3/tree/7ecf19d75f5d5863ef46c5b47aceba0ab3bcbff9)、[外部检查点许可问题](https://github.com/magenta/mt3/issues/177) | 未核到单独覆盖 gs://mt3/checkpoints/mt3/ 的明确文件条款，不从代码推断，不打包。 |
| MR-MT3 | [作者 MIT 代码](https://github.com/gudgud96/MR-MT3/tree/826ea84a933f93cd707d11e91af711f1d19c8d79) 指向 [明确标 MIT 的作者权重仓](https://huggingface.co/gudgud1014/MR-MT3/tree/4605c926496b29391a22913f5afc6f49b0f66067) | 发布 [MR-MT3 实测版本](mr-mt3.md)所用 scratch 系列 prevaug_frame=3 检查点，附 MIT 原文及版权声明。其他 MT3 检查点未包含。 |
| YourMT3+ | [固定检查点与代码来源](yourmt3.md) | 仅从作者的模型空间按需下载并核验，不重新托管。 |
| Tsumugi、Cover V2、SheetSage2 和 Perf2Score | [来源及安装](headless.md) | [Tsumugi 权重](https://huggingface.co/anime-song/instrument_agnostic_amt) 按 MIT 分发。[Cover V2 与 Perf2Score](https://huggingface.co/anime-song/tsumugi-piano-cover-v2) 和 [SheetSage2](https://huggingface.co/anime-song/SheetSage2-Refined) 使用 [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/)，仅限非商用。保留署名与原始链接，文件内容不变，SheetSage2 下载时合并分片。 |
| Etude | [上游许可](https://github.com/anime-song/Etude#license) | 上游检查点与分轨依赖各自适用其条款，不随仓库打包。 |

### 已核 SHA-256

- Basic Pitch 0.4.0 官方 wheel：738adb503aae7fdfc7d1e1511aa0ce35052315f260a19531ef4c356708425db0
- wheel 内 nmp.onnx 原件，230,444 字节：2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec
- Demucs 本地缓存，54,996,327 字节：34c22ccb381c6f9fdbf324f04e1e2fe21aaaf293f5ded163a162697ff9a02ddd
- MR-MT3 候选 scratch/exp_segmemV2_prev_context=64.ckpt，582,536,411 字节：ff4a8af3f4217c11065cb3853350dcf2414d97e389a616de87aaff459aec4492（仅上游 LFS 元数据，非本地文件回读）

- [MR-MT3 实测版本](mr-mt3.md) `scratch/exp_segmemV2_prev_context=64_prevaug_frame=3.ckpt` 的 SHA-256 为 `d477dfb1f8bb7eecee54d996f68c7b9008d6ee2e84f62312d1826c60c8992f18`。其他按需下载文件的固定版本与摘要见 [model_fetch.py](../tools/model_fetch.py)。
