import { execFile as nodeExecFile, spawn } from 'node:child_process'
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { writeAppControl } from '../lib/app-control.js'
import { BilibiliClient } from '../lib/bilibili.js'
import { parseBiliUrl } from '../lib/bili-url.js'
import { resolveConfig } from '../lib/config.js'
import { DocsStore, findPython } from '../lib/docs.js'
import { createObserver } from '../lib/observer.js'
import { createPipeline } from '../lib/pipeline.js'
import { StateStore } from '../lib/state.js'
import { APP_ID, AppSettings, DEFAULT_PORT } from './app-settings.js'
import { resolveCapturedLink } from './capture-links.js'
import { StandaloneEngine } from './standalone-llm.js'

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const execFileP = promisify(nodeExecFile)
const PUBLIC_DIR = join(APP_ROOT, 'app', 'public')
const OUTPUT_DIR = process.env.COURSE_NOTES_OUTPUT_DIR
  ? resolve(process.env.COURSE_NOTES_OUTPUT_DIR)
  : join(APP_ROOT, '课程知识地图')
const PORT = Number(process.env.COURSE_NOTES_PORT) || DEFAULT_PORT
const VERSION = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8')).version

const settings = new AppSettings(process.env.COURSE_NOTES_SETTINGS_FILE
  ? resolve(process.env.COURSE_NOTES_SETTINGS_FILE)
  : undefined)
const serverStartedAt = Date.now()
const state = new StateStore(join(OUTPUT_DIR, '.state'))
const pythonPath = findPython()
const docs = new DocsStore({ outputDir: OUTPUT_DIR, pythonPath })
const observer = createObserver()
const bili = new BilibiliClient()
const engine = new StandaloneEngine({
  getConfig: () => settings.effectiveLlmConfig(),
  maxTokens: 4096,
  maxTranscriptChars: 120000,
})
const config = resolveConfig({
  enabled: true,
  pollIntervalMs: Math.max(1000, settings.data.pollIntervalMs * 1000),
  stablePolls: 2,
  outputDir: OUTPUT_DIR,
  sessionCwd: APP_ROOT,
  autoCreateSession: false,
  fetchContent: true,
  maxTranscriptChars: 120000,
  maxDanmaku: 180,
  maxComments: 20,
  maxRetry: 3,
})

let lastPollResult = null
let lastPollAt = 0
let nextPollAt = 0
let pollStartedAt = 0
let polling = false
let pollCount = 0
let timer = null
let broadcastQueued = false
let shuttingDown = false
let lastCapture = null
let lastScan = { at: 0, browsers: [], tabsScanned: 0, errors: [] }
let lastClipboardError = ''
let lastClipboardText = ''
let clipboardBaselineReady = false
let clipboardChecking = false
let clipboardTimer = null
let tabBaselineReady = false
const knownTabKeys = new Set()
const captureInFlight = new Set()

const subscribers = new Set()
const activity = []
const job = {
  active: false,
  stage: 'idle',
  label: '等待新视频',
  progress: 0,
  key: '',
  title: '',
  subject: '',
}

const STAGE_JOB = {
  stable: { active: true, stage: 'observe', label: '发现新视频，稳定确认中', progress: 5 },
  fetch: { active: true, stage: 'fetch', label: '抓取视频简介、字幕、弹幕和评论', progress: 20 },
  classify: { active: true, stage: 'classify', label: '判断课程主题并归类学科', progress: 38 },
  summarize: { active: true, stage: 'summarize', label: '提炼知识结构与讨论焦点', progress: 56 },
  render: { active: true, stage: 'render', label: '生成 Word 笔记与学习手册', progress: 82 },
  done: { active: false, stage: 'done', label: '知识笔记已整理完成', progress: 100 },
  ignored: { active: false, stage: 'ignored', label: '非知识课程，保持静默', progress: 100 },
  error: { active: false, stage: 'error', label: '本轮处理失败', progress: 100 },
  idle: { active: false, stage: 'idle', label: '等待新视频', progress: 0 },
}

function pushActivity(event) {
  const entry = {
    time: event.time || Date.now(),
    stage: event.stage || 'info',
    message: String(event.message || ''),
    level: event.level || 'info',
    key: event.key || '',
    title: event.title || '',
    subject: event.subject || '',
  }
  const last = activity[0]
  if (last && last.stage === entry.stage && last.message === entry.message && last.key === entry.key) {
    last.time = entry.time
    return false
  }
  activity.unshift(entry)
  if (activity.length > 80) activity.length = 80
  return true
}

