# Changelog

## 未发布

- 笔记改为「既要专业、又要说人话」：一条线顺着视频讲、关键机制讲透、发散融进正文、存疑块分事实/观点/推断，`format_version` 升到 5。
- 引入 Obsidian 原生 Callout（`[!important]`/`[!note]`/`[!quote]`/`[!tip]`/`[!warning]`）只在关键处上色。
- 校验放宽为「正文充实 + 有 Callout 结构 + 有存疑块」，不满足时整篇返修。
- 修复 DeepSeek 偶发 `ConnectionError`：网络/超时/分块读取错误自动重试最多 3 次。
- 修复子进程输出读取线程 `ValueError: I/O operation on closed file`，并避免 stdout/stderr 管道竞争。
- 修复 DMG 构建脚本把旧版 DMG 打包进新安装包的问题（改用独立 staging 目录）。
- 修复系统代理/VPN 导致 B 站下载报 SSL EOF 的问题：yt-dlp 直连 B 站，绕过系统代理。
- 默认 DeepSeek 接口地址更新为 `https://aixj.one`（可在 `config.json` 用 `deepseek_base_url` 覆盖）。

## 1.0.0

- 将项目整理为可开源版本，补充安装、贡献、安全与第三方组件说明。
- 主流程：B 站视频链接 → 本地 Whisper 逐字稿 → DeepSeek 知识笔记 → Obsidian。
- 笔记统一为 `format_version: 3` 五段式结构，支持章节校验、返修与目录双链。
- 默认使用 DeepSeek（`deepseek-v4.1-flash` 或用户配置的兼容模型）；本地 Qwen 改为可选。
- 桌面应用支持进度、历史记录、DeepSeek 隐私说明与一键打开 Obsidian。
