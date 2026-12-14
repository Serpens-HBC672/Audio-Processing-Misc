# 音频转钢琴谱：按验收顺序改造
## 目标和边界
MP3/WAV → **可供两手演奏的钢琴音符**（音高、起止、力度；原始结果与简化结果分开）。纯钢琴转写保留原声部；混音可选择「找原有钢琴」或后续「把歌曲改编成钢琴」。后两者不能共享一个准确率指标。没有原有钢琴或需要保留人声旋律的歌曲，六轨模型的 piano 单轨不是最终答案。网页不把用户音频上传给模型服务。此轮无新增运行时模型下载依赖；离线工具首次运行 Demucs 会下载模型权重，不上传音频。
## 1. 固定输入及证据门槛
生成 12 秒、23 个明确起止的音符与参考 MIDI，包含 100/125/150/250ms、重按、不同时值和弦和接近推理窗口边界的音；输出 WAV/MP3，外加反相双通道和混入合成伴奏＋语音版本。逐音高一对一、起点容差 50ms；分别报告漏音、多报、已匹配音时值 MAE、耗时。表里的「多报」指非目标钢琴，不代表模型在其他声部听错。合成语音不是歌唱录音；尚无带真值的复杂真实歌曲验收。后续需加真实人声演唱、鼓贝斯/弦乐、非西方调式、无原钢琴的改编样本，以及项目授权素材。延音踏板使用独立 CC64 fixture，不把衰减尾音当键按下时值。
## 2. 模型和 Skills 取舍
- [Basic Pitch](https://github.com/spotify/basic-pitch) 是已在仓库的轻量复音基线；从使用入口评测现有 WASM，不重造网络。YIN/FFT-HPS 留给独唱或单主旋律/预览，不拿它们并联投票给混音；默认不改变既有参数。
- [Demucs htdemucs_6s](https://github.com/facebookresearch/demucs#available-models) 为找原有钢琴提供候选分轨。项目本身也提示 piano 分轨效果有限。保留原混音和分轨两份识别结果做 A/B，不把分轨后的弱信号静默丢掉，不自动拼两个集合。[用户给的 HF 镜像](https://huggingface.co/AEmotionStudio/htdemucs-models) 不是已核验的官方分发；实测用官方加载器的权重。未把 PyTorch、权重或音频文件提交仓库。
- [ROSVOT](https://github.com/RickyL-2000/ROSVOT) 是唱声的音符提取，仅作为可选主旋律候选；需要核对所用权重许可、跨度和测试集，不能当整曲多声部模型。[MT3](https://github.com/magenta/mt3) 和 [MR-MT3](https://github.com/gudgud96/MR-MT3) 可做多乐器候选，不是两手编配器；先离线验证与实际依赖，未引入许可不明的 [PyTorch 移植](https://github.com/kunato/mt3-pytorch)。
- [Pop2Piano](https://github.com/sweetcocoa/pop2piano) / [模型页](https://huggingface.co/sweetcocoa/pop2piano) 是钢琴改编候选，输出不承诺逐音忠实。下阶段单独评分旋律、低音、节奏稳定和人是否弹得下来，不和直接转写的逐音正确率混算。
- 按 [Archify simplify-codebase / test-value](https://github.com/tt-a1i/archify) 先确认问题再减分支；不引入新的运行框架。按 [Jakub 的 accessibility / viewport / state-machine](https://github.com/jakubkrehel/skills) 做可逆状态、手势区分、键盘焦点、两种尺寸；[Hallmark](https://github.com/Nutlope/hallmark) 和 [UI UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) 用于检验层级、焦点与动效。Taste、Stitch、Scroll World、slides、diagram 和 cloner 的范围不适合替换音频内核，本次不运行第三方 Skills 的脚本。钢琴键位已采用 Lumenote MIT 的比例计算（保留许可），继续用原有 SVG 与音频引擎；NoteFall 只借鉴交互，不复制代码。
## 3. 本轮结果和内核修改
| 输入 / 路线，128ms | 找到 / 23 | 漏 | 多报 | 已匹配时值 MAE |
|---|---:|---:|---:|---:|
| 纯钢琴 WAV / Basic Pitch |22|1|5|100.5 ms|
| 纯钢琴 MP3 / Basic Pitch |22|1|6|96.8 ms|
| 混音 WAV / Basic Pitch |22|1|78|105.6 ms|
| 同一混音 WAV / Demucs piano → Basic Pitch |16|7|10|51.1 ms|
| 反相立体声 WAV / 修前 → 修后 |0 → 22|23 → 1|0 → 5|—|
纯钢琴 WAV 从 128 降到 80 ms 找回 1 音，但额外音 5→8；不能无条件下调。六轨 CPU 约 16–19 秒处理 12 秒（另加约 0.5–0.7 秒转谱）；单段上舍弃默认六轨，保留对照。重型路线的 CPU 计时不是手机性能。近反相处理只在普通混音能量几乎抵消时选更强通道，正常信号不变。Basic Pitch 去掉无消费者的 RMS 运算，后台不退回主线程，桌面 Worker 最多 4、移动最多 3；谱面文档按需生成。非学习两手整理是可撤销的另一路：保留可行音，不凭音区录入手别或凭空补音；每手同时最多 5 音、跨度 ≤一八度只是必要约束，**不保证真实指法或演奏难度**。
## 4. 出谱（独立）
[详见出谱说明](score-roadmap.md)。保留 MIDI 调号/大小调、拍号、速度变化；双谱表、独立声部、越小节连线；缺失调号不硬猜。反复/弱起需要明确输入，本轮提供一个反复区间和弱起长度，UI 不是完整制谱软件。输出使用同一份 MusicXML 交给已有 OSMD，PNG/PDF 不各造一套节奏。需要另验复拍子的细分、踏板、钢琴历史体例、更长乐曲分页。
## 5. 大重构建议（下一轮可独立验收）
先把部署边界固定为：薄 UI / 后台分析作业 / 纯音符数据 / 独立制谱。以不可变 raw note 事件、stem/provenance 标记和用户选择的「钢琴保真 vs 改编」作为契约。模型中间结果不在 UI 状态里复制；任务可取消、过期任务结果丢弃。复杂混音优先 A/B「分轨力度保守」和「保留人声旋律 + 低音/和弦按两手约束整理」；仅在重复样本改善精准率和召回率后再融合。分析页只展示对当前流程有用的进度、取消和试听。设置不强行塞在小屏前排；键盘滚动与弹键、触屏浏览与编辑分开。实机验收 3–5 分钟 MP3/WAV 的响应、峰值内存、节流和耗电，按设备定性能门槛。
## 复测
```sh
python3 tests/fixture.py /tmp/piano-check  # ffmpeg + libflite，用于合成语音 fixture
node --test tests/*.test.cjs
node tests/benchmark.mjs index_optimized_v6.html /tmp/piano-check
node tools/transcribe.mjs /tmp/piano-check/mix.mp3 /tmp/piano-direct --playable
# 高质量 A/B：分开 venv；安装官方的 CPU/CUDA Torch 2.5.1、对应 torchaudio，及 demucs==4.0.1、soundfile；本机需 ffmpeg。仅科学研究使用已验证的可信本地缓存，不自动下载或分发模型权重。
node tools/transcribe.mjs /tmp/piano-check/mix.mp3 /tmp/piano-ab --mode demucs-piano --compare --python /path/to/venv/bin/python
# Web 测试: 安装 Playwright / Chromium，可设 CHROMIUM 和可选 QA_VENDOR_MAP
node tests/browser-smoke.cjs http://localhost:8000/index_optimized_v6.html /tmp/piano-check
```

浏览器验收使用 Linux Chromium（1440px 桌面、390px 触屏仿真，不是 Windows/Safari 手机真机）。既有 CDN 的版本文件在测试中从本地缓存提供；浏览器路径实际导入 WAV、MP3、MIDI，运行 WASM、编辑手别，并验证 MusicXML、PDF 和 PNG 文件头。谱面支持显式填一段反复和弱起；不自动推断。界面已接第一轮操作改进，不等同于概念稿里全部音序器功能。

长输入压力试验：同一原始合成混音循环成 180 秒，在窄屏 Chromium 中取消用约 49ms（含测试点击），再次启动成功，实际分析约 2.21 秒；该次记录到一个 71ms Long Task。不是完整流畅度承诺，也不能外推到慢机；实际歌曲、冷启动、转谱高质量路线和移动真机仍需各自测。解码流程现共用一份已解码 PCM，避免波形预览重复整曲解码。