function updateJob(event) {
  const template = STAGE_JOB[event.stage]
  if (!template) return
  Object.assign(job, template, {
    key: event.key ?? job.key,
    title: event.title || job.title || '',
    subject: event.subject || job.subject || '',
  })
}

function sendSse(response, event, data) {
  try {
    response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  } catch { /* subscriber disconnected */ }
}

function broadcast(event, data) {
  for (const response of subscribers) sendSse(response, event, data)
}

function recordsForSnapshot() {
  return docs.listRecords()
    .sort((a, b) => (b.processedAt || 0) - (a.processedAt || 0))
    .map((record) => ({
      key: record.key,
      bvid: record.bvid,
      page: record.page,
      title: record.title,
      subjectKey: record.subjectKey,
      subjectName: record.subjectName,
      url: record.url,
      owner: record.owner,
      duration: record.duration,
      keywords: record.keywords || [],
      summary: record.summary,
      evidence: record.evidence,
      processedAt: record.processedAt,
      docPaths: state.getVideo(record.key)?.docPaths || docs.pathsFor(record),
    }))
}

function currentObservation() {
  const scanError = lastScan.errors?.[0]
  if (scanError) {
    return {
      browser: scanError.browser || '后台捕获',
      title: '',
      url: '',
      reason: scanError.reason || 'script-error',
      error: scanError.error || '',
    }
  }
  if (lastCapture) {
    return {
      browser: lastCapture.browser || (lastCapture.source === 'clipboard' ? '剪贴板' : '后台标签捕获'),
      title: lastCapture.title || lastCapture.key,
      url: lastCapture.url || '',
      reason: 'video',
      error: '',
    }
  }
  return {
    browser: settings.data.captureBrowserTabs ? '后台标签捕获' : settings.data.captureClipboard ? '剪贴板监听' : '手动模式',
    title: '',
    url: '',
    reason: 'background-waiting',
    error: '',
  }
}

function buildSnapshot() {
  const records = recordsForSnapshot()
  const pstatus = pipeline.status()
  const subjects = [...new Set(records.map((record) => record.subjectName))]
  const today = new Date().toLocaleDateString('zh-CN')
  const scanError = lastScan.errors?.[0]?.error || ''
  const monitorError = scanError || lastClipboardError || pstatus.monitorError || ''
  return {
    app: {
      id: APP_ID,
      name: '课记',
      version: VERSION,
      port: PORT,
      startedAt: serverStartedAt,
      now: Date.now(),
    },
    control: {
      enabled: settings.data.enabled,
      pollIntervalMs: settings.data.pollIntervalMs,
      polling,
      pollStartedAt,
      nextPollAt,
      lastPollAt: lastPollAt || pstatus.lastPollAt,
      pollCount,
      lastPollResult,
      monitorError,
    },
    observation: currentObservation(),
    capture: {
      browserTabs: settings.data.captureBrowserTabs,
      clipboard: settings.data.captureClipboard,
      clipboardBaselineReady,
      tabBaselineReady,
      lastScan: { ...lastScan, errors: [...(lastScan.errors || [])] },
      lastCapture: lastCapture ? { ...lastCapture } : null,
    },
    generation: {
      pythonReady: !!pythonPath,
      engine: engine.info(),
      outputDir: OUTPUT_DIR,
    },
    job: { ...job },
    metrics: {
      videoCount: records.length,
      subjectCount: subjects.length,
      transcriptCount: records.filter((record) => record.evidence?.transcript?.available).length,
      todayCount: records.filter((record) => new Date(record.processedAt).toLocaleDateString('zh-CN') === today).length,
    },
    records,
    activity: activity.slice(0, 30),
    settings: settings.publicView(),
  }
}

function broadcastSnapshot() {
  if (broadcastQueued) return
  broadcastQueued = true
  setImmediate(() => {
    broadcastQueued = false
    if (!subscribers.size) return
    broadcast('snapshot', buildSnapshot())
  })
}

function handlePipelineEvent(event) {
  const entry = {
    time: event.time || Date.now(),
    stage: event.stage,
    message: event.message,
    level: event.level || 'info',
    key: event.key || '',
    title: event.title || '',
    subject: event.subject || '',
  }
  const changed = pushActivity(entry)
  updateJob(entry)
  if (changed) broadcast('activity', activity[0])
  broadcastSnapshot()
}

