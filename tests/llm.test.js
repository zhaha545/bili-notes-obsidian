import test from 'node:test'
import assert from 'node:assert/strict'
import { createLlmClient, parseJsonLoose, validateSummary, formatTranscriptLines } from '../lib/llm.js'

function fakeCtx(replies) {
  const calls = []
  return {
    calls,
    get: () => ({ currentSelection: () => ({ provider: 'deepseek', model: 'test-model' }) }),
    llm: {
      async *stream(input) {
        calls.push(input)
        const next = replies.shift()
        if (next === undefined) throw new Error('no canned reply')
        yield { type: 'text-delta', text: next }
      },
    },
  }
}

const DATA = {
  title: '机器学习入门',
  description: '讲解梯度下降和学习率选择方法。',
  tags: ['机器学习'],
  transcript: { available: false, segments: [], language: '' },
  danmaku: [{ time: 1, text: '例子很清楚' }],
  danmakuAvailable: true,
  danmakuTotal: 1,
  comments: ['学习率怎么调？'],
  commentsAvailable: true,
  warnings: [],
}

test('parses fenced and lightly malformed JSON', () => {
  assert.deepEqual(parseJsonLoose('```json\n{"a":1,}\n```'), { a: 1 })
  assert.deepEqual(parseJsonLoose('前缀 {"a": "1"} 后缀'), { a: '1' })
  assert.throws(() => validateSummary({ oneLiner: 'x', knowledge: [] }), /知识要点/)
})

test('classifies into an exact existing subject', async () => {
  const ctx = fakeCtx([JSON.stringify({ isCourse: true, subject: '机器学习', keywords: ['梯度下降'] })])
  const llm = createLlmClient(ctx, { maxTokens: 1000, provider: null, model: null })
  const result = await llm.classify({ title: DATA.title, tags: DATA.tags, description: DATA.description, existingSubjects: ['机器学习'] })
  assert.equal(result.subject, '机器学习')
  assert.match(ctx.calls[0].system, /不可信/)
})

test('summarizes without transcript and records evidence caveats', async () => {
  const reply = {
    oneLiner: '围绕梯度下降和学习率的课程线索。',
    knowledge: [{ topic: '梯度下降', evidence: 'description', points: ['简介提到该方法'] }],
    terms: [],
    discussion: ['观众认为例子清楚'],
    openQuestions: ['学习率如何选'],
    reviewQuestions: ['什么是学习率'],
    evidenceCaveats: ['评论不能证明讲解内容'],
  }
  const ctx = fakeCtx([JSON.stringify(reply)])
  const llm = createLlmClient(ctx, { maxTokens: 2000, maxTranscriptChars: 10000, provider: null, model: null })
  const result = await llm.summarize({ data: DATA, subject: '机器学习' })
  assert.equal(result.knowledge[0].evidence, 'description')
  assert.ok(result.evidenceCaveats.some((item) => item.includes('未取得本视频公开字幕')))
  assert.match(ctx.calls[0].system, /不可信网页/)
})

test('chunks a long transcript before final synthesis', async () => {
  const segments = Array.from({ length: 12 }, (_, i) => ({ from: i * 10, to: i * 10 + 9, text: `第${i}段讲授了某个重要概念与限定条件` }))
  const data = { ...DATA, transcript: { available: true, segments, language: 'zh-CN' } }
  const replies = [
    ...Array.from({ length: 8 }, (_, i) => JSON.stringify({ facts: [`第${i}组摘录`], examples: [], openPoints: [] })),
    JSON.stringify({
      oneLiner: '完整课程总结',
      knowledge: [{ topic: '核心概念', evidence: 'transcript', points: ['来自字幕'] }],
      terms: [], discussion: [], openQuestions: [], reviewQuestions: ['如何应用'],
      evidenceCaveats: [],
    }),
  ]
  const ctx = fakeCtx(replies)
  const llm = createLlmClient(ctx, { maxTokens: 2000, maxTranscriptChars: 40, provider: null, model: null })
  const result = await llm.summarize({ data, subject: '机器学习' })
  assert.equal(result.knowledge[0].evidence, 'transcript')
  assert.ok(ctx.calls.length >= 3)
  assert.ok(ctx.calls.at(-1).messages[0].content[0].text.includes('transcriptDigest') || ctx.calls.at(-1).messages[0].content[0].text.includes('第0组摘录'))
  assert.match(formatTranscriptLines(segments), /\[00:10\]/)
})
