<p align="center">
  <img src="assets/app-icon.png" width="112" alt="链记图标">
</p>

# 链记

把 B 站视频链接变成一份可复习、可落地的 Obsidian 学习笔记。

**你只需要粘贴链接。** 应用在本机获取音频并用 Whisper 转成带时间戳的逐字稿，再调用 DeepSeek 生成结构化 Markdown 笔记，最后直接写入你的 Obsidian 库。

> 不需要保持浏览器前台，不需要播放视频，也不需要手动复制字幕。

## 功能

- 粘贴 B 站视频链接、整段分享文字或 `b23.tv` 短链
- 本地 `yt-dlp` 获取公开视频音频
- 本地 `mlx-whisper`（large-v3-turbo）生成中文逐字稿
- 默认调用 DeepSeek 生成知识笔记
- 自动保存逐字稿、学习笔记与可点击双链
- 自动维护 `学习笔记目录.md`
- 桌面应用提供实时进度、错误日志、最近记录与一键打开 Obsidian
- 本地 Qwen 模型仍可选，但默认不再使用

## 笔记风格（`format_version: 4`）

笔记不再使用固定的五段式模板，而是按你自己的记录风格来写：

- **口语、犀利、直给**：允许「拴条狗都能当经理」这种强度的表达
- **比喻优先**：抽象概念要打比方拉近（央行是「妈」，其他银行是「儿子」）
- **本质追问**：每个主题尽量用一句「本质：……」收口
- **一句话总结**：结尾用 `✅ 一句话总结：……`
- **重点/避坑**：用 `🔺` 标出坑和提醒
- **符号体系**：`**加粗**` 做小节标题，`-`/`>` 分层，`【】` 标定义，`“”` 标原话，`①②③` 编号，`🚫` 禁止
- **行动导向**：结尾补「普通人怎么做 / 机遇在哪 / 坑在哪」

生成器会校验正文是否充实、是否包含 `✅ 一句话总结` 和至少一处 `🔺` 重点/避坑提醒；不满足时让 DeepSeek 整篇返修，仍不合格则报错，不会退回本地 Qwen 或写入低质量回退稿。

## 工作流程

```text
B站链接 / 分享文字
        ↓
   yt-dlp 获取音频（本机）
        ↓
 mlx-whisper 转写逐字稿（本机）
        ↓
  DeepSeek 生成五段式 Markdown 笔记（云端）
         ↓
  写入 Obsidian 库 + 更新学习目录
```

## 界面预览

![链记主界面](assets/screenshots/app-top.png)

![任务进度与最近笔记](assets/screenshots/app-full.png)

## 直接下载安装包（推荐给普通用户）

