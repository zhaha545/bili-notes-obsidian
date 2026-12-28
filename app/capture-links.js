import { parseBiliUrl } from '../lib/bili-url.js'

const FULL_VIDEO = /https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\/BV[0-9A-Za-z]{10}(?:\/?\?[^\s"'<>]*)?/i
const SHORT_LINK = /https?:\/\/b23\.tv\/[A-Za-z0-9_-]+/i

function trimTrailingPunctuation(value) {
  return String(value || '').replace(/[),，。；;\]】）]+$/u, '')
}

/**
 * Find a Bilibili video reference inside shared text without storing unrelated clipboard content.
 */
export function extractCapturedReference(text) {
  const source = String(text || '')
  const full = source.match(FULL_VIDEO)
  if (full) {
    const parsed = parseBiliUrl(trimTrailingPunctuation(full[0]))
    if (parsed) return parsed
  }
  const short = source.match(SHORT_LINK)
  if (short) return { shortUrl: short[0] }
  return null
}

export async function resolveCapturedLink(text, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const timeoutMs = options.timeoutMs || 7000
  const reference = extractCapturedReference(text)
  if (!reference) return null
  if (reference.key) return reference
  const response = await fetchImpl(reference.shortUrl, {
    method: 'GET',
    redirect: 'follow',
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/124 Safari/537.36' },
    signal: AbortSignal.timeout(timeoutMs),
  })
  const fromFinalUrl = parseBiliUrl(response?.url || '')
  if (fromFinalUrl) return fromFinalUrl
  let body = ''
  try { body = await response.text() } catch { /* optional */ }
  return extractCapturedReference(body)
}
