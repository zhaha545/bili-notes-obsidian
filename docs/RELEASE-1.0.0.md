# 链记 1.0.0 · macOS 安装包

把 B 站视频链接变成可复习、可落地的 Obsidian 学习笔记。

**你只需要粘贴链接。** 音频下载和 Whisper 转写在本地完成，DeepSeek 结合逐字稿与自己的理解，按你的个人笔记风格写成 Markdown 笔记并直接保存进 Obsidian。

## 本次更新

- 笔记改为「既要专业、又要说人话」：一条线顺着视频讲、关键机制讲透、发散融进正文、存疑块分事实/观点/推断
- 引入 Obsidian 原生 Callout 只在关键处上色
- 修复 AI 视频被误分到「机器人」、心理视频被误分到「数学」的学科分类问题
- DeepSeek 偶发网络连接失败时自动重试最多 3 次；某个 API Key 失效或额度用尽时，自动换下一个可用 Key 继续
- 修复系统代理/VPN 导致 B 站下载报 SSL EOF 的问题：yt-dlp 直连 B 站
- 默认 DeepSeek 接口地址更新为 `https://aixj.one`（可在配置里覆盖）
- 修复处理日志读取崩溃，以及构建脚本把旧 DMG 打进新安装包的问题

![链记主界面](https://raw.githubusercontent.com/zhaha545/bili-notes-obsidian/main/assets/screenshots/app-top.png)

![任务进度与最近笔记](https://raw.githubusercontent.com/zhaha545/bili-notes-obsidian/main/assets/screenshots/app-full.png)

## 3 分钟上手

1. 下载本页附件 **`Lianji-1.0.0.dmg`**。
2. 双击 DMG，把 `链记.app` 拖到「应用程序」。
3. 首次打开如提示“Apple 无法验证‘链记’”或弹窗只有「完成」：先点「完成」；**不要直接从 DMG 里双击打开**，先把 `链记.app` 拖到「应用程序」，再到「应用程序」里按住 Control 点击图标 →「打开」→「打开」。首次成功后，以后正常双击即可。
   - 如果仍被拦：「系统设置 → 隐私与安全性」→ 找到“链记 已被阻止打开” →「仍要打开」。
   - 终端兜底：`xattr -dr com.apple.quarantine "/Applications/链记.app"`。
4. 配置 DeepSeek API Key：双击 DMG 中的 **`配置 DeepSeek.command`**，在文本编辑里填写 `deepseek_api_key` 并保存。
   - 如果系统拦截该脚本，右键 → 打开；或手动把 `config.example.json` 复制到 `~/Library/Application Support/Lianji/config.json` 后编辑。
5. 双击 `链记.app`，粘贴 B 站视频链接或 `b23.tv` 分享文字，点击 **「生成 Obsidian 笔记」**。
6. 首次转写会自动下载约 **1.5 GB** Whisper 模型到 `~/Library/Application Support/Lianji/hf`，请保持网络畅通；以后无需重复下载。

## 安装包包含什么

- `链记.app`
- Python 3.9 运行时
- yt-dlp、mlx-whisper、requests 等精简依赖
- Node.js arm64 启动器
- 静态 FFmpeg
- `配置 DeepSeek.command` 与 `config.example.json`
- `安装说明.txt`

**不需要自己安装 Homebrew、Python、Node.js 或 ffmpeg。**

## 系统要求

- Apple Silicon macOS（M1 / M2 / M3 / M4 / M5 及后续 Apple Silicon，macOS 12+）
- Obsidian
- DeepSeek API Key，或兼容 Anthropic Messages 的模型服务
- 首次下载 Whisper 模型时需要网络；生成笔记时会把逐字稿文本发送给已配置的 DeepSeek 模型

## 笔记风格

笔记「既要专业、又要说人话」：

- **一条线**：顺着视频本身的逻辑讲（问题 → 答案 → 为什么 → 边界 → 背景 → 落点 → 怎么用），不复刻作者大纲
- **专业**：机制、术语、逻辑链、边界一个不省，关键机制讲透到「能自己重推」
- **人话**：口语化、带点你的味道，专业术语用一句人话解释
- **存疑**：事实 / 作者观点 / 我的推断三种东西绝不混，存疑块放最后
- **Obsidian Callout**：只在关键处上色，原生配色不自定义 CSS

逐字稿和笔记会自动写入 Obsidian 的 `哔哩哔哩/` 目录，并维护 `学习笔记目录.md`。

## 隐私与已知限制

- 音频获取、临时音频清理和 Whisper 转写都在本机完成；不会保存音频文件。
- 生成笔记时，逐字稿会发送到你配置的 DeepSeek 模型。
- 本地服务只监听 `127.0.0.1:47833`，不对外网开放。
- 安装包未经 Apple Developer 签名和公证，首次打开需要 Control + 点击「打开」。
- 目前仅支持 Apple Silicon macOS；Windows / Intel 请关注后续版本或按源码自行改造。
- 仅处理单个分 P；多 P 课程请分别发送链接。
- 自动转写可能有同音字/人名/数字误差，重要内容请对照逐字稿和原视频。

源码与完整文档：<https://github.com/zhaha545/bili-notes-obsidian>