const delivery = {
  available: () => false,
  memoryAvailable: () => false,
  async deliver() { throw new Error('独立应用模式不创建 DSH 会话') },
  async inspect() { return null },
}

const pipeline = createPipeline({
  ctx: {}, config, state, docs, observer, bili, llm: engine, delivery,
  logger: { error: (message) => console.error(`[课记] ${message}`) },
  onEvent: handlePipelineEvent,
  respectExternalLease: false,
})

function writeHeartbeat() {
  writeAppControl(state.stateDir, {
    appActive: true,
    monitorEnabled: settings.data.enabled,
    pollIntervalMs: settings.data.pollIntervalMs,
    heartbeatAt: Date.now(),
    port: PORT,
  })
}

writeHeartbeat()
const heartbeatTimer = setInterval(writeHeartbeat, 2000)
heartbeatTimer.unref?.()

function scheduleNext(delayMs = settings.data.pollIntervalMs * 1000) {
  if (timer) clearTimeout(timer)
  timer = null
  if (!settings.data.enabled || shuttingDown) {
    nextPollAt = 0
    return
  }
  nextPollAt = Date.now() + delayMs
  timer = setTimeout(() => {
    runPoll().catch((error) => console.error('[课记] 轮询异常：', error))
  }, delayMs)
  timer.unref?.()
}

async function readClipboardText() {
  const { stdout } = await execFileP('/usr/bin/pbpaste', [], { timeout: 1500, maxBuffer: 64 * 1024, encoding: 'utf8' })
  return String(stdout || '')
}

async function scanTabCandidates({ manual = false } = {}) {
  if (!settings.data.captureBrowserTabs) return []
  let scan
  try {
    scan = await observer.scanVideos()
  } catch (error) {
    lastScan = { at: Date.now(), browsers: [], tabsScanned: 0, errors: [{ browser: '', reason: 'scan-error', error: String(error?.message || error).slice(0, 300) }] }
    return []
  }
  lastScan = {
    at: Date.now(),
    browsers: scan.browsers || [],
    tabsScanned: scan.tabsScanned || 0,
    errors: scan.errors || [],
  }
  const videos = scan.videos || []
  const currentKeys = new Set(videos.map((video) => video.key))
  for (const key of [...knownTabKeys]) {
    if (!currentKeys.has(key)) knownTabKeys.delete(key)
  }
  const candidates = videos.filter((video) => !knownTabKeys.has(video.key))
  for (const video of videos) knownTabKeys.add(video.key)
  if (!tabBaselineReady && !manual) {
    tabBaselineReady = true
    return []
  }
  tabBaselineReady = true
  return candidates.filter((video) => !state.getVideo(video.key))
}

async function captureCandidate(video, { source = 'tabs' } = {}) {
  if (!video?.key || captureInFlight.has(video.key)) return { ok: true, outcome: 'busy', key: video?.key || '' }
  if (state.getVideo(video.key)) return { ok: true, outcome: 'skipped', key: video.key }
  captureInFlight.add(video.key)
  const label = source === 'clipboard' ? '剪贴板' : (video.browser || '浏览器后台标签')
  lastCapture = {
    key: video.key,
    bvid: video.bvid,
    page: video.page,
    title: video.title || '',
    url: video.canonicalUrl,
    browser: label,
    source,
    at: Date.now(),
  }
  const changed = pushActivity({
    stage: 'capture',
    message: source === 'clipboard'
      ? `从剪贴板捕获课程链接 ${video.bvid} · P${video.page}`
      : `从 ${label} 后台标签捕获 ${video.bvid} · P${video.page}`,
    key: video.key,
    title: video.title || '',
  })
  if (changed) broadcast('activity', activity[0])
  broadcastSnapshot()
  try {
    const result = await pipeline.manualScan({ url: video.canonicalUrl })
    lastPollResult = result?.outcome || 'unknown'
    lastPollAt = Date.now()
    return result
  } catch (error) {
    lastPollResult = 'error'
    lastPollAt = Date.now()
    return { ok: false, outcome: 'error', error: String(error?.message || error), key: video.key }
  } finally {
    captureInFlight.delete(video.key)
    broadcastSnapshot()
  }
}

