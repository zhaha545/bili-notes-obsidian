import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StateStore, subjectKey, sanitizeName, safeFilePart } from '../lib/state.js'

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'course-state-'))
  try { return fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('normalizes subjects and sanitizes filenames', () => {
  assert.equal(subjectKey('Python 编程'), subjectKey('python编程'))
  assert.equal(subjectKey('机器学习（入门）'), subjectKey('机器学习-入门'))
  assert.equal(safeFilePart('../../etc/passwd'), '.._.._etc_passwd')
  assert.equal(sanitizeName('a/b:c'), 'a_b_c')
})

test('recovers interrupted processing on reload', () => withTemp((dir) => {
  const first = new StateStore(dir)
  const video = first.ensureVideo({ key: 'BV1:P1', bvid: 'BV1', page: 1, canonicalUrl: '' })
  first.patchVideo(video.key, { status: 'processing', processAttempts: 1 })
  const second = new StateStore(dir)
  assert.equal(second.getVideo('BV1:P1').status, 'pending')
  assert.equal(second.getVideo('BV1:P1').nextRetryAt, 0)
}))

test('keeps one canonical subject and links videos', () => withTemp((dir) => {
  const store = new StateStore(dir)
  const subject = store.ensureSubject('Python 编程')
  store.ensureSubject('python编程')
  store.linkVideoToSubject(subject, 'BV1:P1')
  assert.equal(Object.keys(store.data.subjects).length, 1)
  assert.deepEqual(store.data.subjects[subject.key].videos, ['BV1:P1'])
}))
