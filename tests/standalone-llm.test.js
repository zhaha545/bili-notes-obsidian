import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyLocally, summarizeLocally } from '../app/standalone-llm.js'

test('local classifier recognises courses and reuses a similar existing subject', () => {
  const result = classifyLocally({
    title: '3小时超快速入门Python | 动画教学',
    tags: ['Python', 'Python入门', '编程'],
    description: 'Python 零基础入门教程',
    existingSubjects: ['Python编程入门'],
  })
  assert.equal(result.isCourse, true)
  assert.equal(result.subject, 'Python编程入门')
  assert.ok(result.keywords.length >= 3)
  assert.equal(classifyLocally({ title: '喵星人纯音乐合集', tags: ['纯音乐'], description: '' }).isCourse, false)
})

test('local summary labels missing transcript clearly', () => {
  const result = summarizeLocally({
    title: '机器学习入门',
    tags: ['机器学习', '梯度下降'],
    description: '讲解梯度下降与学习率。',
    transcript: { segments: [] },
    comments: ['学习率怎么选？'],
    danmaku: [{ text: '例子很清楚' }, { text: '例子很清楚' }],
  }, {})
  assert.match(result.oneLiner, /未取得公开字幕/)
  assert.equal(result.knowledge[0].evidence, 'description')
  assert.ok(result.evidenceCaveats.some((item) => item.includes('未取得')))
  assert.ok(result.discussion.length > 0)
  assert.ok(result.openQuestions.some((item) => item.includes('学习率')))
})

test('local summary extracts themes from transcript', () => {
  const result = summarizeLocally({
    title: '机器学习基础',
    tags: [],
    description: '',
    transcript: {
      segments: [
        { text: '梯度下降沿着负梯度方向更新参数。学习率控制每次更新步长。' },
        { text: '如果学习率过大，梯度下降可能震荡。学习率过小则收敛很慢。' },
        { text: '梯度下降需要计算损失函数对参数的梯度。' },
      ],
    },
    comments: [],
    danmaku: [],
  }, { subject: '机器学习' })
  assert.ok(result.knowledge.length >= 1)
  assert.equal(result.knowledge[0].evidence, 'transcript')
  assert.ok(result.terms.length >= 1)
  assert.equal(result.discussion.length, 0)
})