async function checkClipboard({ manual = false } = {}) {
  if (!settings.data.captureClipboard || clipboardChecking) return null
  if (!manual && !settings.data.enabled) return null
  clipboardChecking = true
  try {
    const text = await readClipboardText()
    lastClipboardError = ''
    if (!clipboardBaselineReady && !manual) {
      lastClipboardText = text
      clipboardBaselineReady = true
      return null
    }
    clipboardBaselineReady = true
    if (!manual && text === lastClipboardText) return null
    lastClipboardText = text
    if (!text.trim()) return null
    let video
    try {
      video = await resolveCapturedLink(text)
    } catch (error) {
      lastClipboardError = `剪贴板短链解析失败：${String(error?.message || error).slice(0, 200)}`
      return null
    }
    if (!video) return null
    if (state.getVideo(video.key)) return { ok: true, outcome: 'skipped', key: video.key }
    return await captureCandidate(video, { source: 'clipboard' })
  } catch (error) {
    lastClipboardError = `读取剪贴板失败：${String(error?.message || error).slice(0, 200)}`
    return null
  } finally {
    clipboardChecking = false
  }
}

async function runPoll({ manual = false } = {}) {
  if (polling) return { ok: true, outcome: 'busy' }
  if (!manual && !settings.data.enabled) return { ok: true, outcome: 'disabled' }
  if (timer) clearTimeout(timer)
  timer = null
  polling = true
  nextPollAt = 0
  pollStartedAt = Date.now()
  pollCount += 1
  if (manual) pushActivity({ stage: 'poll', message: '手动扫描浏览器标签与剪贴板' })
  broadcastSnapshot()
  try {
    const results = []
    if (manual && settings.data.captureClipboard) {
      const clipboardResult = await checkClipboard({ manual: true })
      if (clipboardResult?.outcome && !['busy'].includes(clipboardResult.outcome)) results.push(clipboardResult)
    }
    if (settings.data.captureBrowserTabs) {
      const videos = await scanTabCandidates({ manual })
      for (const video of videos) {
        results.push(await captureCandidate(video, { source: 'tabs' }))
      }
    }
    const first = results.find((result) => result?.outcome) || null
    lastPollResult = first ? first.outcome : lastScan.errors?.length ? 'observe-failed' : 'silent'
    lastPollAt = Date.now()
    if (manual && !first) {
      pushActivity({
        stage: 'poll',
        message: lastScan.errors?.length ? '浏览器标签读取失败，请检查自动化权限' : '没有发现新的课程链接',
      })
    }
    return first || { ok: true, outcome: lastPollResult }
  } catch (error) {
    lastPollResult = 'error'
    lastPollAt = Date.now()
    pushActivity({ stage: 'error', message: `捕获异常：${error?.message || error}`, level: 'error' })
    return { ok: false, outcome: 'error', error: String(error?.message || error) }
  } finally {
    polling = false
    pollStartedAt = 0
    broadcastSnapshot()
    scheduleNext()
  }
}

function json(response, status, value) {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  })
  response.end(body)
}

async function readJson(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 64 * 1024) throw new Error('请求内容过大')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new Error('请求不是有效 JSON') }
}

function requireAppHeader(request) {
  if (request.headers['x-course-app'] !== '1') throw new Error('缺少本地应用请求标识')
}

function allowedPath(relative) {
  const target = resolve(OUTPUT_DIR, String(relative || ''))
  const root = resolve(OUTPUT_DIR) + sep
  if (!target.startsWith(root)) throw new Error('只能打开知识地图目录内的文件')
  if (!existsSync(target) || !statSync(target).isFile()) throw new Error('文件不存在')
  if (!['.docx', '.md'].includes(extname(target).toLowerCase())) throw new Error('只能打开 Word 或 Markdown 笔记')
  return target
}

function openPath(target, reveal = false) {
  const args = reveal ? ['-R', target] : [target]
  const child = spawn('open', args, { stdio: 'ignore', detached: true })
  child.unref()
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
}

