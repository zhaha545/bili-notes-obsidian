const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function decodeEntities(text) {
  return String(text || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCodePoint(Number.parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number.parseInt(n, 10)))
}

export function stripTags(text) {
  return decodeEntities(String(text || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
}

function normalizeTitle(text) {
  return String(text || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
}

function bigramSimilarity(a, b) {
  const na = normalizeTitle(a)
  const nb = normalizeTitle(b)
  if (!na || !nb) return 0
  if (na.includes(nb) || nb.includes(na)) return 1
  const grams = (s) => {
    const set = new Set()
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2))
    return set
  }
  const A = grams(na)
  const B = grams(nb)
  if (!A.size || !B.size) return 0
  let common = 0
  for (const g of A) if (B.has(g)) common++
  return (2 * common) / (A.size + B.size)
}

export function parseDanmakuXml(xml, max = 180) {
  const items = []
  const re = /<d\b[^>]*\bp="([^"]+)"[^>]*>([\s\S]*?)<\/d>/g
  let match
  while ((match = re.exec(String(xml || ''))) !== null) {
    const attrs = match[1].split(',')
    const time = Number.parseFloat(attrs[0])
    const text = decodeEntities(match[2]).replace(/\s+/g, ' ').trim()
    if (!Number.isFinite(time) || text.length < 2 || text.length > 120) continue
    if (text.startsWith('[') && text.endsWith(']')) continue
    if (/(.)\1{8,}/u.test(text)) continue
    items.push({ time, text })
  }
  const unique = []
  const seen = new Set()
  for (const item of items) {
    const k = item.text.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    unique.push(item)
  }
  unique.sort((a, b) => a.time - b.time)
  if (unique.length <= max) return { items: unique, total: items.length }
  const sampled = []
  const step = unique.length / max
  for (let i = 0; i < max; i++) sampled.push(unique[Math.floor(i * step)])
  return { items: sampled, total: items.length }
}

function cleanSubtitleBody(body) {
  if (!Array.isArray(body)) return []
  return body
    .map((segment) => ({
      from: Number(segment?.from) || 0,
      to: Number(segment?.to) || 0,
      text: String(segment?.content || '').replace(/\s+/g, ' ').trim(),
    }))
    .filter((segment) => segment.text)
}

export class BilibiliClient {
  constructor(options = {}) {
    this.fetch = options.fetch || globalThis.fetch
    this.timeoutMs = options.timeoutMs || 12000
    this.retries = options.retries ?? 2
    this.retryDelayMs = options.retryDelayMs ?? 900
    this.buvid3 = ''
  }

