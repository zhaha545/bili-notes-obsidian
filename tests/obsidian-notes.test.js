import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const APP_ROOT = resolve('.')
const VENV_PYTHON = resolve('.venv-mlx/bin/python')
const PYTHON = existsSync(VENV_PYTHON) ? VENV_PYTHON : 'python3'

function runPython(script) {
  const result = spawnSync(PYTHON, ['-c', script], { cwd: APP_ROOT, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout.trim())
}

test('readable Obsidian names keep title, author and episode without a leading BV id', () => {
  const out = runPython(`
import json, sys
sys.path.insert(0, 'scripts')
import obsidian_naming as n
psy = {'title': '“当身体无法承受情绪，它也会哭泣”', 'author': '浮世叁千问', 'bvid': 'BV1CYSNzfEYJ', 'page': 1}
py = {'title': '3小时超快速入门Python | 动画教学【2026新版】', 'author': '林粒粒呀', 'bvid': 'BV1Jgf6YvE8e', 'page': 1}
habit = {'title': '我再说一遍，早起读书，午间冥想，傍晚跑步，夜晚复盘，少刷手机。', 'author': '进击的铁木君', 'bvid': 'BV1xx411c7mD', 'page': 1}
unsafe = {'title': 'A/B:C?D#E^F[G]|H - 哔哩哔哩_bilibili', 'author': '作者', 'bvid': 'BV1xx411c7mD', 'page': 2}
print(json.dumps({
  'note': n.obsidian_stem(psy, n.NOTE_KIND),
  'transcript': n.obsidian_stem(psy, n.TRANSCRIPT_KIND),
  'python_note': n.obsidian_stem(py, n.NOTE_KIND),
  'habit': n.obsidian_stem(habit, n.NOTE_KIND),
  'unsafe': n.obsidian_stem(unsafe, n.NOTE_KIND),
}, ensure_ascii=False))
`)
  assert.equal(out.note, '“当身体无法承受情绪，它也会哭泣” - 浮世叁千问（第1讲） - 学习笔记')
  assert.equal(out.transcript, '“当身体无法承受情绪，它也会哭泣” - 浮世叁千问（第1讲） - 逐字稿')
  assert.equal(out.python_note, '3小时超快速入门Python - 林粒粒呀（第1讲） - 学习笔记')
  assert.match(out.habit, /^我再说一遍，早起读书，午间冥想，傍晚跑步，夜晚复盘，少刷手机。 - 进击的铁木君（第1讲） - 学习笔记$/)
  assert.doesNotMatch(out.note, /BV/)
  assert.doesNotMatch(out.unsafe, /[\\/:*?"<>|#^\[\]]/)
  assert.match(out.unsafe, /（第2讲） - 学习笔记$/)
})

test('transcript is rebuilt as short readable sections and collapses Whisper loops', () => {
  const out = runPython(`
import json, sys
sys.path.insert(0, 'scripts')
import bili_to_transcript as bt
meta = {'title': '示例课程', 'author': '测试老师', 'bvid': 'BV1xx411c7mD', 'page': 1,
        'source': 'https://www.bilibili.com/video/BV1xx411c7mD/?p=1', 'duration': 70,
        'model': 'whisper-test', 'transcribed_at': '2026-12-28T15:00:00+08:00'}
segments = [
    {'start': 0, 'end': 5, 'text': '腹胶感神经占主导,胃部宫血充足'},
    {'start': 5.2, 'end': 9, 'text': '沿着脑肠肘,情绪会影响消化。'},
    {'start': 9.2, 'end': 12, 'text': '昨天昨天昨天昨天昨天昨天昨天昨天'},
    {'start': 30, 'end': 34, 'text': '肝气范胃,肝主书泻'},
]
groups = bt.group_segments(segments)
md = bt.render_transcript_markdown(meta, groups)
print(json.dumps({'groups': groups, 'md': md}, ensure_ascii=False))
`)
  assert.equal(out.groups.length, 2)
  assert.match(out.groups[0].text, /副交感神经/)
  assert.match(out.groups[0].text, /脑肠轴/)
  assert.match(out.groups[0].text, /胃部供血/)
  assert.ok((out.groups[0].text.match(/昨天/g) || []).length <= 2)
  assert.match(out.groups[1].text, /肝气犯胃，肝主疏泄/)
  assert.match(out.md, /^### 01 · 00:00 — 00:12$/m)
  assert.match(out.md, /^### 02 · 00:30 — 00:34$/m)
  assert.match(out.md, /^- 副交感神经占主导，胃部供血充足/m)
  assert.match(out.md, /共 \*\*2 段\*\*/)
  assert.match(out.md, /\[\[示例课程 - 测试老师（第1讲） - 学习笔记\|打开学习笔记\]\]/)
})

test('structured note keeps the five requested sections and enforces the knowledge-point format', () => {
  const out = runPython(`
import json, sys
sys.path.insert(0, 'scripts')
import course_note_generator as cg
body = '''## 一、一句话总结

这篇视频用一个生活案例解释情绪压力如何一步步变成胃部不适。

## 二、内容总结

视频先从考试前胃痛的现象讲起，再解释大脑和消化系统之间的联系。接着用三个生理变化说明压力如何影响胃。最后回到如何识别压力信号并照顾自己。

## 三、知识点拆解

### 1. 情绪压力会改变胃的功能

- **核心内容**：紧张时交感神经兴奋，胃的血流和蠕动都会受到影响。
- **视频中的解释或案例**：作者用上台汇报前胃痛举例。
- **关键原话**：胃其实是一个情绪器官。

### 2. 三重打击共同造成不适

- **核心内容**：血流减少、蠕动紊乱和内脏敏感度升高共同作用。
- **视频中的解释或案例**：作者用考试前夜胃胀说明这一过程。

## 四、联系实际：启发与行动指南

### 1. 生活启发

1. 对应知识点 1：紧张时先识别身体信号。
2. 对应知识点 2：不要把胃部不适只归因于饮食。
3. 对应知识点 2：重要任务前预留休息时间。

### 2. 行动清单

**今天就能做**
- **做什么：** 记录一次紧张时的身体反应。
  - **怎么做：** 写下当时的场景、身体感受和压力程度。
  - **完成标准：** 写满三项即完成。

**本周可以做**
- **做什么：** 记录压力事件和胃部感受。
  - **怎么做：** 连续三天在睡前各写一条。
  - **完成标准：** 完成一张三天的对照表。

### 3. 避坑提醒

1. 不要把所有胃痛都归因于情绪。
2. 持续不适应及时就医。

## 五、复习卡片

- 情绪压力会通过自主神经影响胃。
- 胃部不适是身体发出的信号。
'''
text = '逐字稿内容。' * 700
normalized = cg.normalize_note_body(body)
issues = cg.note_body_issues(normalized, text)
incomplete = cg.note_body_issues(cg.normalize_note_body(body.replace('### 2. 三重打击共同造成不适', '三重打击共同造成不适')), text)
note_md = cg.render_note_markdown({
  'title': '示例课程', 'author': '测试老师', 'bvid': 'BV1xx411c7mD', 'page': 1,
  'source': 'https://www.bilibili.com/video/BV1xx411c7mD/?p=1', 'duration': 70,
}, normalized, '心理学', 'local-llm', transcript_stem='示例课程')
print(json.dumps({
  'cleaned': normalized,
  'note_md': note_md,
  'issues': issues,
  'incomplete_issues': incomplete,
}, ensure_ascii=False))
`)
  assert.deepEqual(out.issues, [])
  assert.equal((out.cleaned.match(/^## 五、复习卡片$/gm) || []).length, 1)
  for (const heading of ['一、一句话总结', '二、内容总结', '三、知识点拆解', '四、联系实际：启发与行动指南', '五、复习卡片']) {
    assert.match(out.cleaned, new RegExp('^## ' + heading + '$', 'm'))
  }
  assert.match(out.cleaned, /### 1\. 情绪压力会改变胃的功能/)
  assert.match(out.cleaned, /\*\*核心内容\*\*/)
  assert.match(out.cleaned, /\*\*今天就能做\*\*/)
  assert.ok(out.incomplete_issues.some((item) => item.includes('知识点数量不足')))
  assert.match(out.note_md, /\[\[示例课程\|自动转写稿\]\]/)
  assert.match(out.note_md, /transcript: "\[\[示例课程\]\]"/)
  assert.match(out.note_md, /format_version: 3/)
})

test('legacy generated filenames migrate and wikilinks follow the rename', () => {
  const out = runPython(`
import json, sys, tempfile
from pathlib import Path
sys.path.insert(0, 'scripts')
import obsidian_naming as n
meta = {'title': '示例课程', 'author': '测试老师', 'bvid': 'BV1xx411c7mD', 'page': 1}
with tempfile.TemporaryDirectory() as temp:
    vault = Path(temp)
    old_t = vault / '哔哩哔哩/_逐字稿' / n.legacy_transcript_name(meta)
    old_n = vault / '哔哩哔哩/心理学' / 'BV1xx411c7mD-P1 - 心理学 - 示例课程.md'
    old_t.parent.mkdir(parents=True)
    old_n.parent.mkdir(parents=True)
    old_t.write_text('---\\ntitle: x\\nbvid: "BV1xx411c7mD"\\npage: 1\\n---\\n旧逐字稿\\n', encoding='utf-8')
    old_n.write_text('---\\ntitle: x\\nbvid: "BV1xx411c7mD"\\npage: 1\\n---\\n[[BV1xx411c7mD-P1 - 逐字稿]]\\n', encoding='utf-8')
    new_t = n.choose_human_path(vault / n.TRANSCRIPT_FOLDER, meta, n.TRANSCRIPT_KIND)
    new_n = n.choose_human_path(vault / n.VAULT_ROOT / '心理学', meta, n.NOTE_KIND)
    n.migrate_legacy_transcript(vault, meta, new_t)
    n.migrate_legacy_note(vault, meta, '心理学', new_n)
    print(json.dumps({
      'old_gone': not old_t.exists() and not old_n.exists(),
      'new_exists': new_t.exists() and new_n.exists(),
      'link_updated': ('[[' + new_t.stem) in new_n.read_text(encoding='utf-8'),
      'new_t': new_t.name, 'new_n': new_n.name,
    }, ensure_ascii=False))
`)
  assert.equal(out.old_gone, true)
  assert.equal(out.new_exists, true)
  assert.equal(out.link_updated, true)
  assert.doesNotMatch(out.new_t, /^BV/)
  assert.doesNotMatch(out.new_n, /^BV/)
})

test('a single index note links every completed note and groups them by subject', () => {
  const out = runPython(`
import json, sys, tempfile
from pathlib import Path
sys.path.insert(0, 'scripts')
from note_index import update_note_index
with tempfile.TemporaryDirectory() as temp:
    vault = Path(temp)
    psy = vault / '哔哩哔哩/心理学'
    py = vault / '哔哩哔哩/Python编程'
    psy.mkdir(parents=True)
    py.mkdir(parents=True)
    (psy / '当身体无法承受情绪 - 浮世叁千问（第1讲） - 学习笔记.md').write_text(
        '---\\ntitle: "当身体无法承受情绪"\\nbvid: "BV1CYSNzfEYJ"\\npage: 1\\nauthor: "浮世叁千问"\\nduration: "5:09"\\nsubject: "心理学"\\ncreated: 2026-12-28\\n---\\n', encoding='utf-8')
    (py / '3小时入门Python - 林粒粒呀（第1讲） - 学习笔记.md').write_text(
        '---\\ntitle: "3小时入门Python"\\nbvid: "BV1Jgf6YvE8e"\\npage: 1\\nauthor: "林粒粒呀"\\nduration: "2:57"\\nsubject: "Python编程"\\ncreated: 2026-12-28\\n---\\n', encoding='utf-8')
    first = update_note_index(vault)
    second = update_note_index(vault)
    text = Path(second['index_path']).read_text(encoding='utf-8')
    print(json.dumps({
      'path': str(Path(second['index_path']).relative_to(vault)),
      'count': second['note_count'],
      'text': text,
      'once': text.count('[[哔哩哔哩/心理学/当身体无法承受情绪 - 浮世叁千问（第1讲） - 学习笔记|') == 1,
    }, ensure_ascii=False))
`)
  assert.equal(out.path, '哔哩哔哩/学习笔记目录.md')
  assert.equal(out.count, 2)
  assert.equal(out.once, true)
  assert.match(out.text, /共 \*\*2 篇\*\*学习笔记 · \*\*2 个\*\*学科/)
  assert.match(out.text, /## 心理学（1 篇）/)
  assert.match(out.text, /## Python编程（1 篇）/)
  assert.match(out.text, /\[\[哔哩哔哩\/心理学\/当身体无法承受情绪 - 浮世叁千问（第1讲） - 学习笔记\|当身体无法承受情绪 - 浮世叁千问（第1讲） - 学习笔记\]\]/)
  assert.match(out.text, /\[\[哔哩哔哩\/Python编程\/3小时入门Python - 林粒粒呀（第1讲） - 学习笔记\|/)
})
