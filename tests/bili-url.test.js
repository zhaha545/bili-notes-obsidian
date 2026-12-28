import test from 'node:test'
import assert from 'node:assert/strict'
import { parseBiliUrl } from '../lib/bili-url.js'

test('accepts canonical Bilibili video URL and page', () => {
  const parsed = parseBiliUrl('https://www.bilibili.com/video/BV1xx411c7mD/?p=3&spm_id_from=333')
  assert.equal(parsed.bvid, 'BV1xx411c7mD')
  assert.equal(parsed.page, 3)
  assert.equal(parsed.key, 'BV1xx411c7mD:P3')
  assert.equal(parsed.canonicalUrl, 'https://www.bilibili.com/video/BV1xx411c7mD/?p=3')
})

test('defaults to page 1 and rejects non-video pages', () => {
  assert.equal(parseBiliUrl('https://m.bilibili.com/video/BV1xx411c7mD').page, 1)
  assert.equal(parseBiliUrl('https://www.bilibili.com/'), null)
  assert.equal(parseBiliUrl('https://live.bilibili.com/1'), null)
  assert.equal(parseBiliUrl('https://b23.tv/abc123'), null)
  assert.equal(parseBiliUrl('https://example.com/video/BV1xx411c7mD'), null)
  assert.equal(parseBiliUrl('javascript:alert(1)'), null)
})
