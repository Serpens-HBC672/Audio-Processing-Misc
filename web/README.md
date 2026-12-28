# 网页入口与共享代码

从仓库根目录启动 `python -m http.server 8000 --bind 127.0.0.1`，打开 [本地页面](http://127.0.0.1:8000/index_optimized_v6.html)。浏览器通过 HTTP 加载 ES 模块、Worker 和模型文件。页面源码使用锁定版本的 CDN 依赖，打包时会复制到本地。命令行转写和导出无需启动网页。

| 需要修改的功能 | 入口 |
| --- | --- |
| 页面结构、样式和初始布局 | 根目录的 `index_optimized_v6.html`、`styles/`、`ui/layout.js` |
| 绑定控件、启动与退出 | `main.js`、`ui/` |
| 当前文件、音符和异步任务版本 | `session.js` |
| 导入音视频或 MIDI、下载 | `io/` |
| 转写、和弦、Worker 调度 | `analysis/` |
| 采样、合成、播放与键盘 | `audio/`、`piano/` |
| 时间线、量化、撤销与重做 | `editor/` |
| 制谱、分页、图像和音频导出 | `score/`、`export/` |

## 与命令行共用的文件

- [src/analysis.js](../src/analysis.js) 既是浏览器 Worker 入口，也由 Node 加载。原来的 `analysis.cjs` 保留命令行导入路径。
- [src/midi.js](../src/midi.js) 提供 MIDI 解析、写入与音符提取。页面在 `io/midi.js` 中传入轨道和分手选项。
- [src/basic-pitch/](../src/basic-pitch/) 保存计算图、权重和两个 WASM 内核。浏览器首次选择 Basic Pitch 执行分析时才读取，失败后可重试。命令行通过 `src/basic-pitch.cjs` 读取相同文件。许可与来源见[模型清单](../docs/model-redistribution.md)。

## 验证改动

从仓库根目录运行 `node --test tests/web-entry.test.cjs` 检查入口、资源和模型。新增的网页 JS 和 CSS 由 [desktop/web-assets.cjs](../desktop/web-assets.cjs) 统一收集。新增其他资源时同步检查 [工作室静态资源清单](../tools/studio.py)。

在安装 Chrome 的环境中可执行以下命令，验证 Pages 子目录下的加载、模型延迟读取和 Worker 推理。

```sh
npm --prefix desktop ci --ignore-scripts
node desktop/stage.cjs --pages
node desktop/pages-smoke.cjs
```
