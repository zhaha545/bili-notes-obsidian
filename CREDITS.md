# 致谢与第三方组件

本项目在早期原型中参考并延续了 `dsh-video-coursemap`（MIT）的部分思路与代码；主流程现已改为 B 站链接 → 本地逐字稿 → DeepSeek 笔记 → Obsidian。

运行时依赖（不随仓库分发，安装时由 pip/系统获取）：

- [yt-dlp](https://github.com/yt-dlp/yt-dlp) — Unlicense
- [mlx-whisper](https://github.com/ml-explore/mlx-examples/tree/main/whisper) / [mlx-lm](https://github.com/ml-explore/mlx-lm) — MIT
- [huggingface_hub](https://github.com/huggingface/huggingface_hub) — Apache-2.0
- [requests](https://github.com/psf/requests) — Apache-2.0
- [PyYAML](https://github.com/yaml/pyyaml) — MIT
- [Pillow](https://github.com/python-pillow/Pillow) — HPND
- [FFmpeg](https://ffmpeg.org/) — 依系统安装方式可能为 LGPL/GPL

模型与在线服务：

- `mlx-community/whisper-large-v3-turbo`（Whisper 模型，使用前请核对模型卡许可证）
- `mlx-community/Qwen2.5-7B-Instruct-4bit`（可选本地笔记模型，Apache-2.0）
- DeepSeek API（默认笔记模型提供方，使用须遵守其服务条款并自行配置 API Key）

仓库不包含模型权重、FFmpeg 二进制或 API Key。
