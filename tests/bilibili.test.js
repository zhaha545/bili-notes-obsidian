import test from 'node:test'
import assert from 'node:assert/strict'
import { BilibiliClient, parseDanmakuXml, stripTags } from '../lib/bilibili.js'

function reply(data) {
  const text = typeof data === 'string' ? data : JSON.stringify(data)
  return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) }
}

test('parses and samples danmaku while filtering noise', () => {
  const xml = `<i><d p="12.5,1,25,16777215,1,0,abc,1">梯度下降很好用</d>
    <d p="3,1,25,1,1,0,def,2">梯度下降很好用</d>
    <d p="5,1,25,1,1,0,ghi,3">aaaaaaaaaaaa</d>
    <d p="9,1,25,1,1,0,jkl,4">学习率怎么选</d></i>`
  const parsed = parseDanmakuXml(xml, 10)
  assert.equal(parsed.items.length, 2)
  assert.deepEqual(parsed.items.map((x) => x.text), ['学习率怎么选', '梯度下降很好用'])
  assert.equal(parseDanmakuXml(xml, 1).items.length, 1)
  assert.equal(stripTags('<em>机器学习</em> &amp; 入门'), '机器学习 & 入门')
})

test('fetches exact page metadata, subtitles, danmaku and comments', async () => {
  const calls = []
  const fetch = async (url) => {
    calls.push(url)
    if (url.includes('/finger/spi')) return reply({ data: { b_3: 'cookie' } })
    if (url.includes('/web-interface/view?')) {
      return reply({ code: 0, data: {
        aid: 42, cid: 101, title: '机器学习入门', desc: '讲解梯度下降和学习率。', owner: { name: '老师' },
        stat: { danmaku: 20, reply: 5, favorite: 9 }, duration: 600, pubdate: 1700000000,
        pages: [{ page: 1, cid: 101, part: '第一讲', duration: 600 }, { page: 2, cid: 202, part: '第二讲', duration: 500 }],
      } })
    }
    if (url.includes('/view/detail')) return reply({ code: 0, data: { Tags: [{ tag_name: '机器学习' }, { tag_name: '梯度下降' }] } })
    if (url.includes('/player/v2')) return reply({ code: 0, data: { subtitle: { subtitles: [{ lan: 'zh-CN', subtitle_url: '//example.test/sub.json' }] } } })
    if (url === 'https://example.test/sub.json') return reply({ body: [{ from: 0, to: 2, content: '梯度下降是优化方法' }] })
    if (url.includes('comment.bilibili.com')) return reply('<i><d p="4,1,25,1,1,0,a,1">学习率怎么选</d></i>')
    if (url.includes('/x/v2/reply')) return reply({ code: 0, data: { replies: [{ content: { message: '例子很清楚' } }] } })
    throw new Error('unexpected URL ' + url)
  }
  const client = new BilibiliClient({ fetch, retries: 0, retryDelayMs: 0 })
  const data = await client.fetchVideoData({ bvid: 'BV1xx411c7mD', page: 2 }, { fetchContent: true, maxDanmaku: 10, maxComments: 10 })
  assert.equal(data.cid, 202)
  assert.equal(data.title, '机器学习入门｜第二讲')
  assert.equal(data.tags[0], '机器学习')
  assert.equal(data.transcript.segments[0].text, '梯度下降是优化方法')
  assert.equal(data.danmaku[0].text, '学习率怎么选')
  assert.equal(data.comments[0], '例子很清楚')
  assert.equal(data.stats.danmaku, 20)
  assert.ok(calls.some((url) => url.includes('cid=202')))
})

test('missing metadata is a hard failure, not a title-only summary', async () => {
  const client = new BilibiliClient({
    fetch: async () => ({ ok: false, status: 412, text: async () => '' }),
    retries: 0, retryDelayMs: 0,
  })
  await assert.rejects(() => client.view('BV1xx411c7mD'), /412/)
})
