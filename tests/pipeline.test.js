import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseBiliUrl } from '../lib/bili-url.js'
import { writeAppControl } from '../lib/app-control.js'
import { DocsStore, findPython } from '../lib/docs.js'
import { createPipeline } from '../lib/pipeline.js'
import { StateStore } from '../lib/state.js'
import { buildDeliveryPrompt, deliveryRequestId } from '../lib/session.js'

async function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'course-pipeline-'))
  try { return await fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

function urlFor(bvid, page = 1) {
  return `https://www.bilibili.com/video/${bvid}/?p=${page}`
}

function observedFor(bvid, page = 1) {
  const video = parseBiliUrl(urlFor(bvid, page))
  return { frontmost: { bundleId: 'com.google.Chrome' }, browser: 'Google Chrome', title: `前台标题 ${bvid}`, url: video.canonicalUrl, video, reason: 'video' }
}

function createHarness(dir, options = {}) {
  const config = {
    enabled: true, pollIntervalMs: 10000, stablePolls: 2, outputDir: dir, sessionCwd: dir,
    autoCreateSession: true, provider: null, model: null, maxTokens: 2000, fetchContent: true,
    maxTranscriptChars: 120000, maxDanmaku: 50, maxComments: 10, maxRetry: 3,
    ...options,
  }
  const state = new StateStore(join(dir, '.state'))
  const docs = new DocsStore({ outputDir: dir, pythonPath: findPython() })
  let current = null
  const observer = {
    supported: true,
    async observe() { return current || { frontmost: null, browser: null, title: '', url: '', video: null, reason: 'not-supported-browser' } },
    set(value) { current = value },
  }
  const counters = { classify: 0, summarize: 0, fetch: 0, created: 0, prompts: 0 }
  const requested = []
  const bili = {
    async fetchVideoData({ bvid, page }) {
      counters.fetch++
      if (bvid === 'BV4040404040') throw new Error('B 站接口 HTTP 412')
      const subject = bvid === 'BV3333333333' ? '深度学习' : '机器学习'
      const hasTranscript = bvid !== 'BV3333333333'
      return {
        bvid, aid: 99, cid: 123, page, url: urlFor(bvid, page),
        title: `课程 ${bvid}`, baseTitle: `课程 ${bvid}`, partTitle: '', owner: '老师',
        duration: 600, tags: [subject], description: '讲解核心概念与学习方法。',
        transcript: { available: hasTranscript, segments: hasTranscript ? [{ from: 0, to: 10, text: '核心概念讲解' }] : [], language: 'zh-CN' },
        danmaku: [{ time: 1, text: '例子清楚' }], danmakuTotal: 1, danmakuAvailable: true,
        comments: ['请问怎么练习'], commentsAvailable: true, warnings: [], stats: {},
      }
    },
    async searchTitle(title) { return { bvid: 'BV1111111111', title } },
  }
  const llm = {
    async classify({ title, existingSubjects }) {
      counters.classify++
      const subject = title.includes('BV3333333333') ? '深度学习' : '机器学习'
      assert.ok(Array.isArray(existingSubjects))
      return { isCourse: true, subject, keywords: ['概念'] }
    },
    async summarize({ data, subject }) {
      counters.summarize++
      return {
        oneLiner: `${subject}课程总结：${data.title}`,
        knowledge: [{ topic: subject, evidence: data.transcript.available ? 'transcript' : 'description', points: ['要点一', '要点二'] }],
        terms: [], discussion: ['观众讨论'], openQuestions: [], reviewQuestions: ['如何复习'],
        evidenceCaveats: data.transcript.available ? [] : ['未取得本视频公开字幕，不能把本笔记视为完整课堂内容。'],
      }
    },
  }
  const delivery = {
    available: () => true,
    memoryAvailable: () => true,
    async deliver({ record, docPaths, onSessionCreated }) {
      const requestId = deliveryRequestId(record.key)
      let sessionId = record.delivery?.sessionId
      if (!sessionId) {
        sessionId = `session-${++counters.created}`
      }
      await onSessionCreated({ sessionId, requestId })
      counters.prompts++
      requested.push({ key: record.key, sessionId, requestId, prompt: buildDeliveryPrompt({ record, docPaths, relativePath: (p) => docs.relativePath(p) }) })
      if (options.failFirstDelivery && counters.prompts === 1) throw new Error('session controller down')
      return { sessionId, requestId, verification: Promise.resolve({ present: true, memory: true }) }
    },
  }
  const pipeline = createPipeline({
    ctx: {}, config, state, docs, observer, bili, llm, delivery,
    logger: { error() {} }, onEvent: options.onEvent,
  })
  return { pipeline, state, docs, observer, bili, llm, counters, requested, config }
}

const settle = async () => { await new Promise((resolve) => setImmediate(resolve)); await new Promise((resolve) => setImmediate(resolve)) }

test('stable polling generates once, then stays silent for the same video', { skip: !findPython() }, async () => withTemp(async (dir) => {
  const h = createHarness(dir)
  try {
    h.observer.set(observedFor('BV1111111111'))
    const first = await h.pipeline.tick()
    assert.equal(first.outcome, 'observing')
    assert.equal(h.counters.fetch, 0)
    const second = await h.pipeline.tick()
    assert.equal(second.outcome, 'accepted')
    await settle()
    assert.equal(h.docs.listRecords().length, 1)
    assert.equal(h.requested.length, 1)
    assert.equal(h.state.getVideo(second.key).delivery.status, 'verified')
    assert.match(h.requested[0].prompt, /present/)
    assert.match(h.requested[0].prompt, /memory/)
    const third = await h.pipeline.tick()
    assert.equal(third.outcome, 'skipped')
    assert.equal(h.requested.length, 1)
    assert.equal(h.counters.fetch, 1)
  } finally { h.pipeline.dispose() }
}))

test('updates the same subject manual and creates a new one for a new subject', { skip: !findPython() }, async () => withTemp(async (dir) => {
  const h = createHarness(dir)
  try {
    const a = await h.pipeline.manualScan({ url: urlFor('BV1111111111') })
    const b = await h.pipeline.manualScan({ url: urlFor('BV2222222222') })
    await settle()
    assert.equal(a.outcome, 'accepted')
    assert.equal(b.outcome, 'accepted')
    assert.equal(h.state.subjectList().length, 1)
    assert.equal(a.paths.manualDoc, b.paths.manualDoc)
    assert.notEqual(a.paths.videoDoc, b.paths.videoDoc)
    const manual = readText(a.paths.manualDoc)
    assert.equal(manual.split('## 课程 BV1111111111').length - 1, 1)
    assert.match(manual, /课程 BV2222222222/)
    const c = await h.pipeline.manualScan({ url: urlFor('BV3333333333') })
    await settle()
    assert.equal(c.outcome, 'accepted')
    assert.equal(h.state.subjectList().length, 2)
    assert.notEqual(c.paths.manualDoc, a.paths.manualDoc)
    assert.match(readText(c.paths.videoDoc), /未取得公开可用字幕/)
    assert.match(c.paths.videoDoc, /BV3333333333/)
  } finally { h.pipeline.dispose() }
}))

function readText(file) {
  // Read the generated markdown source beside the docx, which preserves full text.
  const md = file.replace(/\.docx$/, '.md')
  return existsSync(md) ? readFileSync(md, 'utf8') : ''
}

test('ignores non-course content and failed metadata without creating documents or sessions', async () => withTemp(async (dir) => {
  const h = createHarness(dir)
  try {
    h.llm.classify = async () => ({ isCourse: false })
    const ignored = await h.pipeline.manualScan({ url: urlFor('BV5555555555') })
    assert.equal(ignored.outcome, 'ignored')
    assert.equal(h.docs.listRecords().length, 0)
    assert.equal(h.requested.length, 0)
    const failed = await h.pipeline.manualScan({ url: urlFor('BV4040404040') })
    assert.equal(failed.outcome, 'failed')
    assert.equal(h.state.getVideo('BV4040404040:P1').status, 'failed')
    assert.equal(h.docs.listRecords().length, 0)
    assert.equal(h.requested.length, 0)
  } finally { h.pipeline.dispose() }
}))

test('retries a failed delivery in the same session without regenerating the note', { skip: !findPython() }, async () => withTemp(async (dir) => {
  const h = createHarness(dir, { failFirstDelivery: true })
  try {
    const first = await h.pipeline.manualScan({ url: urlFor('BV1111111111') })
    assert.equal(first.outcome, 'generated-delivery-failed')
    assert.equal(h.counters.created, 1)
    assert.equal(h.counters.summarize, 1)
    const retry = await h.pipeline.manualScan({ url: urlFor('BV1111111111') })
    await settle()
    assert.equal(retry.outcome, 'accepted')
    assert.equal(h.counters.created, 1)
    assert.equal(h.counters.summarize, 1)
    assert.equal(h.requested[0].sessionId, h.requested[1].sessionId)
    assert.equal(h.requested[0].requestId, h.requested[1].requestId)
  } finally { h.pipeline.dispose() }
}))

test('rebuilds missing Word from canonical record without calling the LLM again', { skip: !findPython() }, async () => withTemp(async (dir) => {
    const h = createHarness(dir)
    try {
      const first = await h.pipeline.manualScan({ url: urlFor('BV1111111111') })
      await settle()
      const llmCalls = h.counters.summarize
      rmSync(first.paths.videoDoc, { force: true })
      h.state.patchVideo(first.key, { status: 'pending' })
      const rebuilt = await h.pipeline.manualScan({ url: urlFor('BV1111111111') })
      assert.equal(rebuilt.outcome, 'skipped')
      assert.equal(h.counters.summarize, llmCalls)
      assert.ok(existsSync(first.paths.videoDoc))
      assert.equal(h.requested.length, 1)
    } finally { h.pipeline.dispose() }
}))

test('defers timer polling while an active standalone app heartbeat exists', async () => withTemp(async (dir) => {
  const h = createHarness(dir)
  try {
    h.observer.set(observedFor('BV1111111111'))
    writeAppControl(h.state.stateDir, { appActive: true, heartbeatAt: Date.now() })
    const result = await h.pipeline.tick()
    assert.equal(result.outcome, 'delegated')
    assert.equal(h.counters.fetch, 0)
    writeAppControl(h.state.stateDir, { appActive: false, heartbeatAt: Date.now() })
    const next = await h.pipeline.tick()
    assert.equal(next.outcome, 'observing')
  } finally { h.pipeline.dispose() }
}))

test('emits observable stages from fetch through Word generation', { skip: !findPython() }, async () => withTemp(async (dir) => {
  const events = []
  const h = createHarness(dir, { onEvent: (event) => events.push(event), autoCreateSession: false })
  try {
    const result = await h.pipeline.manualScan({ url: urlFor('BV1111111111') })
    assert.equal(result.outcome, 'delivery-disabled')
    const stages = events.map((event) => event.stage)
    for (const stage of ['fetch', 'classify', 'summarize', 'render', 'done']) assert.ok(stages.includes(stage), `missing ${stage}`)
    assert.ok(events.find((event) => event.stage === 'summarize').subject)
  } finally { h.pipeline.dispose() }
}))
