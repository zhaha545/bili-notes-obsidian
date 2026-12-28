const $ = (selector, root = document) => root.querySelector(selector)
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]

const PALETTE = [
  { main: '#d88f43', soft: '#f7e7d1', ink: '#96601e' },
  { main: '#4472db', soft: '#e2e9fb', ink: '#3559a5' },
  { main: '#2c927b', soft: '#dfefe8', ink: '#1f6e5c' },
  { main: '#cc6f60', soft: '#f6e3de', ink: '#9a493e' },
  { main: '#7769c8', soft: '#e9e6f8', ink: '#5d51a5' },
]

const STAGES = ['observe', 'fetch', 'classify', 'summarize', 'render']
const STAGE_LABELS = ['观察', '抓取', '归类', '总结', 'Word']
const CIRCLE = 2 * Math.PI * 50
let snapshot = null
let selectedSubject = null
let selectedRecordKey = null
let draggingInterval = false
let toastTimer = undefined
let eventSource = null
const ui = { pollBusy: false, controlBusy: false, manualBusy: false, savingSettings: false }
let chartNodes = new Map()

const escapeHTML = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]))

function cleanTitle(value) {
  return String(value || '')
    .replace(/_哔哩哔哩_bilibili.*$/i, '')
    .replace(/\s+-\s+Google Chrome$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function parseVideoKey(url) {
  const match = String(url || '').match(/\/video\/(BV[0-9A-Za-z]{10})/)
  if (!match) return ''
  let page = 1
  try { page = Number(new URL(url).searchParams.get('p') || 1) || 1 } catch { /* default */ }
  return `${match[1]}:P${page}`
}

function formatClock(timestamp) {
  if (!timestamp) return '—'
  return new Date(timestamp).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function formatDateTime(timestamp) {
  if (!timestamp) return '—'
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}

function toast(message, type = 'normal') {
  const node = $('#toast')
  node.textContent = message
  node.className = `toast show${type === 'error' ? ' error' : ''}`
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { node.className = 'toast' }, 3200)
}

async function request(path, options = {}) {
  const init = { ...options, headers: { 'Content-Type': 'application/json', 'X-Course-App': '1', ...(options.headers || {}) } }
  if (init.body && typeof init.body !== 'string') init.body = JSON.stringify(init.body)
  const response = await fetch(path, init)
  let payload = null
  try { payload = await response.json() } catch { /* non-JSON */ }
  if (!response.ok || payload?.ok === false) throw new Error(payload?.error || `请求失败（${response.status}）`)
  return payload
}

function setConnection(online) {
  const node = $('#connectionPill')
  node.classList.toggle('online', online)
  node.classList.toggle('offline', !online)
  $('#connectionPill span').textContent = online ? '实时连接' : '正在重连'
}

function statusLabel() {
  const c = snapshot.control
  if (c.polling) return { text: '正在观察', cls: 'running' }
  if (!c.enabled) return { text: '已暂停', cls: 'paused' }
  const reason = snapshot.observation?.reason
  if (reason === 'permission' || reason === 'script-error') return { text: '需要处理权限', cls: 'error' }
  return { text: '守候中', cls: 'running' }
}

function updateIntervalUi(seconds) {
  const range = $('#intervalRange')
  const value = Math.max(2, Math.min(60, Number(draggingInterval ? range.value : seconds) || 10))
  $('#intervalValue').textContent = value
  if (!draggingInterval) range.value = String(value)
  const pct = ((value - 2) / 58) * 100
  range.style.setProperty('--fill', `${pct}%`)
  for (const button of $$('#intervalPresets button')) {
    button.classList.toggle('active', Number(button.dataset.seconds) === value)
  }
}

function renderControls() {
  if (!snapshot) return
  const { enabled, polling } = snapshot.control
  const toggle = $('#monitorToggle')
  toggle.setAttribute('aria-checked', String(enabled))
  toggle.disabled = ui.controlBusy
  $('#monitorTitle').textContent = enabled ? '自动监控运行中' : '自动监控已暂停'
  $('#monitorSubtitle').textContent = enabled
    ? `每 ${snapshot.control.pollIntervalMs} 秒观察一次前台浏览器，已处理课程保持静默。`
    : '打开开关即可继续守候课程；仍可手动观察或粘贴链接添加。'
  updateIntervalUi(snapshot.control.pollIntervalMs)
  const pollButton = $('#pollNow')
  pollButton.disabled = ui.pollBusy || polling
  $('span', pollButton).textContent = ui.pollBusy ? '正在观察…' : polling ? '观察中…' : '立即观察'
  const label = statusLabel()
  const chip = $('#pollChip')
  chip.className = `status-chip ${label.cls}`
  $('span', chip).textContent = label.text
  renderEngine()
}

function renderStats() {
  if (!snapshot) return
  $('#statSubjects').textContent = snapshot.metrics.subjectCount
  $('#statVideos').textContent = snapshot.metrics.videoCount
  $('#statTranscripts').textContent = snapshot.metrics.transcriptCount
  $('#statToday').textContent = snapshot.metrics.todayCount
}

function renderNow() {
  if (!snapshot) return
  const observation = snapshot.observation
  const c = snapshot.control
  const reason = observation?.reason || ''
  let browser = observation?.browser || ''
  let title = ''
  let subtitle = ''
  let badge = { text: '等待观察', cls: 'neutral' }

  if (reason === 'permission' || reason === 'script-error' || c.monitorError) {
    browser = '需要系统权限'
    title = '允许课记读取当前浏览器'
    subtitle = '请在「系统设置 → 隐私与安全性 → 自动化」中允许课记控制浏览器，然后点击立即观察。'
    badge = { text: '权限未就绪', cls: 'error' }
  } else if (!observation || reason === 'not-supported-browser') {
    browser = c.enabled ? '守候前台课程' : '自动监控已暂停'
    title = c.enabled ? '守候前台 B 站视频' : '自动监控已暂停'
    subtitle = c.enabled ? '切到 Chrome、Safari 等浏览器播放 B 站课程，课记会自动识别。' : '打开左上角开关恢复自动观察，或使用下方链接手动添加。'
  } else if (reason === 'unsupported-platform') {
    browser = '当前平台暂不支持'
    title = '仅支持 macOS 前台浏览器'
    subtitle = '仍可在下方粘贴 B 站链接，手动整理课程。'
    badge = { text: '仅手动可用', cls: 'neutral' }
  } else if (reason === 'not-bili-video') {
    title = cleanTitle(observation.title) || '当前页面不是课程'
    subtitle = `${browser} 当前标签不是 B 站视频页面。`
    badge = { text: '非 B 站视频', cls: 'neutral' }
  } else if (reason === 'video') {
    const key = parseVideoKey(observation.url)
    const record = snapshot.records.find((item) => item.key === key)
    title = cleanTitle(observation.title) || '已识别 B 站课程'
    subtitle = `${browser} · ${observation.url || ''}`
    if (record) badge = { text: `已整理 · ${record.subjectName}`, cls: 'done' }
    else if (snapshot.job.active) badge = { text: '正在分析新课程', cls: 'video' }
    else badge = { text: `已识别 ${key ? key.split(':')[0] : 'B 站视频'}`, cls: 'video' }
  } else if (reason === 'no-window') {
    title = '浏览器还没有可读窗口'
    subtitle = '在前台浏览器打开一个 B 站视频页面即可。'
    badge = { text: '等待页面', cls: 'neutral' }
  } else if (c.polling) {
    browser = browser || '正在观察'
    title = '正在读取前台窗口…'
    subtitle = '马上回来。'
    badge = { text: '读取中', cls: 'video' }
  } else {
    title = '守候前台 B 站视频'
    subtitle = '切到浏览器播放课程，课记会自动识别并摘录。'
  }

  $('#browserLabel').textContent = browser || '前台观察'
  $('#currentTitle').textContent = title
  $('#currentSubtitle').textContent = subtitle
  const badgeNode = $('#recognitionBadge')
  badgeNode.textContent = badge.text
  badgeNode.className = `recognition-badge ${badge.cls}`
  $('#stableBadge').textContent = snapshot.job.active && snapshot.job.stage === 'observe' ? '稳定确认进行中' : '稳定确认 2 轮'

  const alertNode = $('#monitorError')
  const errorText = c.monitorError || observation?.error || ''
  if (errorText) {
    alertNode.hidden = false
    alertNode.textContent = `观察提示：${errorText.slice(0, 260)}`
  } else {
    alertNode.hidden = true
  }

  $('#lastPollText').textContent = c.lastPollAt ? formatClock(c.lastPollAt) : '尚未轮询'
  $('#nextPollText').textContent = !c.enabled ? '已暂停' : c.polling ? '正在观察' : c.nextPollAt ? formatClock(c.nextPollAt) : '准备中'
  const outcomes = {
    accepted: '已生成并交付', skipped: '已处理 · 保持静默', ignored: '非课程 · 已忽略', delegated: '由独立应用接管',
    observing: '等待稳定确认', silent: '静默', busy: '正在观察', disabled: '已暂停', failed: '本轮失败', 'observe-failed': '读取失败', error: '本轮失败', 'generated-delivery-failed': '已生成，交付失败',
  }
  $('#lastResultText').textContent = c.lastPollResult ? (outcomes[c.lastPollResult] || c.lastPollResult) : '—'
  updateCountdown()
}

function updateCountdown() {
  if (!snapshot) return
  const ring = $('#ringProgress')
  const wrap = $('.countdown-wrap')
  const number = $('#countdownNumber')
  const label = $('#countdownLabel')
  if (snapshot.control.polling) {
    wrap.classList.add('polling')
    number.textContent = '···'
    label.textContent = '正在观察'
    ring.style.strokeDashoffset = '0'
    return
  }
  wrap.classList.remove('polling')
  if (!snapshot.control.enabled) {
    number.textContent = 'OFF'
    label.textContent = '已暂停'
    ring.style.strokeDashoffset = String(CIRCLE)
    return
  }
  const remaining = Math.max(0, (snapshot.control.nextPollAt || 0) - Date.now())
  const total = Math.max(1, snapshot.control.pollIntervalMs * 1000)
  const progress = Math.max(0, Math.min(1, 1 - remaining / total))
  number.textContent = remaining > 0 ? String(Math.ceil(remaining / 1000)) : '0'
  label.textContent = '下次观察'
  ring.style.strokeDashoffset = String(CIRCLE * (1 - progress))
}

function renderEngine() {
  if (!snapshot) return
  const engine = snapshot.generation.engine
  const badge = $('#engineBadge')
  badge.textContent = engine.fallbackReason ? `${engine.label} · 已回退` : engine.label
  badge.classList.toggle('ai', engine.mode === 'ai')
  badge.title = engine.fallbackReason || ''
}

function renderSummary() {
  if (!snapshot) return
  const body = $('#summaryBody')
  const job = snapshot.job
  if (job.active) {
    const current = Math.max(0, STAGES.indexOf(job.stage))
    const steps = STAGE_LABELS.map((label, index) => {
      const cls = index < current ? 'done' : index === current ? 'current' : ''
      return `<div class="syn-step ${cls}"><span>${label}</span></div>`
    }).join('')
    body.innerHTML = `
      <div class="synthesis-progress">
        <div class="synthesis-head">
          <span class="synthesis-spinner" aria-hidden="true"></span>
          <div><strong>正在实时整理</strong><span>${escapeHTML(job.label || '处理中')}</span></div>
        </div>
        <div class="progress-track"><div class="progress-fill" style="width:${Math.max(4, Math.min(100, job.progress || 4))}%"></div></div>
        <div class="synthesis-steps">${steps}</div>
        ${job.title ? `<p class="synthesis-title">${escapeHTML(job.title)}</p>` : ''}
      </div>`
    return
  }
  const latest = snapshot.records[0]
  if (!latest) {
    body.innerHTML = `
      <div class="summary-empty">
        <div class="empty-block">还没有知识笔记。<br>切到 B 站课程页面，或手动添加一个视频链接开始。</div>
      </div>`
    return
  }
  const summary = latest.summary || {}
  const evidence = latest.evidence || {}
  const transcript = evidence.transcript?.available
  const topics = (summary.knowledge || []).slice(0, 3).map((topic, index) => {
    const palette = PALETTE[(index + 2) % PALETTE.length]
    return `<div class="summary-topic">
      <span class="summary-topic-index" style="--topic-bg:${palette.soft};--topic-ink:${palette.ink}">0${index + 1}</span>
      <div><strong>${escapeHTML(topic.topic)}</strong><p>${escapeHTML((topic.points || [])[0] || '')}</p></div>
    </div>`
  }).join('')
  const caveat = transcript ? '' : `<div class="summary-caveat">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5m0 3.2v.1M10.3 4.8 3.1 17.1A1.8 1.8 0 0 0 4.7 19.8h14.6a1.8 1.8 0 0 0 1.6-2.7L13.7 4.8a2 2 0 0 0-3.4 0Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
      <span>未取得公开字幕。本总结只基于课程简介、标签与观众讨论，不代表完整课堂内容。</span>
    </div>`
  body.innerHTML = `
    <div class="summary-latest">
      <div class="summary-topline">
        <span class="summary-subject">${escapeHTML(latest.subjectName)}</span>
        <span class="tag">${formatDuration(latest.duration)}</span>
        <time>${formatDateTime(latest.processedAt)}</time>
      </div>
      <h3>${escapeHTML(latest.title)}</h3>
      <p class="summary-oneliner">${escapeHTML(summary.oneLiner || '')}</p>
      <div class="evidence-row">
        <span class="evidence-pill ${transcript ? 'good' : 'warn'}"><i></i>${transcript ? `字幕 ${evidence.transcript.segments || 0} 段` : '正文未取得'}</span>
        <span class="evidence-pill"><i></i>弹幕 ${evidence.danmaku?.sample ?? 0} 条</span>
        <span class="evidence-pill"><i></i>评论 ${evidence.comments?.count ?? 0} 条</span>
      </div>
      <div class="summary-topics">${topics}</div>
      ${caveat}
      <div class="summary-footer">
        <button class="button" type="button" data-open-doc="${escapeHTML(latest.docPaths?.videoDoc || '')}">打开 Word 笔记</button>
        <button class="link-button" type="button" data-record-key="${escapeHTML(latest.key)}">在星图中查看</button>
      </div>
    </div>`
}

function renderActivity() {
  if (!snapshot) return
  const list = snapshot.activity || []
  $('#logCount').textContent = list.length
  const node = $('#activityList')
  if (!list.length) {
    node.innerHTML = '<li class="activity-empty">还没有观察记录</li>'
    return
  }
  node.innerHTML = list.slice(0, 18).map((item) => `
    <li class="activity-item ${escapeHTML(item.stage || '')} ${item.level === 'error' ? 'error' : ''}">
      <span class="activity-dot"></span>
      <div class="activity-copy"><span class="activity-message">${escapeHTML(item.message)}</span><span class="activity-time">${formatClock(item.time)}${item.subject ? ` · ${escapeHTML(item.subject)}` : ''}</span></div>
    </li>`).join('')
}

function renderLibrary() {
  if (!snapshot) return
  const node = $('#libraryList')
  if (!snapshot.records.length) {
    node.innerHTML = '<div class="empty-block">课程库还是空的。播放一个 B 站课程，或在右上角粘贴视频链接。</div>'
    return
  }
  node.innerHTML = snapshot.records.map((record, index) => {
    const palette = PALETTE[index % PALETTE.length]
    const hasTranscript = !!record.evidence?.transcript?.available
    return `<button type="button" class="library-item ${record.key === selectedRecordKey ? 'active' : ''}" data-record-key="${escapeHTML(record.key)}">
      <span class="library-index" style="--item-bg:${palette.soft};--item-ink:${palette.ink}">${String(index + 1).padStart(2, '0')}</span>
      <span class="library-copy">
        <span class="library-title">${escapeHTML(record.title)}</span>
        <span class="library-meta"><span>${escapeHTML(record.subjectName)}</span><i class="dot"></i><span>${formatDateTime(record.processedAt)}</span><i class="dot"></i><span>${formatDuration(record.duration)}</span></span>
      </span>
      <span class="library-evidence ${hasTranscript ? '' : 'warn'}">${hasTranscript ? '有字幕' : '正文未取得'}</span>
    </button>`
  }).join('')
}

function notePanelHTML(record, subjectRecords, paletteIndex) {
  if (!record) return '<div class="note-empty"><span>点击任意课程节点，<br>在这里查看它的笔记摘要。</span></div>'
  const palette = PALETTE[paletteIndex % PALETTE.length]
  const transcript = record.evidence?.transcript?.available
  const topics = (record.summary?.knowledge || []).slice(0, 4).map((topic, index) => {
    const color = PALETTE[(paletteIndex + index) % PALETTE.length].main
    return `<div class="note-topic" style="--topic-color:${color}"><i></i><span>${escapeHTML(topic.topic)}</span></div>`
  }).join('')
  const manualPath = subjectRecords.find((item) => item.docPaths?.manualDoc)?.docPaths?.manualDoc || ''
  return `
    <div class="note-main">
      <span class="note-eyebrow">Selected node</span>
      <div class="note-title-row">
        <span class="note-subject">${escapeHTML(record.subjectName)}</span>
        <span class="tag">${formatDuration(record.duration)}</span>
      </div>
      <h3>${escapeHTML(record.title)}</h3>
      <p class="note-oneliner">${escapeHTML(record.summary?.oneLiner || '')}</p>
      <div class="note-meta-row">
        <span class="tag ${transcript ? 'ok' : 'warn'}">${transcript ? '有讲授正文' : '正文未取得'}</span>
        <span class="tag">弹幕 ${record.evidence?.danmaku?.sample ?? 0}</span>
        <span class="tag">评论 ${record.evidence?.comments?.count ?? 0}</span>
      </div>
    </div>
    <div class="note-side">
      <span class="note-side-label">笔记主题</span>
      <div class="note-topics">${topics || '<span class="tag">暂无知识点</span>'}</div>
      ${transcript ? '' : '<div class="note-caveat">此节点只基于公开简介、标签与观众讨论，不代表完整课堂内容。</div>'}
    </div>
    <div class="note-actions">
      <button class="button button-small" style="background:${palette.ink};color:#fff" type="button" data-open-doc="${escapeHTML(record.docPaths?.videoDoc || '')}">打开 Word</button>
      <button class="button button-small button-ghost" type="button" data-open-doc="${escapeHTML(manualPath)}">学习手册</button>
    </div>`
}

function wrapChars(value, maxChars = 8, maxLines = 2, balanced = false) {
  const clean = String(value || '').replace(/\s+/g, ' ').trim()
  if (!clean) return ['—']
  if (clean.length <= maxChars) return [clean]
  if (balanced && clean.length <= maxChars * maxLines) {
    const split = Math.ceil(clean.length / 2)
    return [clean.slice(0, split), clean.slice(split)]
  }
  const lines = []
  for (let index = 0; index < clean.length && lines.length < maxLines; index += maxChars) {
    lines.push(clean.slice(index, index + maxChars))
  }
  if (clean.length > maxChars * maxLines) lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, Math.max(1, maxChars - 1))}…`
  return lines
}

function svgText(lines, x, y, cls, anchor = 'middle', lineHeight = 11) {
  const spans = lines.map((line, index) => `<tspan x="${x}" dy="${index === 0 ? 0 : lineHeight}">${escapeHTML(line)}</tspan>`).join('')
  return `<text class="${cls}" x="${x}" y="${y}" text-anchor="${anchor}">${spans}</text>`
}

function renderChart() {
  if (!snapshot) return
  const groups = new Map()
  for (const record of snapshot.records) {
    const name = record.subjectName || '未分类'
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name).push(record)
  }
  const subjects = [...groups.keys()]
  if (!selectedSubject || !groups.has(selectedSubject)) selectedSubject = subjects[0] || null
  const subjectRecords = selectedSubject ? groups.get(selectedSubject) : []
  const selectedRecord = subjectRecords.find((record) => record.key === selectedRecordKey) || subjectRecords[0] || null
  if (selectedRecord) selectedRecordKey = selectedRecord.key

  $('#subjectTabs').innerHTML = subjects.map((subject, index) => `
    <button type="button" role="tab" aria-selected="${subject === selectedSubject}" class="subject-tab ${subject === selectedSubject ? 'active' : ''}" data-subject="${escapeHTML(subject)}" style="--tab-color:${PALETTE[index % PALETTE.length].main}">
      <i></i>${escapeHTML(subject)} <span>${groups.get(subject).length}</span>
    </button>`).join('')

  const selectedIndex = subjectRecords.findIndex((record) => record.key === selectedRecordKey)
  $('#notePanel').innerHTML = notePanelHTML(selectedRecord, subjectRecords, Math.max(0, selectedIndex))

  const svg = $('#constellation')
  const W = 660
  const H = 520
  const cx = 330
  const cy = 260
  const VIDEO_R = 128
  const TOPIC_R = 218
  const defs = `
    <defs>
      <linearGradient id="rootGradient" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#237c68"/><stop offset="100%" stop-color="#113e35"/>
      </linearGradient>
    </defs>`
  const orbits = `
    <circle class="orbit" cx="${cx}" cy="${cy}" r="${VIDEO_R}"></circle>
    <circle class="orbit" cx="${cx}" cy="${cy}" r="${TOPIC_R}"></circle>`

  chartNodes = new Map()
  if (!selectedRecord) {
    svg.innerHTML = `${defs}${orbits}
      <circle cx="${cx}" cy="${cy}" r="54" fill="rgba(31,119,100,.06)" stroke="rgba(31,119,100,.25)" stroke-dasharray="4 5"></circle>
      <text class="chart-empty-title" x="${cx}" y="${cy - 2}">等待第一门课程</text>
      <text class="chart-empty-note" x="${cx}" y="${cy + 23}">打开 B 站课程，知识会在这里长成星图</text>`
    return
  }

  const videos = subjectRecords.slice(0, 5)
  const n = videos.length
  const links = []
  const nodes = []
  const selectedPalette = PALETTE[Math.max(0, selectedIndex) % PALETTE.length]
  const rootLines = wrapChars(selectedSubject, 6, 2)

  chartNodes.set('root', { videoKey: 'root', title: selectedSubject, detail: `学科中心 · ${subjectRecords.length} 门课程 · ${subjectRecords.reduce((sum, record) => sum + (record.summary?.knowledge?.length || 0), 0)} 个知识主题` })
  nodes.push(`<g class="node-group" data-node-id="root" tabindex="0" role="button" aria-label="学科 ${escapeHTML(selectedSubject)}">
    <circle class="root-halo" cx="${cx}" cy="${cy}" r="64"></circle>
    <circle class="root-disc" cx="${cx}" cy="${cy}" r="55"></circle>
    ${svgText(rootLines, cx, cy - (rootLines.length === 1 ? 2 : 7), 'root-name', 'middle', 15)}
    <text class="root-sub" x="${cx}" y="${cy + 29}" text-anchor="middle">学科 · ${subjectRecords.length} 门</text>
  </g>`)

  for (let i = 0; i < n; i++) {
    const record = videos[i]
    const palette = PALETTE[i % PALETTE.length]
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / n
    const vx = cx + Math.cos(angle) * VIDEO_R
    const vy = cy + Math.sin(angle) * VIDEO_R
    const topics = (record.summary?.knowledge || []).slice(0, 5)
    const videoId = `video:${record.key}`
    chartNodes.set(videoId, {
      videoKey: record.key,
      title: record.title,
      detail: `${record.subjectName} · ${topics.length} 个知识主题 · ${record.evidence?.transcript?.available ? '有讲授正文' : '正文未取得'}`,
    })
    const dx = vx - cx
    const dy = vy - cy
    const dist = Math.hypot(dx, dy)
    const ux = dx / dist
    const uy = dy / dist
    const sx = cx + ux * 59
    const sy = cy + uy * 59
    const ex = vx - ux * 21
    const ey = vy - uy * 21
    const midx = (sx + ex) / 2 - uy * 8
    const midy = (sy + ey) / 2 + ux * 8
    links.push(`<path class="chart-link" data-video-key="${escapeHTML(record.key)}" style="--course-color:${palette.main}" d="M${sx.toFixed(1)} ${sy.toFixed(1)} Q${midx.toFixed(1)} ${midy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}"></path>`)

    const m = topics.length
    const sector = (2 * Math.PI) / n
    const span = n === 1 ? 2 * Math.PI * 0.86 : Math.min(sector * 0.74, 1.5)
    const startAngle = n === 1 ? angle : angle - span / 2
    const topicAngles = m === 0 ? [] : m === 1
      ? [angle]
      : Array.from({ length: m }, (_, j) => startAngle + (span * j) / (m - 1))
    for (let j = 0; j < m; j++) {
      const topic = topics[j]
      const ta = topicAngles[j]
      const tx = cx + Math.cos(ta) * TOPIC_R
      const ty = cy + Math.sin(ta) * TOPIC_R
      const tdx = tx - vx
      const tdy = ty - vy
      const td = Math.hypot(tdx, tdy)
      const tux = tdx / td
      const tuy = tdy / td
      const tsx = vx + tux * 21
      const tsy = vy + tuy * 21
      const tex = tx - tux * 11
      const tey = ty - tuy * 11
      const bend = (j % 2 === 0 ? 1 : -1) * 10
      const cmx = (tsx + tex) / 2 - tuy * bend
      const cmy = (tsy + tey) / 2 + tux * bend
      links.push(`<path class="chart-link branch-link" data-video-key="${escapeHTML(record.key)}" style="--course-color:${palette.main}" d="M${tsx.toFixed(1)} ${tsy.toFixed(1)} Q${cmx.toFixed(1)} ${cmy.toFixed(1)} ${tex.toFixed(1)} ${tey.toFixed(1)}"></path>`)
      const topicId = `${record.key}|topic|${j}`
      chartNodes.set(topicId, {
        videoKey: record.key,
        title: topic.topic,
        detail: (topic.points || [])[0] || '知识主题',
      })
      const labelLines = wrapChars(topic.topic, 7, 2, true)
      let anchor = 'middle'
      let lx = tx
      let ly = ty - 16
      if (tx > cx + 32) { anchor = 'start'; lx = tx + 13; ly = ty - 2 }
      else if (tx < cx - 32) { anchor = 'end'; lx = tx - 13; ly = ty - 2 }
      else if (ty <= cy) { anchor = 'middle'; lx = tx; ly = ty - 17 }
      else { anchor = 'middle'; lx = tx; ly = ty + 23 }
      nodes.push(`<g class="node-group topic-node" data-node-id="${escapeHTML(topicId)}" tabindex="0" role="button" aria-label="知识点 ${escapeHTML(topic.topic)}" style="--course-color:${palette.main}">
        <circle class="topic-halo" cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="13"></circle>
        <circle class="topic-ring" cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="7.5"></circle>
        <circle class="topic-dot" cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="3"></circle>
        ${svgText(labelLines, lx.toFixed(1), ly.toFixed(1), 'topic-label', anchor, 10.5)}
      </g>`)
    }

    const titleLines = wrapChars(record.title, 8, 2)
    nodes.push(`<g class="node-group course-node ${record.key === selectedRecordKey ? 'is-selected' : ''}" data-node-id="${escapeHTML(videoId)}" tabindex="0" role="button" aria-label="课程 ${escapeHTML(record.title)}" style="--course-color:${palette.main}">
      <circle class="course-halo" cx="${vx.toFixed(1)}" cy="${vy.toFixed(1)}" r="25"></circle>
      <circle class="course-ring" cx="${vx.toFixed(1)}" cy="${vy.toFixed(1)}" r="17"></circle>
      <path class="course-icon" d="M${(vx - 3.9).toFixed(1)} ${(vy - 5.2).toFixed(1)} L${(vx + 5.2).toFixed(1)} ${vy.toFixed(1)} L${(vx - 3.9).toFixed(1)} ${(vy + 5.2).toFixed(1)} Z"></path>
      ${svgText(titleLines, vx.toFixed(1), (vy + 34).toFixed(1), 'course-label', 'middle', 11)}
      <text class="course-sub" x="${vx.toFixed(1)}" y="${(vy + 34 + titleLines.length * 11).toFixed(1)}" text-anchor="middle">P${record.page} · ${topics.length} 个主题</text>
    </g>`)
  }

  svg.innerHTML = `${defs}${orbits}${links.join('')}${nodes.join('')}`
  bindChartEvents()
}

function bindChartEvents() {
  const svg = $('#constellation')
  const tooltip = $('#chartTooltip')
  const shell = svg.closest('.chart-shell')
  const focusBranch = (key) => {
    if (!key || key === 'root') {
      svg.classList.remove('has-focus')
      $$('[data-video-key]', svg).forEach((node) => node.classList.remove('is-hot'))
      return
    }
    svg.classList.add('has-focus')
    $$('[data-video-key]', svg).forEach((node) => node.classList.toggle('is-hot', node.dataset.videoKey === key))
    const selectedNode = $$('.course-node', svg).find((node) => chartNodes.get(node.dataset.nodeId)?.videoKey === key)
    selectedNode?.classList.add('is-hot')
    $$('.topic-node', svg).forEach((node) => node.classList.toggle('is-hot', chartNodes.get(node.dataset.nodeId)?.videoKey === key))
  }
  const showTip = (element, event) => {
    const info = chartNodes.get(element.dataset.nodeId)
    if (!info) return
    tooltip.innerHTML = `<strong>${escapeHTML(info.title)}</strong>${escapeHTML(info.detail)}`
    tooltip.hidden = false
    const rect = shell.getBoundingClientRect()
    const x = Math.min(rect.width - 250, Math.max(10, event.clientX - rect.left + 14))
    const y = Math.min(rect.height - 78, Math.max(10, event.clientY - rect.top + 14))
    tooltip.style.left = `${x}px`
    tooltip.style.top = `${y}px`
  }
  for (const element of $$('[data-node-id]', svg)) {
    const info = chartNodes.get(element.dataset.nodeId)
    element.addEventListener('pointerenter', (event) => { focusBranch(info?.videoKey); showTip(element, event) })
    element.addEventListener('pointermove', (event) => showTip(element, event))
    element.addEventListener('pointerleave', () => {
      tooltip.hidden = true
      svg.classList.remove('has-focus')
      $$('.is-hot', svg).forEach((node) => node.classList.remove('is-hot'))
    })
    element.addEventListener('click', () => focusRecord(info?.videoKey))
    element.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); focusRecord(info?.videoKey) }
    })
  }
}

function focusRecord(key, options = {}) {
  if (!key || key === 'root') return
  const record = snapshot?.records.find((item) => item.key === key)
  if (!record) return
  selectedRecordKey = key
  selectedSubject = record.subjectName
  renderChart()
  renderLibrary()
  if (options.scroll) $('#mapCard').scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function renderAll() {
  if (!snapshot) return
  document.title = `${snapshot.control.enabled ? '● 守候中' : '已暂停'} · 课记`
  renderControls()
  renderStats()
  renderNow()
  renderSummary()
  renderLibrary()
  renderActivity()
  renderChart()
  $('#appVersion').textContent = snapshot.app.version
  $('#footerPath').textContent = snapshot.generation.outputDir.split('/').slice(-2).join(' / ')
  $('#footerPath').title = snapshot.generation.outputDir
}

function applySnapshot(next) {
  if (!next) return
  snapshot = next
  const types = new Set(snapshot.records.map((record) => record.subjectName))
  if (selectedSubject && !types.has(selectedSubject)) { selectedSubject = null; selectedRecordKey = null }
  if (!selectedRecordKey && snapshot.records.length) {
    selectedRecordKey = snapshot.records[0].key
    selectedSubject = snapshot.records[0].subjectName
  }
  renderAll()
}

async function refresh() {
  try {
    const payload = await request('/api/state')
    applySnapshot(payload.data)
  } catch { setConnection(false) }
}

function connectEvents() {
  if (eventSource) eventSource.close()
  eventSource = new EventSource('/api/events')
  eventSource.onopen = () => setConnection(true)
  eventSource.onerror = () => setConnection(false)
  eventSource.addEventListener('snapshot', (event) => {
    try { applySnapshot(JSON.parse(event.data)) } catch { /* ignore malformed */ }
  })
  eventSource.addEventListener('activity', (event) => {
    if (!snapshot) return
    try {
      const entry = JSON.parse(event.data)
      const first = snapshot.activity[0]
      if (!first || first.time !== entry.time || first.message !== entry.message) {
        snapshot.activity.unshift(entry)
        if (snapshot.activity.length > 30) snapshot.activity.length = 30
        renderActivity()
      }
    } catch { /* ignore */ }
  })
}

async function toggleMonitor() {
  if (!snapshot || ui.controlBusy) return
  const enabled = !snapshot.control.enabled
  ui.controlBusy = true
  renderControls()
  try {
    const payload = await request('/api/control', { method: 'POST', body: { enabled } })
    applySnapshot(payload.data)
    toast(enabled ? '自动监控已开启' : '自动监控已暂停')
  } catch (error) {
    toast(`设置失败：${error.message}`, 'error')
  } finally {
    ui.controlBusy = false
    renderControls()
  }
}

async function commitInterval(seconds) {
  const value = Math.max(2, Math.min(60, Math.round(Number(seconds) || 10)))
  draggingInterval = false
  updateIntervalUi(value)
  ui.controlBusy = true
  try {
    const payload = await request('/api/control', { method: 'POST', body: { pollIntervalMs: value } })
    applySnapshot(payload.data)
    toast(`轮询间隔已改为每 ${value} 秒`)
  } catch (error) {
    toast(`调整失败：${error.message}`, 'error')
    await refresh()
  } finally {
    ui.controlBusy = false
    renderControls()
  }
}

async function pollNow() {
  if (ui.pollBusy || snapshot?.control.polling) return
  ui.pollBusy = true
  renderControls()
  try {
    const payload = await request('/api/poll', { method: 'POST', body: {} })
    applySnapshot(payload.data)
    const outcome = payload.result?.outcome
    if (outcome === 'skipped') toast('当前视频已处理，课记保持静默')
    else if (outcome === 'ignored') toast('当前内容不是知识课程，已忽略')
    else if (outcome === 'silent') toast('当前前台没有可识别的 B 站视频')
    else if (outcome === 'observing') toast('已发现新视频，等待下一次稳定确认')
    else if (outcome === 'failed' || payload.result?.ok === false) toast('本轮处理没有完成，详情见轮询轨迹', 'error')
    else toast('本轮观察完成')
  } catch (error) {
    toast(`观察失败：${error.message}`, 'error')
  } finally {
    ui.pollBusy = false
    renderControls()
  }
}

async function submitManual(event) {
  event.preventDefault()
  if (ui.manualBusy) return
  const input = $('#manualUrl')
  const url = input.value.trim()
  if (!/bilibili\.com\/video\/BV[0-9A-Za-z]{10}/.test(url)) {
    toast('请输入包含 BV 号的 B 站视频链接', 'error')
    input.focus()
    return
  }
  ui.manualBusy = true
  const button = $('#manualForm button')
  button.disabled = true
  button.textContent = '整理中…'
  try {
    const payload = await request('/api/scan', { method: 'POST', body: { url } })
    applySnapshot(payload.data)
    input.value = ''
    const result = payload.result || {}
    if (result.outcome === 'skipped') toast('这门课程已经在知识库中，保持静默')
    else if (result.outcome === 'ignored') toast('该视频被判定为非课程内容')
    else if (result.ok === false) toast(`整理失败：${result.error || '请稍后重试'}`, 'error')
    else toast('课程笔记已整理完成')
  } catch (error) {
    toast(`添加失败：${error.message}`, 'error')
  } finally {
    ui.manualBusy = false
    button.disabled = false
    button.textContent = '添加课程'
  }
}

async function openDoc(path, reveal = false) {
  if (!path) { toast('这个文档路径不可用', 'error'); return }
  try {
    await request('/api/open', { method: 'POST', body: { path, reveal } })
    toast(reveal ? '已在 Finder 中显示' : '已打开文档')
  } catch (error) {
    toast(`打开失败：${error.message}`, 'error')
  }
}

function openSettings() {
  if (!snapshot) return
  const llm = snapshot.settings.llm
  $('#llmMode').value = llm.mode
  $('#llmApi').value = llm.api
  $('#llmBaseUrl').value = llm.baseUrl || ''
  $('#llmModel').value = llm.model || ''
  $('#llmApiKey').value = ''
  $('#keyStatus').textContent = llm.hasApiKey ? (llm.envFallback ? '· 已从环境变量读取' : '· 已保存') : '· 尚未配置'
  $('#llmApiKey').placeholder = llm.hasApiKey ? '已保存；留空表示保持不变' : '输入 API Key'
  $('#engineFallback').hidden = true
  syncAiFields()
  const dialog = $('#settingsDialog')
  if (typeof dialog.showModal === 'function') dialog.showModal()
  else dialog.setAttribute('open', '')
}

function closeSettings() {
  const dialog = $('#settingsDialog')
  if (typeof dialog.close === 'function') dialog.close()
  else dialog.removeAttribute('open')
}

function syncAiFields() {
  const ai = $('#llmMode').value === 'ai'
  $('#aiFields').hidden = !ai
  $('#clearKeyButton').hidden = !snapshot?.settings?.llm?.hasApiKey
  if (ai && snapshot?.generation?.engine?.fallbackReason) {
    const warning = $('#engineFallback')
    warning.hidden = false
    warning.textContent = snapshot.generation.engine.fallbackReason
  }
}

async function saveSettings(event) {
  event.preventDefault()
  if (ui.savingSettings) return
  const mode = $('#llmMode').value
  const api = $('#llmApi').value
  const baseUrl = $('#llmBaseUrl').value.trim()
  const model = $('#llmModel').value.trim()
  const apiKey = $('#llmApiKey').value.trim()
  if (mode === 'ai' && !apiKey && !snapshot.settings.llm.hasApiKey) {
    toast('选择 AI 增强时请填写 API Key', 'error')
    $('#llmApiKey').focus()
    return
  }
  if (mode === 'ai' && (!baseUrl || !model)) {
    toast('请填写 AI 接口地址与模型名称', 'error')
    return
  }
  ui.savingSettings = true
  try {
    const llm = { mode, api, baseUrl, model, ...(apiKey ? { apiKey } : {}) }
    const payload = await request('/api/llm', { method: 'POST', body: { llm } })
    applySnapshot(payload.data)
    closeSettings()
    toast(mode === 'ai' ? '已启用 AI 增强' : '已切换为本地提炼')
  } catch (error) {
    toast(`保存失败：${error.message}`, 'error')
  } finally {
    ui.savingSettings = false
  }
}

async function clearKey() {
  try {
    const payload = await request('/api/llm', { method: 'POST', body: { llm: { mode: 'local', clearApiKey: true } } })
    applySnapshot(payload.data)
    closeSettings()
    toast('已清除保存的 API Key')
  } catch (error) {
    toast(`清除失败：${error.message}`, 'error')
  }
}

function init() {
  $('#monitorToggle').addEventListener('click', toggleMonitor)
  $('#pollNow').addEventListener('click', pollNow)
  $('#manualForm').addEventListener('submit', submitManual)
  $('#intervalRange').addEventListener('input', (event) => {
    draggingInterval = true
    updateIntervalUi(event.target.value)
  })
  $('#intervalRange').addEventListener('change', (event) => commitInterval(event.target.value))
  $('#intervalPresets').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-seconds]')
    if (button) commitInterval(button.dataset.seconds)
  })
  $('#settingsButton').addEventListener('click', openSettings)
  $('#settingsClose').addEventListener('click', closeSettings)
  $('#settingsCancel').addEventListener('click', closeSettings)
  $('#settingsForm').addEventListener('submit', saveSettings)
  $('#llmMode').addEventListener('change', syncAiFields)
  $('#clearKeyButton').addEventListener('click', clearKey)
  $('#settingsDialog').addEventListener('click', (event) => {
    if (event.target === $('#settingsDialog')) closeSettings()
  })
  document.addEventListener('click', (event) => {
    const openButton = event.target.closest('[data-open-doc]')
    if (openButton) { openDoc(openButton.dataset.openDoc); return }
    const subjectButton = event.target.closest('[data-subject]')
    if (subjectButton) {
      selectedSubject = subjectButton.dataset.subject
      selectedRecordKey = null
      renderChart()
      renderLibrary()
      return
    }
    const recordButton = event.target.closest('[data-record-key]')
    if (recordButton) focusRecord(recordButton.dataset.recordKey, { scroll: true })
  })
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && $('#settingsDialog').open) closeSettings()
  })
  connectEvents()
  refresh()
  setInterval(updateCountdown, 180)
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init)
else init()
