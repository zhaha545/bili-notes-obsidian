import { existsSync } from 'node:fs'
import { parseBiliUrl } from './bili-url.js'
import { isStandalonePolling } from './app-control.js'
import { sanitizeName, subjectKey } from './state.js'

const SETTLED_DELIVERY = new Set([
  'accepted', 'verified', 'delivered-no-memory', 'memory-only', 'delivery-unverified', 'unverified', 'disabled',
])

function retryDelay(attempt) {
  return Math.min(30 * 60 * 1000, 30000 * 2 ** Math.max(0, attempt - 1))
}

function errorMessage(error) {
  return String(error?.message || error || '未知错误').slice(0, 800)
}

export function createPipeline(deps) {
  const {
    ctx, config, state, docs, observer, bili, llm, delivery, now = () => Date.now(), logger = console,
    onEvent = () => {}, respectExternalLease = true,
  } = deps
  let tail = Promise.resolve()
  let active = false
  let disposed = false
  let pendingCandidate = null
  let lastPollAt = 0
  let lastObservation = null
  let monitorError = ''
  const activeVerifications = new Set()
  const lastInspectedAt = new Map()

  function emit(stage, message, extra = {}) {
    try {
      onEvent({ time: now(), stage, message, level: 'info', ...extra })
    } catch { /* activity reporting must never block polling */ }
  }

  function enqueue(task) {
    const next = tail.then(task, task)
    tail = next.catch(() => {})
    return next
  }

  function infoFromVideo(video, title = '') {
    return {
      key: video.key,
      bvid: video.bvid,
      page: video.page,
      canonicalUrl: video.canonicalUrl,
      title: title || video.detectedTitle || video.title || '',
    }
  }

  function isFullyDone(video) {
    return video?.status === 'generated' && SETTLED_DELIVERY.has(video.delivery?.status)
  }

  async function buildRecord(video, sourceInfo = {}) {
    emit('fetch', '正在抓取视频简介、字幕、弹幕和评论', { key: video.key })
    const data = await bili.fetchVideoData({ bvid: video.bvid, page: video.page }, config)
    emit('classify', '资料抓取完成，正在判断课程与学科', { key: video.key, title: data.title })
    const existing = Object.values(state.data.subjects).map((subject) => subject.name)
    const classification = await llm.classify({
      title: data.title,
      tags: data.tags,
      description: data.description,
      existingSubjects: existing,
    })
    if (!classification.isCourse) {
      emit('ignored', '判定为非知识课程，保持静默', { key: video.key, title: data.title })
      return { ignored: true, data }
    }
    const found = state.data.subjects[subjectKey(classification.subject)]
    const subjectName = found?.name || sanitizeName(classification.subject, 24)
    const proposedKey = found?.key || subjectKey(subjectName)
    emit('summarize', `已归类到「${subjectName}」，正在生成知识总结`, { key: video.key, title: data.title, subject: subjectName })
    const summary = await llm.summarize({ data, subject: subjectName })
    emit('render', '知识总结完成，正在生成 Word 笔记与学习手册', { key: video.key, title: data.title, subject: subjectName })
    const transcriptChars = (data.transcript?.segments || []).reduce((sum, item) => sum + item.text.length, 0)
    const record = {
      version: 1,
      key: video.key,
      bvid: data.bvid,
      page: data.page,
      url: data.url,
      title: data.title,
      baseTitle: data.baseTitle,
      partTitle: data.partTitle,
      owner: data.owner,
      duration: data.duration,
      subjectKey: found?.key || proposedKey,
      subjectName,
      keywords: classification.keywords,
      summary,
      evidence: {
        description: data.description.length,
        tags: data.tags,
        transcript: {
          available: (data.transcript?.segments || []).length > 0,
          language: data.transcript?.language || '',
          segments: data.transcript?.segments?.length || 0,
          chars: transcriptChars,
        },
        danmaku: {
          available: !!data.danmakuAvailable,
          sample: data.danmaku?.length || 0,
          total: data.danmakuTotal || 0,
        },
        comments: { available: !!data.commentsAvailable, count: data.comments?.length || 0 },
        stats: {
          danmaku: data.stats?.danmaku ?? null,
          reply: data.stats?.reply ?? null,
          favorite: data.stats?.favorite ?? null,
        },
        warnings: data.warnings || [],
      },
      detection: { browser: sourceInfo.browser || '', detectedTitle: sourceInfo.title || video.detectedTitle || '' },
      processedAt: now(),
    }
    return { ignored: false, record }
  }

  async function finalizeRecord(record) {
    const candidate = state.data.subjects[record.subjectKey] || {
      key: record.subjectKey,
      name: record.subjectName,
      videos: [],
    }
    docs.saveRecord(record)
    const all = docs.listRecords()
    const subjectRecords = all
      .filter((item) => item.subjectKey === record.subjectKey)
      .sort((a, b) => (a.processedAt || 0) - (b.processedAt || 0))
    const paths = docs.renderVideo(record)
    docs.renderSubject(candidate, subjectRecords)
    const views = Object.values(state.data.subjects).map((subject) => ({ ...subject }))
    const known = new Set(views.map((subject) => subject.key))
    for (const item of all) {
      if (!known.has(item.subjectKey)) {
        known.add(item.subjectKey)
        views.push({ key: item.subjectKey, name: item.subjectName, videos: [] })
      }
    }
    docs.renderOverview(views, all)
    const stored = state.ensureSubject(record.subjectName)
    state.linkVideoToSubject(stored, record.key)
    return paths
  }

  function failProcessing(video, error) {
    const message = errorMessage(error)
    const nextRetryAt = now() + retryDelay(video.processAttempts || 1)
    state.patchVideo(video.key, { status: 'failed', lastError: message, nextRetryAt })
    logger.error?.(`[dsh-video-coursemap] 处理失败 ${video.key}: ${message}`)
    emit('error', `处理失败：${message}`, { key: video.key, level: 'error' })
    return { ok: false, outcome: 'failed', key: video.key, error: message }
  }

  async function processAndDeliver(video, sourceInfo = {}, options = {}) {
    if (isFullyDone(video)) return { ok: true, outcome: 'skipped', key: video.key }
    let record = docs.loadRecord(video.key)
    if (!record) {
      const attempts = (video.processAttempts || 0) + 1
      state.patchVideo(video.key, { status: 'processing', processAttempts: attempts, lastError: '' })
      video = state.getVideo(video.key)
      try {
        const built = await buildRecord(video, sourceInfo)
        if (built.ignored) {
          state.patchVideo(video.key, {
            status: 'ignored',
            title: built.data.title,
            processedAt: now(),
            lastError: '',
            delivery: { status: 'disabled', error: '', sessionId: '', requestId: '' },
          })
          return { ok: true, outcome: 'ignored', key: video.key, title: built.data.title }
        }
        record = built.record
      } catch (error) {
        return failProcessing(video, error)
      }
    }

    let paths
    try {
      paths = await finalizeRecord(record)
    } catch (error) {
      return failProcessing(video, error)
    }
    state.patchVideo(video.key, {
      status: 'generated',
      title: record.title,
      subjectKey: record.subjectKey,
      subjectName: record.subjectName,
      processedAt: record.processedAt,
      docPaths: paths,
      lastError: '',
      nextRetryAt: 0,
      delivery: video.delivery?.sessionId
        ? { ...video.delivery }
        : { status: 'pending', error: '', present: false, memory: false },
    })
    video = state.getVideo(video.key)
    const delivered = await deliverGenerated(video, { manual: options.manual })
    if (!delivered.ok) {
      emit('error', `会话交付失败：${delivered.error || '稍后重试'}`, {
        key: video.key, title: record.title, subject: record.subjectName, level: 'error',
      })
      return {
        ok: true,
        outcome: 'generated-delivery-failed',
        key: video.key,
        title: record.title,
        subject: record.subjectName,
        paths,
        error: delivered.error,
      }
    }
    emit('done', delivered.outcome === 'delivery-disabled'
      ? '知识笔记与学科手册已更新'
      : '知识笔记已生成并送入新会话', {
      key: video.key, title: record.title, subject: record.subjectName, outcome: delivered.outcome,
    })
    return {
      ok: true,
      outcome: delivered.outcome,
      key: video.key,
      title: record.title,
      subject: record.subjectName,
      paths,
      sessionId: delivered.sessionId,
    }
  }

  async function deliverGenerated(video, { manual = false } = {}) {
    if (!config.autoCreateSession) {
      state.patchVideo(video.key, { delivery: { status: 'disabled' } })
      return { ok: true, outcome: 'delivery-disabled' }
    }
    if (isFullyDone(video)) return { ok: true, outcome: 'skipped', sessionId: video.delivery?.sessionId }
    const current = video.delivery || {}
    if (SETTLED_DELIVERY.has(current.status)) {
      return { ok: true, outcome: 'skipped', sessionId: current.sessionId }
    }
    const attempts = video.deliveryAttempts || 0
    if (!manual && attempts >= config.maxRetry) return { ok: false, error: '会话投递重试次数已用尽' }
    if (!manual && current.status === 'failed' && now() < (video.nextDeliveryAt || 0)) {
      return { ok: false, error: '等待会话投递重试时间' }
    }
    const record = docs.loadRecord(video.key)
    const docPaths = video.docPaths || {}
    if (!record || !docPaths.videoDoc || !existsSync(docPaths.videoDoc)) {
      state.patchVideo(video.key, { status: 'pending' })
      return processAndDeliver(state.getVideo(video.key), {}, { manual })
    }
    state.patchVideo(video.key, {
      deliveryAttempts: attempts + 1,
      delivery: { status: 'creating', error: '' },
      nextDeliveryAt: 0,
    })
    video = state.getVideo(video.key)
    let outcome
    try {
      outcome = await delivery.deliver({
        record: { ...record, delivery: video.delivery },
        docPaths,
        onSessionCreated: async ({ sessionId, requestId }) => {
          state.patchVideo(video.key, { delivery: { status: 'creating', sessionId, requestId } })
        },
      })
    } catch (error) {
      const message = errorMessage(error)
      state.patchVideo(video.key, {
        delivery: { status: 'failed', error: message },
        nextDeliveryAt: now() + retryDelay(attempts + 1),
        lastError: `会话投递失败：${message}`,
      })
      logger.error?.(`[dsh-video-coursemap] 会话投递失败 ${video.key}: ${message}`)
      return { ok: false, error: message }
    }
    state.patchVideo(video.key, {
      delivery: { status: 'accepted', error: '', sessionId: outcome.sessionId, requestId: outcome.requestId },
      lastError: '',
    })
    if (!outcome.verification) {
      return { ok: true, outcome: 'accepted', sessionId: outcome.sessionId }
    }
    activeVerifications.add(outcome)
    outcome.verification.then((result) => {
      activeVerifications.delete(outcome)
      if (disposed) return
      if (!result) {
        state.patchVideo(video.key, {
          delivery: { status: 'unverified', error: '未在限定时间内观察到会话结束事件' },
        })
        return
      }
      applyVerification(video.key, result)
    }).catch(() => {
      activeVerifications.delete(outcome)
    })
    return { ok: true, outcome: 'accepted', sessionId: outcome.sessionId }
  }

  function applyVerification(key, result) {
    const status = result.present && result.memory
      ? 'verified'
      : result.present
        ? 'delivered-no-memory'
        : result.memory
          ? 'memory-only'
          : 'delivery-unverified'
    const error = status === 'verified'
      ? ''
      : result.present
        ? 'Word 已展示，但未观察到 memory 工具成功写入'
        : result.memory
          ? '已写入记忆，但未观察到 present 成功展示 Word'
          : '会话已结束，但未观察到 present 或 memory 工具成功调用'
    state.patchVideo(key, { delivery: { status, present: result.present, memory: result.memory, error } })
  }

  async function reconcileAccepted() {
    if (typeof delivery.inspect !== 'function') return
    for (const video of Object.values(state.data.videos)) {
      if (!['accepted', 'unverified'].includes(video?.delivery?.status) || !video.delivery.sessionId) continue
      const last = lastInspectedAt.get(video.key) || 0
      if (now() - last < 5000) continue
      lastInspectedAt.set(video.key, now())
      try {
        const result = await delivery.inspect(video.delivery.sessionId)
        if (result && !disposed) applyVerification(video.key, result)
      } catch { /* the live observer or the next poll can verify it */ }
    }
  }

  async function continueExisting(video, observed, { manual = false } = {}) {
    if (video.status === 'ignored') {
      emit('idle', '当前视频已判定为非课程，保持静默', { key: video.key, title: video.title || video.detectedTitle })
      return { ok: true, outcome: 'skipped', key: video.key }
    }
    if (isFullyDone(video)) {
      emit('idle', '当前视频已处理，保持静默', { key: video.key, title: video.title || video.detectedTitle })
      return { ok: true, outcome: 'skipped', key: video.key }
    }
    if (video.status === 'generated') {
      if (video.docPaths?.videoDoc && existsSync(video.docPaths.videoDoc)) {
        const delivered = await deliverGenerated(video, { manual })
        return delivered.ok
          ? { ok: true, outcome: delivered.outcome || 'skipped', key: video.key, sessionId: delivered.sessionId }
          : { ok: true, outcome: 'generated-delivery-failed', key: video.key, error: delivered.error }
      }
      return processAndDeliver(video, observed || {}, { manual })
    }
    if (video.status === 'failed') {
      if (!manual && ((video.processAttempts || 0) >= config.maxRetry || now() < (video.nextRetryAt || 0))) {
        return { ok: false, outcome: 'skipped', key: video.key, error: video.lastError }
      }
      return processAndDeliver(video, observed || {}, { manual })
    }
    if (video.status === 'pending' || video.status === 'processing') {
      return processAndDeliver(video, observed || {}, { manual })
    }
    return { ok: true, outcome: 'skipped', key: video.key }
  }

  async function tickUnsafe({ immediate = false } = {}) {
    if (!config.enabled || disposed) return { ok: true, outcome: 'disabled' }
    await reconcileAccepted()
    let observed
    try {
      observed = await observer.observe()
    } catch (error) {
      monitorError = errorMessage(error)
      lastPollAt = now()
      emit('error', `读取前台窗口失败：${monitorError}`, { level: 'error' })
      return { ok: false, outcome: 'observe-failed', error: monitorError }
    }
    lastPollAt = now()
    lastObservation = observed
    monitorError = observed?.error || ''
    if (!observed?.video) {
      pendingCandidate = null
      emit('idle', '当前前台不是可识别的 B 站视频', { reason: observed?.reason || 'no-video' })
      return { ok: true, outcome: 'silent', reason: observed?.reason || 'no-video' }
    }
    const info = { ...observed.video, title: observed.title || observed.video.bvid }
    const video = state.getVideo(info.key)
    if (video) {
      pendingCandidate = null
      return continueExisting(video, info)
    }
    if (immediate) {
      pendingCandidate = null
      const created = state.ensureVideo(info)
      return processAndDeliver(created, { ...info, browser: observed.browser })
    }
    if (!pendingCandidate || pendingCandidate.key !== info.key) {
      pendingCandidate = { key: info.key, count: 1, info }
      emit('stable', `发现新视频，稳定确认 ${pendingCandidate.count}/${config.stablePolls}`, { key: info.key, title: observed.title })
      return { ok: true, outcome: 'observing', key: info.key, stable: 1 }
    }
    pendingCandidate.count += 1
    pendingCandidate.info = info
    if (pendingCandidate.count < config.stablePolls) {
      emit('stable', `发现新视频，稳定确认 ${pendingCandidate.count}/${config.stablePolls}`, { key: info.key, title: observed.title })
      return { ok: true, outcome: 'observing', key: info.key, stable: pendingCandidate.count }
    }
    const stableInfo = { ...pendingCandidate.info, browser: observed.browser }
    pendingCandidate = null
    const created = state.ensureVideo(stableInfo)
    return processAndDeliver(created, stableInfo)
  }

  function tick(options = {}) {
    if (respectExternalLease && isStandalonePolling(state.stateDir, now())) {
      return Promise.resolve({ ok: true, outcome: 'delegated' })
    }
    if (active) return Promise.resolve({ ok: true, outcome: 'busy' })
    active = true
    return enqueue(() => tickUnsafe(options)).finally(() => { active = false })
  }

  async function manualUnsafe(args = {}) {
    if (!config.enabled) return { ok: false, message: '课程助手未启用（config.enabled=false）' }
    const url = typeof args.url === 'string' ? args.url.trim() : ''
    const title = typeof args.title === 'string' ? args.title.trim() : ''
    if (!url && !title) return tickUnsafe({ immediate: true })
    let info
    if (url) {
      const parsed = parseBiliUrl(url)
      if (!parsed) return { ok: false, message: '只接受 B 站视频 URL（包含 BV 号），不是首页或标题' }
      info = { ...parsed, title: '' }
    } else {
      let found
      try { found = await bili.searchTitle(title) } catch (error) { return { ok: false, message: errorMessage(error) } }
      const parsed = parseBiliUrl(`https://www.bilibili.com/video/${found.bvid}/?p=1`)
      info = { ...parsed, title: found.title }
    }
    const existing = state.getVideo(info.key)
    if (existing) {
      if (isFullyDone(existing)) {
        emit('idle', '当前视频已处理，保持静默', { key: info.key, title: existing.title || existing.detectedTitle })
        return { ok: true, outcome: 'skipped', message: `「${existing.title || existing.detectedTitle}」已处理，保持静默。`, key: info.key }
      }
      return continueExisting(existing, info, { manual: true })
    }
    const created = state.ensureVideo(info)
    return processAndDeliver(created, info, { manual: true })
  }

  function manualScan(args = {}) {
    return enqueue(() => manualUnsafe(args))
  }

  async function doctor() {
    const observed = await observer.observe()
    return {
      platformSupported: !!observer.supported,
      observationReason: observed?.reason || 'unknown',
      observationError: observed?.error || '',
      frontmost: observed?.frontmost || null,
      browser: observed?.browser || '',
      videoUrl: observed?.url || '',
      pythonReady: !!docs.pythonPath,
      sessionDeliveryReady: delivery.available(),
      memoryToolVisible: delivery.memoryAvailable(),
      outputDir: config.outputDir,
      sessionCwd: config.sessionCwd,
    }
  }

  function status() {
    return {
      enabled: config.enabled,
      outputDir: config.outputDir,
      platformSupported: !!observer.supported,
      lastPollAt,
      lastObservation: lastObservation
        ? {
            browser: lastObservation.browser || '',
            title: lastObservation.title || '',
            url: lastObservation.url || '',
            reason: lastObservation.reason || '',
            error: lastObservation.error || '',
          }
        : null,
      monitorError,
      pythonReady: !!docs.pythonPath,
      sessionDeliveryReady: delivery.available(),
      memoryToolVisible: delivery.memoryAvailable(),
      subjects: state.subjectList(),
      recentVideos: state.recentVideos(12),
    }
  }

  function dispose() {
    disposed = true
    for (const outcome of activeVerifications) {
      try { outcome.abortVerification?.() } catch { /* ignore */ }
    }
    activeVerifications.clear()
  }

  return { tick, manualScan, doctor, status, dispose }
}
