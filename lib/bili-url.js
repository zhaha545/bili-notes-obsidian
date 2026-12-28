const BV_RE = /(BV[0-9A-Za-z]{10})/

/**
 * Return a stable identity only for a real Bilibili video page.
 * Fuzzy title matching is deliberately excluded from live observation.
 */
export function parseBiliUrl(input) {
  if (typeof input !== 'string') return null
  let url
  try { url = new URL(input.trim()) } catch { return null }
  if (!['https:', 'http:'].includes(url.protocol)) return null
  const host = url.hostname.toLowerCase()
  const biliHost = host === 'bilibili.com' || host.endsWith('.bilibili.com')
  if (!biliHost) return null
  const match = url.pathname.match(/^\/video\/(BV[0-9A-Za-z]{10})(?:\/|$)/)
  if (!match || !BV_RE.test(match[1])) return null
  const bvid = match[1]
  const rawPage = Number.parseInt(url.searchParams.get('p') || '1', 10)
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1
  return {
    bvid,
    page,
    key: `${bvid}:P${page}`,
    canonicalUrl: `https://www.bilibili.com/video/${bvid}/?p=${page}`,
  }
}

export function isBiliVideoUrl(input) {
  return parseBiliUrl(input) !== null
}
