# 钢琴音源和演奏控制

音源与转录预设独立。对已经选好的 MIDI 直接运行 `convert` 即可。不要为了换音色再跑模型，也不必再次加 `--playable`。黑乐谱有独立的渲染器。

## 快速试听

在仓库根目录按[命令行说明](headless.md)准备 Node.js、Rust、FFmpeg 和 ffprobe。安装完整版另外需要 Git。首次安装下载约 750 MB，工作树和 Git 对象建议预留至少 1.6 GB，另留输出空间。下载只在明确执行安装命令时发生。

~~~sh
piano=./target/release/piano
"$piano" install-samples
take=tests/assets/MIDI/Senbonzakura-Hatsune-Miku-Full-Fidelity-A.mid
"$piano" convert "$take" --sound full --export wav -o senbon-full
"$piano" convert "$take" --sound clarity --export wav -o senbon-clarity
"$piano" convert "$take" --sound concert --lufs=-18 --export wav,mp4 --height 1080 --fps 60 -o senbon-concert
~~~

输出目录每次要用新名字。单独导出 WAV 保留输入时间轴。与 MP4 一同导出时，WAV 也会加上视频的前奏留白，首个按键位于 1.84 秒处。需要对齐比较时所有版本使用相同的导出组合。`choose ... --run` 也能传递下列音源选项。

默认安装目录为 `models/runtimes/salamander-v3`。可在安装和渲染前设置相同的 `PIANO_SALAMANDER` 绝对路径来共用缓存。准备一个尚不存在的目录路径或已经安装好的、版本匹配的 Git 工作树。安装和使用前会检查固定提交和 Samples 目录下的受跟踪文件。遇到缺失或修改，换一个新的安装路径，无需删除已有文件。

## 怎样选声音

| `--sound` | 作用 | 听什么 |
| --- | --- | --- |
| `lite`（默认） | 仓库原有 MP3 轻量音源与混音逻辑，不需要下载 | 旧版基准 |
| `full` | 完整 Salamander 分层和机械声、共鸣、踏板响应 | 原有力度分布在新音色下的表现 |
| `dynamic` | 在 full 上扩展高于 77 的触键力度，最高限于 127 | 强拍能否凸显，有无过亮、过硬 |
| `clarity` | 在 full 上缩短松键后的低音延音，调整各音区尾音和同键重击 | 低音是否盖住旋律，慢段是否过干 |
| `master` | 在 full 上按持续低频能量动态衰减低频 | 区分低音堆积与踏板问题 |
| `concert` | 同时使用 dynamic、clarity、master 和少量立体声早期反射 | 综合试听 |

多层引擎从 30 个根音、每个 16 档力度中选取录音，邻键按音高重采样。另有 88 份松键、69 份松键弦共鸣和 4 份踏板采样。整套共 641 份 FLAC，每次只解码用到的文件，同一个文件在一次渲染中只解码一次。采用上游的力度分界和 APM 自己的包络、踏板及增益算法。没有模拟所有 ARIA 扩展或完整钢琴物理结构。原生多层输出为 44.1 kHz、立体声、24 位 WAV，整曲按峰值统一缩放。

- `--hammer 12`（松键机械声）、`--resonance 28`（松键弦共鸣）、`--pedal-noise 6`（踏板动作声）和 `--room 0`（早期反射）仅用于多层音源。数值为默认百分比，concert 的 room 默认为 12。范围 0–100，0 关闭相应效果。关掉踏板动作声仍会保留延音。
- clarity 和 concert 把延音踏板额外保持的时间限制在 C3 以下 190 毫秒、C3 至 B3 为 340 毫秒，之后另有衰减尾音。同键再击时旧音加快退出。不会提前释放仍按着的低音，选择性延音踏板另行处理。
- 可选 `--lufs=-18` 支持整数 −40 至 −10。先由 FFmpeg 测量整曲综合响度和真峰值，再统一调节增益，为真峰值预留 1.8 dB 余量。受余量限制时成品可能比目标更轻。静音或太短无法测量时请移除此选项。严格盲听需将各文件匹配到共同可达的响度，并复测。

## 演奏数据怎么传递

钢琴 MIDI 导入保留 21–108 范围的非鼓组音符。`piano.json` 中的时间单位是秒。每音包含起始时间 `start`、按键时长 `dur`、音高 `midi`、归一化按键力度 `vel`，可带 `channel`、逻辑轨道 `track` 和 0–127 的 `releaseVelocity`。全局有 `trackNames` 及 `controls`，每个控制事件包含 `time, track, channel, controller, value`。轨道和通道从 0 开始，独立的指挥轨不占音符轨编号。

原生多层混音按通道处理 CC7 音量、CC10 立体声平衡、CC11 表情、CC64 延音、CC66 选择性延音、CC67 柔音及 CC121 控制器复位。音量、平衡和表情对正在发声的音也有效，变化使用约 5 毫秒过渡。CC64 按松键时深度近似半踏板。仅有开关数据时不会补造连续踩踏轨迹。旧 JSON 没有 CC64 时退回 `sustain` 区间。其他 CC 可往返传递，混音器不一定解释。不要将钢琴转换用作通用 MIDI 归档工具，变调轮、触后压力等未覆盖。

缺失松键力度时混音按中性值 64 估计，已有的显式 0 保留。若源模型只是复制按键力度到松键，渲染器无法得知真实松键速度。旧导出中已丢失的事件也无法恢复，最好重新导入保留的 `source.mid`。声音选项只在导出音频时生效，不会把增强的力度、延音或房间反射写回 MIDI。

## 自备 SFZ

另行安装 sfizz 的命令行程序 `sfizz_render`，放入 PATH 或用 `PIANO_SFIZZ_RENDER` 指定可执行文件。请只加载可信、授权的本地乐器，并保留它引用的采样文件和相对路径。

~~~sh
"$piano" convert "$take" --sfz "/path/to/piano.sfz" --lufs=-20 --export wav -o senbon-sfz
~~~

外部引擎读取此次生成的 `piano.mid`，由乐器文件和 sfizz 决定控制器响应。不能与 `--sound` 或原生声学旋钮混用。APM 使用 FFmpeg 对齐视频时间轴和输出长度。其他乐器及其许可证由使用者自行准备。

## 复测和署名

GitHub Actions 的 **Full Salamander listening test** 可手动重跑。它验证 MIDI 往返、16 档力度、MP4 解码，并从同一份《千本樱》A 输出六个随机编号的等响度 FLAC，核对 MIDI 一致性和真峰值。先听盲包，再查看独立答案包。**Local SFZ and loudness checks** 使用一个本地测试乐器检查 sfizz_render 和响度处理。

[Salamander Grand Piano v3 固定版本](https://github.com/sfzinstruments/SalamanderGrandPiano/tree/3382bf9496bba2486f5ab0de55a264d1dfc38404) 由 Alexander Holm 采样，kinwie 重映射，采用 [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)。分发时请保留署名、来源、许可和修改说明，参见[音源声明](licenses/Salamander.txt)。曲目及自备音源的权利另行处理。
