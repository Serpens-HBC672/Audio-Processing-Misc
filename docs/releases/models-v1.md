# Piano models v1

本版只发布模型文件和配套配置。无需下载 Windows 程序。请在仓库根目录使用 Python 3.11 或更新版运行以下命令，按需选择其中一组。

~~~sh
python tools/model_code.py MR-MT3
python tools/model_fetch.py mr-mt3 --source release

python tools/model_code.py tsumugi tsumugi-piano-cover
python tools/model_fetch.py tsumugi cover sheet perf2score --source release
~~~

SheetSage2 主干按顺序分成 `.part0` 到 `.part3` 四份，清单中 sheet-backbone.safetensors 指合并后的文件。下载器会自动合并并校验完整文件，单份摘要见 `SHA256SUMS.txt`。文件名为便于区分做了调整，文件内容与上游一致。下载器会还原路径并检查 SHA-256。完整文件名、来源、固定版本和校验值见随附的 `models-v1.tsv`。使用对应的 Python 推理环境，详情见[安装说明](https://github.com/Serpens-HBC672/Audio-Processing-Misc/blob/main/docs/headless.md)。

## 署名与使用条件

- `mr-mt3-*` 来自 [gudgud1014/MR-MT3](https://huggingface.co/gudgud1014/MR-MT3/tree/4605c926496b29391a22913f5afc6f49b0f66067/scratch)，Hao Hao Tan、Kin Wai Cheuk、Taemin Cho、Wei-Hsiang Liao、Yuki Mitsufuji。MIT，见 MR-MT3-LICENSE.txt。
- `tsumugi-*` 来自 [anime-song/instrument_agnostic_amt](https://huggingface.co/anime-song/instrument_agnostic_amt/tree/c6ee8a22626cd7185031ee71ce7cea27ec862781)。MIT，见 Tsumugi-LICENSE.txt。
- `cover-*` 和 `perf2score-*` 来自 [anime-song/tsumugi-piano-cover-v2](https://huggingface.co/anime-song/tsumugi-piano-cover-v2/tree/bd9ad18e8ce6fa0c4f2f7c29715a039359e19db0)。`sheet-*` 来自 [anime-song/SheetSage2-Refined](https://huggingface.co/anime-song/SheetSage2-Refined/tree/5e9c494941b8c0bb322d9f17f365a6f886d5e562)。这三组仅限非商业用途，遵守 [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/)，署名 anime-song，保留来源、许可链接和修改说明。无担保，原作者未为本镜像背书。

完整的钢琴改编流程还涉及分轨等独立依赖。此版本不含音频、歌曲、训练集或 Python 运行环境。
