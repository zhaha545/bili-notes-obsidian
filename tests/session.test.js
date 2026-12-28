import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDeliveryPrompt, summarizeDeliveryEvents } from '../lib/session.js'

test('recognizes successful present and memory calls after turn completion', () => {
  const events = [
    { type: 'tool/call', data: { callId: 'c1', name: 'present' } },
    { type: 'tool/result', data: { message: { toolCallId: 'c1', isError: false } } },
    { type: 'tool/call', data: { callId: 'c2', name: 'memory' } },
    { type: 'tool/result', data: { message: { toolCallId: 'c2', isError: false } } },
    { type: 'turn/end', data: { turn: 1 } },
  ]
  assert.deepEqual(summarizeDeliveryEvents(events), { present: true, memory: true })
  assert.equal(summarizeDeliveryEvents(events.slice(0, 4)), null)
  assert.deepEqual(summarizeDeliveryEvents(events.map((e) => e.type === 'tool/result' ? { ...e, data: { message: { ...e.data.message, isError: true } } } : e)), { present: false, memory: false })
})

test('delivery prompt carries absolute paths and explicit tool instructions', () => {
  const record = {
    key: 'BV1xx411c7mD:P1', bvid: 'BV1xx411c7mD', page: 1, title: '课程', subjectName: '机器学习',
    evidence: { transcript: { available: false } }, summary: { oneLiner: '总结', evidenceCaveats: ['缺口'] },
  }
  const prompt = buildDeliveryPrompt({
    record,
    docPaths: { videoDoc: '/tmp/a.docx', manualDoc: '/tmp/b.docx' },
    relativePath: (p) => p.replace('/tmp/', ''),
  })
  assert.match(prompt, /"\/tmp\/a\.docx"/)
  assert.match(prompt, /"\/tmp\/b\.docx"/)
  assert.match(prompt, /调用 present/)
  assert.match(prompt, /调用 memory/)
  assert.match(prompt, /不要重新生成/)
})
