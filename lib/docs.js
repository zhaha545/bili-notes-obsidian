import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { atomicWriteFile, atomicWriteJson, safeFilePart, readJsonFile } from './state.js'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
const DEFAULT_CONVERTER = join(MODULE_DIR, '..', 'scripts', 'md2docx.py')

export function mermaidSafe(text, max = 60) {
  return String(text || '')
    .replace(/[()[\]{}|<>'"`\\/]/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max) || '未命名'
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
}

function localDate(timestamp) {
  if (!timestamp) return '未知'
  try {
    return new Date(timestamp).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return new Date(timestamp).toISOString()
  }
}

function addBullets(lines, items, emptyText) {
  if (!items?.length) {
    lines.push(`- ${emptyText}`)
    return
  }
  for (const item of items) lines.push(`- ${item}`)
}

function recordBodyLines(record, level = 1) {
  const h = '#'.repeat(level)
  const section = '#'.repeat(level + 1)
  const summary = record.summary || {}
  const evidence = record.evidence || {}
  const transcript = evidence.transcript || {}
  const hasTranscript = !!transcript.available && (transcript.segments || 0) > 0
  const lines = []
  lines.push(`${h} ${record.title || '未命名课程'}`)
  lines.push('')
  lines.push(`> 学科：${record.subjectName || '未分类'} · 来源：${record.url}`)
  lines.push(`> 视频：${record.bvid} · 分 P：${record.page} · 作者：${record.owner || '未知'} · 时长：${formatDuration(record.duration)} · 整理：${localDate(record.processedAt)}`)
  lines.push('')
  lines.push(`${section} 一句话总结`)
  lines.push(summary.oneLiner || '暂无总结')
  lines.push('')
  lines.push(`${section} 证据范围`)
  lines.push(`- 讲授正文：${hasTranscript ? `可用（${transcript.segments} 段，约 ${transcript.chars || 0} 字${transcript.language ? `，语言 ${transcript.language}` : ''}）` : '未取得公开可用字幕，本笔记不声称覆盖完整讲授'}`)
  lines.push(`- 视频简介：${evidence.description ? `有（${evidence.description} 字）` : '没有可用简介'}`)
  lines.push(`- 标签：${evidence.tags?.length ? evidence.tags.join('、') : '暂无'}`)
  lines.push(`- 弹幕样本：${evidence.danmaku?.available ? `${evidence.danmaku.sample} 条（原始 ${evidence.danmaku.total} 条）` : '未取得'}`)
  lines.push(`- 评论样本：${evidence.comments?.available ? `${evidence.comments.count} 条` : '未取得'}`)
  lines.push(`- 公开标签与统计（示例）：弹幕 ${evidence.stats?.danmaku ?? '未知'} · 评论 ${evidence.stats?.reply ?? '未知'} · 收藏 ${evidence.stats?.favorite ?? '未知'}`)
  lines.push('')
  lines.push(`${section} ${hasTranscript ? '核心知识点' : '主题线索（未取得讲授正文）'}`)
  for (const topic of summary.knowledge || []) {
    lines.push(`**${topic.topic}**${hasTranscript && topic.evidence === 'description' ? '（依据：简介）' : ''}`)
    for (const point of topic.points || []) lines.push(`- ${point}`)
    lines.push('')
  }
  lines.push(`${section} 知识地图`)
  lines.push('```mermaid')
  lines.push('mindmap')
  lines.push(`  root((${mermaidSafe(record.title, 45)}))`)
  for (const topic of summary.knowledge || []) {
    lines.push(`    ${mermaidSafe(topic.topic, 35)}`)
    for (const point of (topic.points || []).slice(0, 3)) lines.push(`      ${mermaidSafe(point, 55)}`)
  }
  lines.push('```')
  lines.push('')
  if (summary.terms?.length) {
    lines.push(`${section} 关键术语`)
    for (const term of summary.terms) lines.push(`- **${term.term}**：${term.explanation}`)
    lines.push('')
  }
  lines.push(`${section} 弹幕与评论关注点`)
  addBullets(lines, summary.discussion, '暂无可用观众讨论样本。')
  lines.push('')
  lines.push(`${section} 疑点与资料缺口`)
  addBullets(lines, [...(summary.openQuestions || []), ...(summary.evidenceCaveats || [])], '暂未记录额外疑点。')
  lines.push('')
  lines.push(`${section} 复习问题`)
  addBullets(lines, summary.reviewQuestions, '暂无复习问题。')
  lines.push('')
  return lines
}

export function buildVideoMarkdown(record) {
  return recordBodyLines(record, 1).join('\n').replace(/\s+$/, '') + '\n'
}

export function buildSubjectMarkdown(subject, records) {
  const lines = [
    `# ${subject.name} 学习手册`,
    '',
    `> 自动整理 · 更新时间 ${localDate(Date.now())} · 已收录 ${records.length} 个视频`,
    '> 本手册由每门课的独立笔记汇总重建；同一 BV 与分 P 只保留一份。',
    '',
    '## 学科总览',
    '```mermaid',
    'mindmap',
    `  root((${mermaidSafe(subject.name, 30)}))`,
  ]
  for (const record of records) lines.push(`    ${mermaidSafe(record.title, 50)}`)
  lines.push('```', '', '## 课程目录')
  if (!records.length) lines.push('- 暂无课程。')
  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    const transcript = record.evidence?.transcript?.available ? '有字幕' : '正文未取得'
    lines.push(`- ${i + 1}. ${record.title}（${record.bvid} · P${record.page} · ${transcript}）`)
  }
  lines.push('', '## 学习笔记')
  for (const record of records) {
    lines.push('---', '')
    lines.push(...recordBodyLines(record, 2))
  }
  return lines.join('\n').replace(/\s+$/, '') + '\n'
}

export function buildOverviewMarkdown(subjects, records) {
  const lines = [
    '# 课程知识地图',
    '',
    `> 自动整理 · 更新时间 ${localDate(Date.now())} · 学科 ${subjects.length} 个 · 视频 ${records.length} 个`,
    '',
    '## 学科总览',
    '```mermaid',
    'mindmap',
    '  root((课程知识地图))',
  ]
  for (const subject of subjects) lines.push(`    ${mermaidSafe(subject.name, 30)}`)
  lines.push('```', '', '## 学科与课程')
  if (!subjects.length) lines.push('- 暂无已整理的学科。')
  for (const subject of subjects) {
    const own = records.filter((record) => record.subjectKey === subject.key)
    lines.push(`### ${subject.name}（${own.length} 个视频）`)
    if (!own.length) lines.push('- 暂无课程。')
    for (const record of own) {
      const transcript = record.evidence?.transcript?.available ? '有字幕' : '正文未取得'
      lines.push(`- ${record.title} — ${record.bvid} · P${record.page} · ${transcript}`)
    }
    lines.push('')
  }
  return lines.join('\n').replace(/\s+$/, '') + '\n'
}

export function findPython(options = {}) {
  const home = options.homedir || homedir()
  const candidates = []
  const runtimes = join(home, '.dsh', 'dsh-runtimes')
  try {
    for (const runtime of readdirSync(runtimes).sort()) {
      candidates.push(join(runtimes, runtime, 'dependencies', 'python', 'bin', 'python3'))
      candidates.push(join(runtimes, runtime, 'dependencies', 'python', 'python.exe'))
    }
  } catch { /* optional */ }
  candidates.push('python3', 'python')
  for (const candidate of [...new Set(candidates)]) {
    try {
      const check = spawnSync(candidate, ['-c', 'import docx'], { timeout: 8000, windowsHide: true })
      if (check.status === 0) return candidate
    } catch { /* try next */ }
  }
  return null
}

export function convertMarkdownWithPython(pythonPath, converterPath, markdown, docxPath) {
  mkdirSync(dirname(docxPath), { recursive: true })
  const token = `${process.pid}-${randomUUID().slice(0, 8)}`
  const tempMd = join(dirname(docxPath), `.md2docx-${token}.md`)
  const tempDocx = join(dirname(docxPath), `.md2docx-${token}.docx`)
  writeFileSync(tempMd, markdown, 'utf8')
  try {
    const result = spawnSync(pythonPath, [converterPath, tempMd, tempDocx], {
      timeout: 90000, windowsHide: true, encoding: 'utf8',
    })
    if (result.status !== 0 || !existsSync(tempDocx)) {
      throw new Error(`Word 转换失败：${String(result.stderr || result.stdout || result.error?.message || '').trim().slice(0, 500)}`)
    }
    renameSync(tempDocx, docxPath)
  } finally {
    for (const temp of [tempMd, tempDocx]) {
      try { if (existsSync(temp)) rmSync(temp, { force: true }) } catch { /* best effort */ }
    }
  }
}

export class DocsStore {
  constructor({ outputDir, pythonPath, converterPath = DEFAULT_CONVERTER }) {
    this.outputDir = outputDir
    this.pythonPath = pythonPath
    this.converterPath = converterPath
    this.stateDir = join(outputDir, '.state')
    this.recordsDir = join(this.stateDir, 'records')
    mkdirSync(this.recordsDir, { recursive: true })
  }

  recordPath(key) {
    return join(this.recordsDir, `${safeFilePart(key, 80).replace(/:/g, '-')}.json`)
  }

  saveRecord(record) {
    atomicWriteJson(this.recordPath(record.key), record)
  }

  loadRecord(key) {
    return readJsonFile(this.recordPath(key), null)
  }

  listRecords() {
    let names = []
    try { names = readdirSync(this.recordsDir).filter((name) => name.endsWith('.json')) } catch { return [] }
    const records = []
    for (const name of names) {
      const record = readJsonFile(join(this.recordsDir, name), null)
      if (record?.key) records.push(record)
    }
    return records.sort((a, b) => (a.processedAt || 0) - (b.processedAt || 0))
  }

  pathsFor(record) {
    const subjectFolder = safeFilePart(record.subjectName, 40)
    const fileName = `${record.bvid}-P${record.page}-${safeFilePart(record.baseTitle || record.title, 46)}`
    const subjectDir = join(this.outputDir, '学科', subjectFolder)
    return {
      videoMd: join(subjectDir, '单课笔记', `${fileName}.md`),
      videoDoc: join(subjectDir, '单课笔记', `${fileName}.docx`),
      manualMd: join(subjectDir, '学习手册.md'),
      manualDoc: join(subjectDir, '学习手册.docx'),
      overviewMd: join(this.outputDir, '课程总览.md'),
      overviewDoc: join(this.outputDir, '课程总览.docx'),
    }
  }

  assertConverter() {
    if (!this.pythonPath) throw new Error('找不到带 python-docx 的 Python，无法生成 Word')
  }

  writeDocument(mdPath, docxPath, markdown) {
    this.assertConverter()
    atomicWriteFile(mdPath, markdown)
    convertMarkdownWithPython(this.pythonPath, this.converterPath, markdown, docxPath)
  }

  renderVideo(record) {
    const paths = this.pathsFor(record)
    this.writeDocument(paths.videoMd, paths.videoDoc, buildVideoMarkdown(record))
    return {
      videoMd: paths.videoMd,
      videoDoc: paths.videoDoc,
      manualMd: paths.manualMd,
      manualDoc: paths.manualDoc,
      overviewMd: paths.overviewMd,
      overviewDoc: paths.overviewDoc,
    }
  }

  renderSubject(subject, records) {
    const paths = this.pathsFor({ ...records[0], subjectName: subject.name })
    this.writeDocument(paths.manualMd, paths.manualDoc, buildSubjectMarkdown(subject, records))
    return paths.manualDoc
  }

  renderOverview(subjects, records) {
    const paths = this.pathsFor(records[0] || { subjectName: '未分类', bvid: 'unused', page: 1, baseTitle: 'unused', title: 'unused' })
    this.writeDocument(paths.overviewMd, paths.overviewDoc, buildOverviewMarkdown(subjects, records))
    return paths.overviewDoc
  }

  relativePath(file) {
    return relative(this.outputDir, file).replaceAll('\\', '/')
  }
}
