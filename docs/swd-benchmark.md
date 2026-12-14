# 真人声与钢琴同录：分人声值不值？

分人声减少了把钢琴独奏误当作人声的情况，但两段的起音 F1 一降一升。快速模式适合先听草稿；想减少人声休止时的杂音，可在具备研究使用条件的环境中对照片段。路径模式的目标是器乐线，不能把它当作主唱分离器。

**材料与范围。** Christof Weiß 等的 [Schubert Winterreise Dataset 2.1](https://zenodo.org/records/10839767)（标注 [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)，HU33 单独标注 [Public Domain Mark](https://creativecommons.org/publicdomain/mark/1.0/)）。只取男中音与钢琴原录音 HU33 第18、24首的 WAV 和同名 ann_audio_note CSV，未使用 SC06，未分发录音、逐音标注或模型。第18首输入 47.65 秒，按谱标覆盖评 [0,42.90)；第24首输入前 48 秒，评 [0,46)，末 2 秒作缓冲。两例来自同一套录音，未核定为全部模型的训练外样本。

| 曲目 / 路线 | 起音命中 / 输出 | 起音 F1 | 起止 F1 | 时长 MAE | 有声帧同音 | 休止误响 |
|---|---:|---:|---:|---:|---:|---:|
| 18 快速 | 20 / 130 | 17.2% | 6.9% | 118 ms | 26.3% | 85.7% |
| 18 器乐路径 | 18 / 141 | 14.8% | 3.3% | 127 ms | 23.4% | 93.3% |
| 18 分人声 | 8 / 32 | 11.9% | 1.5% | 135 ms | 8.3% | 17.6% |
| 24 快速 | 11 / 101 | 16.7% | 4.5% | 260 ms | 40.8% | 95.1% |
| 24 器乐路径 | 11 / 116 | 15.0% | 4.1% | 261 ms | 40.5% | 97.1% |
| 24 分人声 | 14 / 62 | 30.1% | 8.6% | 244 ms | 39.4% | 16.6% |

- 参考来自总谱 MIDI 半自动对齐后的 voice，不是人工听写、连续 F0、真实松键、踏板余音或指法。对照的是人声旋律，不是钢琴伴奏；无左右手真值，未评双手可弹性。第18首有 91/103 个人声参考音在 ±50 ms 被钢琴同八度同音加倍，第24首为 4/31。命中同音不能证明识别出了正确声源。
- 只评窗口内起音。一对一匹配须相同 MIDI 且起音差 ≤50 ms；起止 F1 另要求结束差 ≤max(50 ms, 参考时长的 20%)。时长 MAE 仅在起音匹配对上计算，各路匹配到的集合不同。10 ms 各帧中点比对谱标音高，少量人声重叠以较晚起音为准；有声帧同音以标有人声的帧为分母，休止误响以未标人声的帧为分母。没做移调、八度折叠或事后对齐。
- 第24首分人声命中多 3 个，额外音从 90 减至 48，起音 F1 上升；但有声帧同音从 40.8% 略降到 39.4%。不能把 F1 的上升当作滑音或时值也更好。第18首分人声命中少了 12 个，起音 F1 反而下降。

## 资源与复测

从本地工作室实际 HTTP 入口顺序各跑一次。请求耗时不含服务启动；CPU 是进程树用户+系统时间；RSS 是每 25 ms 采样各进程常驻内存之和的峰值，可能重复计算共享页，也可能错过瞬时峰。云端 Linux CPU，Node 24.24.0、FFmpeg 7.1.6、Basic Pitch WASM SIMD 默认参数 128 ms / 0.50 / 0.30；可选 Demucs 4.0.1、htdemucs_6s、Torch 2.5.1+cpu、OMP/MKL 各 2 线程。不是 Windows 或手机基准。

| 路线 | 第18首：请求 / CPU / RSS | 第24首：请求 / CPU / RSS |
|---|---:|---:|
| 快速 | 1.90 s / 1.98 s / 120 MiB | 1.90 s / 1.96 s / 120 MiB |
| 器乐路径 | 2.04 s / 2.12 s / 131 MiB | 1.91 s / 1.99 s / 120 MiB |
| 分人声 | 58.11 s / 96.62 s / 1698 MiB | 53.69 s / 89.10 s / 1668 MiB |

按工作室说明启动，使用独立输出目录。已获许可且有本地可信缓存的研究环境才能测 vocals；否则只跑 direct 和 instrument。以服务显示的地址代替 BASE。以下为 Bash，在仓库根目录执行；SWD 指向展开后的数据目录。汇总和校验值见 [swd-benchmark.json](swd-benchmark.json)。

~~~sh
BASE=http://127.0.0.1:8765
for n in 18 24; do
  stem=Schubert_D911-${n}_HU33
  stop=42.90; if [ "$n" = 24 ]; then stop=46; fi
  outputs=()
  for mode in direct instrument vocals; do
    out="${stem}.${mode}.json"
    curl -fsS -H "Origin: $BASE" -H 'X-Piano-Studio: 1' -H 'Content-Type: application/octet-stream' \
      --data-binary "@$SWD/01_RawData/audio_wav/$stem.wav" "$BASE/api/lead/$mode/wav/48" -o "$out" || exit 1
    outputs+=("$out")
  done
  node tools/score-swd.mjs . "$SWD/02_Annotations/ann_audio_note/$stem.csv" "$stop" "${outputs[@]}"
done
~~~