  async request(url, { json = true } = {}) {
    let lastError
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), this.timeoutMs)
      try {
        if (!this.buvid3) {
          try {
            const cookieResponse = await this.fetch('https://api.bilibili.com/x/frontend/finger/spi', {
              headers: { 'User-Agent': USER_AGENT, Referer: 'https://www.bilibili.com/' },
              signal: AbortSignal.timeout(Math.min(this.timeoutMs, 5000)),
            })
            const cookieJson = await cookieResponse.json()
            this.buvid3 = String(cookieJson?.data?.b_3 || '')
          } catch { /* optional anti-bot cookie */ }
        }
        const response = await this.fetch(url, {
          headers: {
            'User-Agent': USER_AGENT,
            Referer: 'https://www.bilibili.com/',
            Accept: json ? 'application/json, text/plain, */*' : '*/*',
            ...(this.buvid3 ? { Cookie: `buvid3=${this.buvid3}` } : {}),
          },
          signal: controller.signal,
        })
        if (!response.ok) throw new Error(`B 站接口 HTTP ${response.status}`)
        const text = await response.text()
        if (!json) return text
        try {
          return JSON.parse(text)
        } catch {
          throw new Error('B 站接口返回的不是 JSON')
        }
      } catch (error) {
        lastError = error
        if (attempt < this.retries) await sleep(this.retryDelayMs * (attempt + 1))
      } finally {
        clearTimeout(timer)
      }
    }
    throw lastError || new Error('B 站接口请求失败')
  }

  async view(bvid) {
    const response = await this.request(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`)
    if (response?.code !== 0 || !response?.data) {
      throw new Error(`无法读取视频信息（code ${response?.code ?? 'unknown'}）：${response?.message || ''}`)
    }
    return response.data
  }

  async tags(bvid, cid) {
    try {
      const response = await this.request(`https://api.bilibili.com/x/web-interface/view/detail?bvid=${encodeURIComponent(bvid)}`)
      const listed = response?.data?.Tags ?? response?.data?.tags ?? []
      const names = listed.map((tag) => stripTags(tag?.tag_name || tag?.name || '')).filter(Boolean)
      if (names.length) return names
    } catch { /* try the lighter endpoint below */ }
    try {
      const response = await this.request(`https://api.bilibili.com/x/tag/archive/tags?bvid=${encodeURIComponent(bvid)}&cid=${cid || ''}`)
      return (response?.data || []).map((tag) => stripTags(tag?.tag_name || '')).filter(Boolean)
    } catch {
      return []
    }
  }

  async searchTitle(title) {
    const response = await this.request('https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=' + encodeURIComponent(title))
    if (response?.code !== 0) throw new Error(`B 站搜索失败（code ${response?.code ?? 'unknown'}）`)
    const candidates = (response?.data?.result || [])
      .filter((item) => item?.bvid)
      .map((item) => ({ bvid: item.bvid, title: stripTags(item.title) }))
    candidates.sort((a, b) => bigramSimilarity(title, b.title) - bigramSimilarity(title, a.title))
    if (!candidates.length || bigramSimilarity(title, candidates[0].title) < 0.5) {
      throw new Error('B 站搜索没有找到标题足够接近的视频，请改用手动 URL')
    }
    return candidates[0]
  }

  async subtitles(bvid, cid) {
    const response = await this.request(`https://api.bilibili.com/x/player/v2?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}`)
    const list = response?.data?.subtitle?.subtitles || []
    const score = (item) => {
      const lang = String(item?.lan || '').toLowerCase()
      if (lang === 'zh-cn' || lang === 'zh-hans') return 0
      if (lang.startsWith('ai-') && (lang.includes('zh') || lang === 'ai-zh')) return 1
      if (lang.startsWith('zh')) return 2
      return 3
    }
    const chosen = list.filter((item) => item?.subtitle_url).sort((a, b) => score(a) - score(b))[0]
    if (!chosen) return { segments: [], language: '', available: false }
    let url = String(chosen.subtitle_url)
    if (url.startsWith('//')) url = 'https:' + url
    else if (url.startsWith('http://')) url = 'https://' + url.slice(7)
    const data = await this.request(url)
    return { segments: cleanSubtitleBody(data?.body), language: String(chosen.lan || ''), available: true }
  }

  async danmaku(cid, max) {
    const xml = await this.request(`https://comment.bilibili.com/${encodeURIComponent(cid)}.xml`, { json: false })
    const parsed = parseDanmakuXml(xml, max)
    return { ...parsed, available: true }
  }

  async comments(aid, max) {
    const response = await this.request(`https://api.bilibili.com/x/v2/reply?type=1&oid=${encodeURIComponent(aid)}&sort=2&ps=20&pn=1`)
    if (response?.code !== 0) throw new Error(`评论接口 code ${response?.code ?? 'unknown'}`)
    const list = (response?.data?.replies || [])
      .map((reply) => stripTags(reply?.content?.message || ''))
      .filter((text) => text.length >= 2)
    return { items: [...new Set(list)].slice(0, max), available: true }
  }

  async fetchVideoData({ bvid, page = 1 }, config = { fetchContent: true, maxDanmaku: 180, maxComments: 20 }) {
    const view = await this.view(bvid)
    const pages = Array.isArray(view.pages) ? view.pages : []
    const selected = pages.find((item) => Number(item.page) === Number(page)) || (page === 1 ? pages[0] : null)
    if (!selected?.cid) throw new Error(`视频 ${bvid} 没有第 ${page} 分 P`)
    const cid = selected.cid
    const partTitle = String(selected.part || '').trim()
    const baseTitle = String(view.title || '').trim()
    const title = page > 1 ? (partTitle && partTitle !== baseTitle ? `${baseTitle}｜${partTitle}` : `${baseTitle}（P${page}）`) : baseTitle
    const tags = await this.tags(bvid, cid)
    const warnings = []
    let transcript = { segments: [], language: '', available: false }
    let danmaku = { items: [], total: 0, available: false }
    let comments = { items: [], available: false }
    if (config.fetchContent) {
      try { transcript = await this.subtitles(bvid, cid) } catch (error) { warnings.push(`字幕获取失败：${error.message}`) }
      try { danmaku = await this.danmaku(cid, config.maxDanmaku) } catch (error) { warnings.push(`弹幕获取失败：${error.message}`) }
      try { comments = await this.comments(view.aid, config.maxComments) } catch (error) { warnings.push(`评论获取失败：${error.message}`) }
    }
    return {
      bvid,
      aid: view.aid,
      cid,
      page,
      url: `https://www.bilibili.com/video/${bvid}/?p=${page}`,
      title,
      baseTitle,
      partTitle,
      description: String(view.desc || '').trim(),
      tags,
      owner: String(view.owner?.name || '').trim(),
      duration: Number(selected.duration || view.duration) || 0,
      publishedAt: Number(view.pubdate) || 0,
      stats: view.stat || {},
      transcript,
      danmaku: danmaku.items,
      danmakuTotal: danmaku.total,
      danmakuAvailable: danmaku.available,
      comments: comments.items,
      commentsAvailable: comments.available,
      warnings,
    }
  }
}
