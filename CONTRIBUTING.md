# 参与贡献

1. 先创建 Issue 说明问题、复现步骤或改进目标。
2. Fork 仓库并从 `main` 创建分支。
3. 本地准备环境：

```bash
bash scripts/bootstrap_macos.sh
node --test tests/*.test.js
```

4. 提交前确认：
   - 不包含 API Key、Cookie、个人路径、模型文件、日志、Obsidian 私人笔记。
   - 涉及笔记格式时，同步更新 `scripts/course_note_generator.py`、测试与 `docs/bili-to-obsidian.md`。
   - 涉及界面时，确认 `app/obsidian_public/` 在本机服务下能正常加载。
   - 新依赖需说明用途与许可证。

默认分支为 `main`。提交信息建议使用简短祈使句，例如 `fix: handle expired Bilibili links`。
