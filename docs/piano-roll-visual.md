# 钢琴卷帘预览与有声视频

## 运行和验收

切换到本分支后，在仓库根目录重新安装锁定的依赖并生成工作室页面。Python 和 FFmpeg 的环境说明见[工作室启动指南](钢琴工作室需求与验收.md)。

```sh
npm --prefix desktop ci --ignore-scripts
node desktop/stage.cjs
python tools/studio.py
```

在浏览器打开终端显示的本机地址，选择 `tests/assets/MIDI/Strive - Christopher Larkin (Silksong).mid`。播放后在“播放与导出”选择 720p、30 帧/秒，点击“导出有声 MP4”。旧便携版和静态页面没有本地导出服务。

1. 开启触键光效，检查首个和弦、密集轮指和长音。琴键颜色、玻璃亮边、触键光带、雾光及上升火花应与预览一致。
2. 关闭触键光效，或开启系统“减少动态效果”。设置即时影响预览，导出在点击时锁定。音符下落和琴键按压保留，装饰光效全部关闭。系统减少动效优先，解除后恢复原来的手动选择。
3. 切换音高配色或左右手配色、切换音名显示，重新导出检查。手动弹琴和页面控件不会录入视频。
4. 改动前端后重新运行 `node desktop/stage.cjs` 并重启服务。启动时会校验暂存的卷帘脚本，防止新视频渲染器配上旧预览资源。

## 绘制和时间轴

- `src/piano-roll.js` 统一使用 1280 × 720 逻辑坐标、88 键布局和同一触键线。SVG 负责指针交互，Canvas 绘制画面。浏览器跟随音频时钟，导出按帧号除以帧率取样。首音前的空白统一为 0.24 秒开场加 1.6 秒下落。
- `tools/studio_video.py` 保留输入校验与声音合成，调用 `desktop/roll-frames.cjs` 在本机使用锁定版本的 `@napi-rs/canvas`，以 RGBA 帧直接送入 FFmpeg。浏览器与离线绘图库的字体、抗锯齿以及 H.264 色度采样可能造成细小像素差异。
- 背景与未按下的键盘只在画布尺寸或音名显示改变时重绘。缓存音符渐变与光斑，仅遍历可见音符和持续按压的键。粒子使用按事件固定的随机种子和容量为 240 的对象池。回退时间或切换动效时清空旧状态。
- 延续 [Lumenote 的键位和触键设计](https://github.com/LumenoteApp/lumenote/blob/0c801f605537c6fad501d675912a25b01a756c85/src/render/Renderer.ts)，保留 [MIT 声明](licenses/Lumenote-MIT.txt)。参考 [Notefall](https://github.com/ekkx/notefall) 的暗色舞台和反射质感，独立绘制，没有移植其源代码或素材。

## 回归检查

```sh
node --test tests/*.test.cjs
npm --prefix desktop test
python tests/test-studio.py
```

已安装 Playwright 并设置 CHROMIUM 时可运行 `node tests/studio-browser.cjs studio-check`。该脚本实际下载并检查三档有声视频，另拦截两次导出请求检查系统减少动效的切换和音名设置。桌面测试比较 24、30、60 帧的同一时刻，涵盖重复触键、长音、关闭光效和回退重播。

《奋进》本机实测导入 3,169 个音符。正常和减少动效两版均导出 3,149 帧，时长 104.967 秒，音轨为 AAC。两种模式分别抽查第 60、93、132、150 帧，浏览器与解码后 MP4 的 RGB 通道平均绝对差在 1.93 至 2.01 之间（满量程 255）。
