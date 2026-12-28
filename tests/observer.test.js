import test from 'node:test'
import assert from 'node:assert/strict'
import { createObserver, MAC_BROWSERS } from '../lib/observer.js'

test('queries frontmost Chrome tab and identifies a Bili video', async () => {
  const observer = createObserver({
    platform: 'darwin',
    frontmost: async () => ({ bundleId: 'com.google.Chrome', name: 'Google Chrome' }),
    browserTab: async (appName) => {
      assert.equal(appName, MAC_BROWSERS['com.google.Chrome'])
      return { title: '机器学习入门 - 哔哩哔哩', url: 'https://www.bilibili.com/video/BV1xx411c7mD/?p=2' }
    },
  })
  const result = await observer.observe()
  assert.equal(result.reason, 'video')
  assert.equal(result.video.key, 'BV1xx411c7mD:P2')
})

test('stays silent for other apps and non-video pages', async () => {
  const notBrowser = createObserver({
    platform: 'darwin',
    frontmost: async () => ({ bundleId: 'com.apple.Terminal', name: 'Terminal' }),
    browserTab: async () => { throw new Error('must not be called') },
  })
  assert.equal((await notBrowser.observe()).reason, 'not-supported-browser')
  const home = createObserver({
    platform: 'darwin',
    frontmost: async () => ({ bundleId: 'com.apple.Safari', name: 'Safari' }),
    browserTab: async () => ({ title: '哔哩哔哩', url: 'https://www.bilibili.com/' }),
  })
  assert.equal((await home.observe()).reason, 'not-bili-video')
})

test('reports permission errors explicitly', async () => {
  const observer = createObserver({
    platform: 'darwin',
    frontmost: async () => ({ bundleId: 'com.google.Chrome', name: 'Google Chrome' }),
    browserTab: async () => { throw new Error('Not authorized to send Apple events (-1743)') },
  })
  const result = await observer.observe()
  assert.equal(result.reason, 'permission')
  assert.equal(result.video, null)
})
