# 安全说明

## 不要提交的内容

- DeepSeek API Key、DSH 凭据文件或任何 `.env`。
- `~/Library/Application Support/BStationNotes/config.json`。
- 模型权重、虚拟环境、日志、个人 Obsidian 库、课程音频与逐字稿。

仓库的 `.gitignore` 已忽略 `.env*`、`config.json`、`.cache/`、`.venv-mlx/`、日志、`课程知识地图/` 等本机内容。

## 报告漏洞

请不要在公开 Issue 中贴出 API Key、Cookie、本地路径或完整私密日志。发现安全问题后，请通过仓库维护者提供的私密联系方式报告。

## 数据流与隐私

- 音频获取与 Whisper 转写在用户本机执行。
- 生成笔记时，逐字稿文本会发送给用户配置的 DeepSeek 兼容提供方。
- 本机 HTTP 服务只监听 `127.0.0.1`，不应对公网暴露。
- 不要把个人 API Key 写进客户端或公开仓库；共享部署应使用服务端代理并限流。
- 应用不读取或上传 B 站账号 Cookie；需要登录的视频可由用户手动提供临时 Cookie，且不应持久化或提交。
