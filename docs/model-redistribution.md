# 模型与权重分发边界

以下区分代码、模型文件、依赖和评测素材。Basic Pitch 随命令行和现有前端内置；其余项目的存在不表示已安装、实测、重新托管或获准发布。本轮不发布外部权重。

| 组件 | 核对对象 | 发布处理 |
|---|---|---|
| Basic Pitch | [Spotify 官方 0.4.0 wheel](https://pypi.org/project/basic-pitch/0.4.0/#files) 内的 basic_pitch/saved_models/icassp_2022/nmp.onnx 与同包 LICENSE、NOTICE；见 [Apache 2.0 §4](https://www.apache.org/licenses/LICENSE-2.0#redistribution) | 按包内 Apache 2.0 条款保留版权、完整许可证和适用 NOTICE，注明固定形状、紧凑权重与 WASM 移植等改动。校验的是上游原件，不声称已复现全部转换链。 |
| Demucs 4.0.1 | [模型清单](https://github.com/facebookresearch/demucs/blob/e976d93ecc3865e5757426930257e200846a520a/demucs/remote/files.txt) 的 htdemucs_6s，5c90dfd2-34c22ccb.th；[维护者说明](https://github.com/facebookresearch/demucs/issues/327#issuecomment-1134828611) | MIT 代码不能覆盖权重。说明要求科学研究用途，且早于六轨版，未核到六轨版另行授权。限合规研究环境的现有可信缓存；不捆绑、不镜像、不自动下载。 |
| Pop2Piano | [作者仓](https://github.com/sweetcocoa/pop2piano/tree/f218c094c3e185d43fa700ed5724cc616be5608f)、[模型卡](https://huggingface.co/sweetcocoa/pop2piano/tree/142e8ed35614bcf77a3515b979e48ed528342349) | 未见明确权重再分发许可，不打包。输出是钢琴改编，不是真值人声转写。 |
| ROSVOT | [上游 MIT 代码及外部模型包](https://github.com/RickyL-2000/ROSVOT/tree/3c8332bf43adae35f6e4d64971862f2f6139b310#model-weights) | 外部压缩包含 ROSVOT、RWBD 和 RMVPE，未核到三项逐一再分发授权，不打包。 |
| Magenta MT3 | [Apache 2.0 代码](https://github.com/magenta/mt3/tree/7ecf19d75f5d5863ef46c5b47aceba0ab3bcbff9)、[外部检查点许可问题](https://github.com/magenta/mt3/issues/177) | 未核到单独覆盖 gs://mt3/checkpoints/mt3/ 的明确文件条款，不从代码推断，不打包。 |
| MR-MT3 | [作者 MIT 代码](https://github.com/gudgud96/MR-MT3/tree/826ea84a933f93cd707d11e91af711f1d19c8d79) 指向 [明确标 MIT 的作者权重仓](https://huggingface.co/gudgud1014/MR-MT3/tree/4605c926496b29391a22913f5afc6f49b0f66067) | 自训 scratch 系列可作为保留 MIT 全文及版权声明的候选。不得由此反推其他仓的 MT3 或基于其再训练的文件。[命令行实测](mr-mt3.md)使用下方的 prevaug_frame=3 版本，源码和权重均从作者处获取，不捆绑。 |
| YourMT3+ | [固定检查点与代码来源](yourmt3.md) | 仅从作者的模型空间按需下载并核验，不重新托管。 |
| Tsumugi、Cover V2 和 Perf2Score | [来源及安装](headless.md) | 独立获取上游源码和权重。按各组件条款使用，注意 Cover V2 与 SheetSage2 的非商用条件。 |
| Etude | [上游许可](https://github.com/anime-song/Etude#license) | 上游检查点与分轨依赖各自适用其条款，不随仓库打包。 |

### 已核 SHA-256

- Basic Pitch 0.4.0 官方 wheel：738adb503aae7fdfc7d1e1511aa0ce35052315f260a19531ef4c356708425db0
- wheel 内 nmp.onnx 原件，230,444 字节：2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec
- Demucs 本地缓存，54,996,327 字节：34c22ccb381c6f9fdbf324f04e1e2fe21aaaf293f5ded163a162697ff9a02ddd
- MR-MT3 候选 scratch/exp_segmemV2_prev_context=64.ckpt，582,536,411 字节：ff4a8af3f4217c11065cb3853350dcf2414d97e389a616de87aaff459aec4492（仅上游 LFS 元数据，非本地文件回读）

- [MR-MT3 实测版本](mr-mt3.md) `scratch/exp_segmemV2_prev_context=64_prevaug_frame=3.ckpt` 的 SHA-256 为 `d477dfb1f8bb7eecee54d996f68c7b9008d6ee2e84f62312d1826c60c8992f18`。其他按需下载文件的固定版本与摘要见 [model_fetch.py](../tools/model_fetch.py)。
