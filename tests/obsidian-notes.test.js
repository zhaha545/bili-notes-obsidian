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

test('note keeps the essence callout and warning block, and is written plainly', () => {
  const out = runPython(`
import json, sys
sys.path.insert(0, 'scripts')
import course_note_generator as cg
body = '''> [!important] 一句话
> 胃痛不全是饮食问题，很多时候是情绪在报警。

## 为什么情绪会变成胃痛

- 先讲现象：考试前、上台前容易胃痛。
  > 作者点题：胃其实是一个情绪器官。
- 机制有三条：
  ① 交感神经兴奋，胃部血流减少
  ② 蠕动紊乱
  ③ 内脏敏感度升高
  > 说白了，胃像一台被踩了刹车的发动机，油供不上、还抖。

> [!note] 串起来就是
> 情绪压力通过自主神经影响胃，所以胃痛是身体在报警。

> [!warning] 该较真的地方
> 别把所有胃痛都赖到饮食头上，持续不适要就医。
'''
text = '逐字稿内容。' * 700
normalized = cg.normalize_note_body(body)
issues = cg.note_body_issues(normalized, text)
incomplete = cg.note_body_issues(cg.normalize_note_body(body.replace('> [!warning] 该较真的地方', '> 这一节先略过')), text)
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
  assert.match(out.cleaned, /\[!important\] 一句话/)
  assert.match(out.cleaned, /\[!note\] 串起来就是/)
  assert.match(out.cleaned, /\[!warning\] 该较真的地方/)
  assert.match(out.cleaned, /说白了/)
  assert.ok(out.incomplete_issues.some((item) => item.includes('缺少存疑块')))
  assert.match(out.note_md, /\[\[示例课程\|自动转写稿\]\]/)
  assert.match(out.note_md, /transcript: "\[\[示例课程\]\]"/)
  assert.match(out.note_md, /format_version: 5/)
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