1. 打开本仓库的 [Releases](https://github.com/zhaha545/bili-notes-obsidian/releases) 页面，下载 `Lianji-1.0.0.dmg`。
2. 双击 DMG，把 `链记.app` 拖到「应用程序」。
3. 首次打开时如提示“Apple 无法验证‘链记’”或弹窗只有「完成」：先点「完成」关闭；**不要直接从 DMG 里双击打开**，先把 `链记.app` 拖到「应用程序」，再到「应用程序」里按住 Control 点击图标 →「打开」→「打开」。首次成功后，以后正常双击即可。本项目未购买 Apple Developer 签名，因此 macOS 会拦截一次。
   - 如果仍被拦：打开「系统设置 → 隐私与安全性」，找到“链记 已被阻止打开”，点「仍要打开」。
   - 终端兜底命令：`xattr -dr com.apple.quarantine "/Applications/链记.app"`，之后双击打开。
4. 双击 DMG 中的 `配置 DeepSeek.command`，在文本编辑里填入你的 `deepseek_api_key` 并保存。
   - 如果系统拦截该脚本，右键 → 打开；或手动复制 `config.example.json` 到：
     `~/Library/Application Support/Lianji/config.json`
5. 双击 `链记.app`，粘贴 B 站视频链接，点击「生成 Obsidian 笔记」。
6. 首次转写会自动下载约 1.5 GB 的 Whisper 模型到 `~/Library/Application Support/Lianji/hf`，保持网络畅通即可；之后无需重复下载。

安装包已内置 Python、Node.js、ffmpeg 和程序代码，**不需要自己安装 Homebrew 或配置 Python 环境**。只需要 Apple Silicon macOS 与 Obsidian，并自备 DeepSeek API Key。

## 环境要求（仅源码安装需要）

- Apple Silicon macOS（MLX 依赖 arm64）
- Python 3.9+（已验证 3.9；推荐使用更新的 Python）
- `ffmpeg`
- Node.js（仅桌面启动器需要）
- Obsidian（笔记库）
- DeepSeek API Key，或可兼容 Anthropic Messages 的模型服务

## 安装

```bash
git clone https://github.com/zhaha545/bili-notes-obsidian.git
cd bili-notes-obsidian
bash scripts/bootstrap_macos.sh
```

`bootstrap_macos.sh` 会：

- 创建 `.venv-mlx/`
- 安装 `requirements.txt` 中的依赖
- 下载 Whisper `large-v3-turbo` 模型（约 1.5 GB）
- 在桌面生成 `链记.app`

如果缺少 `ffmpeg` 或 Node.js，脚本会提示先安装：

```bash
brew install ffmpeg node
```

## 配置 DeepSeek

### 方式 A：安装包用户（推荐）

双击 DMG 中的 `配置 DeepSeek.command`，填入 API Key 后保存。配置文件实际位于：

```bash
~/Library/Application Support/Lianji/config.json
```

### 方式 B：源码运行时配置文件

```bash
mkdir -p "$HOME/Library/Application Support/BStationNotes"
cp config.example.json "$HOME/Library/Application Support/BStationNotes/config.json"
```

编辑该文件：

```json
{
  "deepseek_api_key": "你的 API Key",
  "deepseek_base_url": "https://api.deepseek.com/anthropic",
  "deepseek_model": "deepseek-chat"
}
```

`deepseek_base_url` 需指向兼容 Anthropic Messages 的接口；应用会自动拼接 `/v1/messages`（如果地址已经以 `/messages` 或 `/v1` 结尾也会自动处理）。

### 方式 B：环境变量

```bash
export DEEPSEEK_API_KEY="你的 API Key"
export BILI_DEEPSEEK_BASE_URL="https://api.deepseek.com/anthropic"
export BILI_DEEPSEEK_MODEL="deepseek-chat"
```

### 方式 C：已有 DSH 凭据

如果本机已经安装并配置 DeepSeek Harness（DSH），生成器会自动读取 `~/.dsh/.credentials.yaml` 中的 `CC_SWITCH_DSH_DEEPSEEK`，无需重复填写。此方式仅适用于已配置 DSH 的本机。

> 密钥只在本机内存中使用，不会写入笔记、前端、日志或 Git。不要提交 `.env` 或真实 `config.json`。

## 运行

### 桌面应用

双击桌面 `链记.app`，或：

```bash
open "$HOME/Desktop/链记.app"
```

页面默认地址：`http://127.0.0.1:47833/`。

### 命令行

```bash
# 启动本机 Web 服务
.venv-mlx/bin/python app/obsidian_server.py

# 只转写一篇课程
.venv-mlx/bin/python scripts/bili_to_transcript.py "https://www.bilibili.com/video/BV…/?p=1"

# 只生成笔记（默认 DeepSeek）
.venv-mlx/bin/python scripts/course_note_generator.py \
  --cache-json .cache/bili-transcripts/<BV>-P1/transcript.json

# 可选：显式使用本地 Qwen
.venv-mlx/bin/python scripts/course_note_generator.py \
  --cache-json .cache/bili-transcripts/<BV>-P1/transcript.json --engine local
```

## Obsidian 输出

默认读取本机 Obsidian 当前打开的库；也可以设置 `OBSIDIAN_VAULT_PATH` 或用 `--vault` 指定。

```text
<Obsidian 库>/
└── 哔哩哔哩/
    ├── 学习笔记目录.md
    ├── _逐字稿/
    │   └── <标题> - <UP主>（第1讲） - 逐字稿.md
    └── <学科>/
        └── <标题> - <UP主>（第1讲） - 学习笔记.md
```

文件名保留可读标题；BV 号、来源、作者、时长、逐字稿双链保存在 YAML frontmatter 中。

## 数据与隐私

- 音频获取和语音转写在本机执行。
- 生成笔记时，**逐字稿文本会发送给用户配置的 DeepSeek 提供方**。
- 本机服务只监听 `127.0.0.1:47833`，不暴露到局域网或公网。
- 转写结束会自动删除临时音频；长期只保留逐字稿缓存 JSON。
- 公开视频无需登录；会员/付费视频可手动使用临时浏览器 Cookie，不持久化、不提交。
- 本项目不绕过 B 站访问控制，不提供盗版内容；请仅处理你有权访问并用于个人学习的内容。

## 测试

```bash
node --test tests/*.test.js
```

测试覆盖：B 站 URL 解析、逐字稿分段与合并、Obsidian 命名/迁移/目录、五段式笔记校验、DeepSeek/本地生成器结构、设置持久化、服务端 API 等。

## 目录结构

```text
app/
  obsidian_server.py       # 本机 HTTP 服务
  obsidian_public/         # 链接输入前端
scripts/
  bili_to_transcript.py    # 音频 → 本地 Whisper → 逐字稿
  course_note_generator.py # 逐字稿 → DeepSeek/本地模型 → 笔记
  obsidian_naming.py       # Obsidian 命名与双链
  note_index.py            # 学习笔记目录
  bootstrap_macos.sh       # 一键安装
docs/
  bili-to-obsidian.md      # 详细工作流
```

## 已知限制

- 默认仅支持 Apple Silicon macOS；Windows/Intel 需要替换转写后端。
- 只处理音频，不识别画面中的幻灯片。
- 只处理单个分 P；多 P 课程请分别发送链接。
- 自动转写可能存在同音词/人名/数字误识别，笔记属于初稿，应结合逐字稿与原视频核对。
- B 站接口与 `yt-dlp` 可能随平台变化；登录/会员/地区限制可能需要临时 Cookie。

## 许可证

MIT。第三方组件与模型见 [CREDITS.md](CREDITS.md)。
