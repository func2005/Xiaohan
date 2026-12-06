# 第三方组件

`memories.html` 内的 `licenses` 和 `video-encoder-license` 节点随单文件礼盒保留许可正文。以下链接用于查阅源码和许可。

| 组件 | 版本或来源 | 许可 |
| --- | --- | --- |
| Three.js | [r160](https://github.com/mrdoob/three.js/tree/r160) | MIT |
| gifenc | [1.0.3](https://www.npmjs.com/package/gifenc/v/1.0.3) | MIT |
| fflate | [0.8.2](https://github.com/101arrowz/fflate/tree/v0.8.2) | MIT |
| MediaPipe Tasks Vision | [0.10.22-rc.20250304](https://www.npmjs.com/package/@mediapipe/tasks-vision/v/0.10.22-rc.20250304) | Apache-2.0 |
| MediaPipe Hand Landmarker (Full, FP16) | [官方文档](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker) · [模型卡](https://huggingface.co/litert-community/MediaPipe-HandLandmarker-Full) | Apache-2.0 |
| h264-mp4-encoder | [1.0.12 对应源码](https://github.com/TrevorSundberg/h264-mp4-encoder/tree/6d177fd043157606224cef4702e134dd31f6adfa) | MIT |
| minih264 | [编码器使用的源码](https://github.com/TrevorSundberg/minih264/tree/25f441086ac8f2eef1c883476c095f9397843ac8) | CC0-1.0 |
| libmp4v2 | [编码器使用的源码](https://github.com/TrevorSundberg/libmp4v2/tree/d49b4466ed76fc23b59e31a5f7f10f34b30ad7c4) | MPL-1.1 |

内嵌手势模型解压后的 SHA-256 为 `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1`。视频编码器的 JavaScript 绑定在此版本中经过调整，以支持页面的内容安全策略。上表提供 libmp4v2 的对应源码与构建该版本编码器所用的上游工程。