async function handleApi(request, response, pathname) {
  if (request.method === 'GET' && pathname === '/api/health') {
    return json(response, 200, { ok: true, app: APP_ID, version: VERSION, port: PORT })
  }
  if (request.method === 'GET' && pathname === '/api/state') {
    return json(response, 200, { ok: true, data: buildSnapshot() })
  }
  if (request.method === 'GET' && pathname === '/api/events') {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    response.write('retry: 1500\n\n')
    subscribers.add(response)
    sendSse(response, 'snapshot', buildSnapshot())
    const keepAlive = setInterval(() => {
      try { response.write(': ping\n\n') } catch { /* closed */ }
    }, 15000)
    keepAlive.unref?.()
    request.on('close', () => {
      clearInterval(keepAlive)
      subscribers.delete(response)
    })
    return
  }
  if (request.method === 'POST') {
    requireAppHeader(request)
    const body = await readJson(request)
    if (pathname === '/api/control') {
      const wasEnabled = settings.data.enabled
      settings.update({ ...(body.enabled !== undefined ? { enabled: body.enabled } : {}), ...(body.pollIntervalMs !== undefined ? { pollIntervalMs: body.pollIntervalMs } : {}) })
      config.pollIntervalMs = Math.max(1000, settings.data.pollIntervalMs * 1000)
      writeHeartbeat()
      if (!settings.data.enabled) {
        if (timer) clearTimeout(timer)
        timer = null
        nextPollAt = 0
        pushActivity({ stage: 'control', message: '自动监控已暂停' })
      } else if (!polling) {
        scheduleNext(wasEnabled ? settings.data.pollIntervalMs * 1000 : 300)
        pushActivity({ stage: 'control', message: `自动监控已开启，每 ${settings.data.pollIntervalMs} 秒观察一次` })
      }
      broadcastSnapshot()
      return json(response, 200, { ok: true, data: buildSnapshot() })
    }
    if (pathname === '/api/poll') {
      const result = await runPoll({ manual: true })
      return json(response, 200, { ok: result?.ok !== false, result, data: buildSnapshot() })
    }
    if (pathname === '/api/scan') {
      const url = String(body.url || '').trim()
      if (!parseBiliUrl(url)) return json(response, 400, { ok: false, error: '请输入包含 BV 号的 B 站视频链接' })
      pushActivity({ stage: 'manual', message: '手动添加了一门 B 站课程' })
      const result = await pipeline.manualScan({ url })
      broadcastSnapshot()
      return json(response, 200, { ok: result?.ok !== false, result, data: buildSnapshot() })
    }
    if (pathname === '/api/llm') {
      settings.update({ llm: body.llm || body })
      pushActivity({ stage: 'settings', message: settings.data.llm.mode === 'ai' ? '总结引擎切换为 AI 增强' : '总结引擎切换为本地提炼' })
      broadcastSnapshot()
      return json(response, 200, { ok: true, data: buildSnapshot() })
    }
    if (pathname === '/api/open') {
      const target = allowedPath(body.path)
      openPath(target, body.reveal === true)
      return json(response, 200, { ok: true })
    }
    return json(response, 404, { ok: false, error: '未知接口' })
  }
  return json(response, 405, { ok: false, error: '不支持的方法' })
}

function serveStatic(request, response, pathname) {
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.replace(/^\/+/, ''))
  const target = normalize(join(PUBLIC_DIR, relative))
  if (!target.startsWith(normalize(PUBLIC_DIR) + sep) && target !== normalize(join(PUBLIC_DIR, 'index.html'))) {
    response.writeHead(403)
    response.end('Forbidden')
    return
  }
  if (!existsSync(target) || !statSync(target).isFile()) {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    response.end('Not found')
    return
  }
  response.writeHead(200, {
    'Content-Type': MIME[extname(target)] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  })
  createReadStream(target).pipe(response)
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || '/', `http://127.0.0.1:${PORT}`)
    if (url.pathname.startsWith('/api/')) return await handleApi(request, response, url.pathname)
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405)
      response.end()
      return
    }
    serveStatic(request, response, url.pathname)
  } catch (error) {
    json(response, 400, { ok: false, error: String(error?.message || error) })
  }
})

server.on('error', (error) => {
  console.error(`[课记] 服务启动失败：${error.message}`)
  process.exitCode = 1
})

server.listen(PORT, '127.0.0.1', () => {
  pushActivity({ stage: 'boot', message: `课记 ${VERSION} 已启动 · 每 ${settings.data.pollIntervalMs} 秒观察一次` })
  console.log(`[课记] http://127.0.0.1:${PORT} · 输出目录 ${OUTPUT_DIR}`)
  scheduleNext(600)
})

function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  clearInterval(heartbeatTimer)
  if (timer) clearTimeout(timer)
  pipeline.dispose()
  try {
    writeAppControl(state.stateDir, { appActive: false, heartbeatAt: Date.now() })
  } catch { /* best effort */ }
  for (const response of subscribers) {
    try { response.end() } catch { /* ignore */ }
  }
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 1500).unref()
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
process.on('uncaughtException', (error) => console.error('[课记] 未捕获异常：', error))
process.on('unhandledRejection', (error) => console.error('[课记] 未处理拒绝：', error))
