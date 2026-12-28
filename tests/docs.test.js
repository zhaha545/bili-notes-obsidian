import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DocsStore, buildVideoMarkdown, buildSubjectMarkdown, buildOverviewMarkdown, findPython } from '../lib/docs.js'
import { makeRecord } from './fixtures.js'

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'course-docs-'))
  try { return fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

function docxText(python, file) {
  const script = 'import zipfile,sys; print(zipfile.ZipFile(sys.argv[1]).read("word/document.xml").decode("utf-8"))'
  const result = spawnSync(python, ['-c', script, file], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}

test('marks missing transcript explicitly in markdown', () => {
  const record = makeRecord({
    evidence: { transcript: { available: false, segments: 0, chars: 0, language: '' } },
    summary: { oneLiner: '基于简介与讨论的课程线索。', knowledge: [{ topic: '主题', evidence: 'description', points: ['简介提到'] }] },
  })
  const md = buildVideoMarkdown(record)
  assert.match(md, /主题线索（未取得讲授正文）/)
  assert.match(md, /未取得公开可用字幕/)
  assert.doesNotMatch(md, /核心知识点/)
})

test('renders subject handbook and global overview without duplicates', () => {
  const a = makeRecord()
  const b = makeRecord({ key: 'BV1yy411c7mD:P1', bvid: 'BV1yy411c7mD', title: '反向传播', processedAt: 1700000001000 })
  const handbook = buildSubjectMarkdown({ key: '机器学习', name: '机器学习' }, [a, b])
  assert.match(handbook, /# 机器学习 学习手册/)
  assert.equal((handbook.match(/## 机器学习入门：梯度下降/g) || []).length, 1)
  assert.match(handbook, /反向传播/)
  const overview = buildOverviewMarkdown([{ key: '机器学习', name: '机器学习' }], [a, b])
  assert.match(overview, /课程知识地图/)
  assert.match(overview, /学科与课程/)
})

test('writes valid Word documents for video, handbook and overview', { skip: !findPython() }, () => withTemp((dir) => {
  const python = findPython()
  const docs = new DocsStore({ outputDir: dir, pythonPath: python })
  const record = makeRecord()
  const paths = docs.renderVideo(record)
  docs.saveRecord(record)
  docs.renderSubject({ key: '机器学习', name: '机器学习' }, [docs.loadRecord(record.key)])
  docs.renderOverview([{ key: '机器学习', name: '机器学习' }], docs.listRecords())
  for (const file of [paths.videoDoc, paths.manualDoc, paths.overviewDoc]) {
    assert.ok(statSync(file).size > 2000)
    assert.equal(readFileSync(file).subarray(0, 2).toString(), 'PK')
  }
  assert.match(docxText(python, paths.videoDoc), /梯度下降/)
  assert.match(docxText(python, paths.manualDoc), /学习手册/)
  assert.match(docxText(python, paths.overviewDoc), /课程知识地图/)
}))
