const $ = (selector, root = document) => root.querySelector(selector)
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]

const HISTORY_PALETTE = [
  ['#f2f2f0', '#555555'],
  ['#efefed', '#666666'],
  ['#f4f4f2', '#4f4f4f'],
  ['#ededeb', '#666666'],
  ['#f1f1ef', '#555555'],
]

let state = null
let displayedJob = null
let lastSerialized = ''
let submitting = false
let toastTimer = null

const escapeHTML = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]))

function toast(message, type = 'normal') {
  const node = $('#toast')
  node.textContent = message
  node.className = `toast show${type === 'error' ? ' error' : ''}`
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { node.className = 'toast' }, 3200)
}

async function api(path, options = {}) {
  const init = {
    ...options,
    headers: { 'Content-Type': 'application/json', 'X-Bili-App': '1', ...(options.headers || {}) },
  }
  if (init.body && typeof init.body !== 'string') init.body = JSON.stringify(init.body)
  const response = await fetch(path, init)
  let payload = null
  try { payload = await response.json() } catch { /* ignore */ }
  if (!response.ok || payload?.ok === false) throw new Error(payload?.error || `请求失败（${response.status}）`)
  return payload
}

function parseDate(value) {
  if (!value) return null
  const normalized = String(value).replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
  const date = new Date(normalized)
  return Number.isNaN(date.getTime()) ? null : date
}

function formatDate(value) {
  const date = parseDate(value)
  if (!date) return ''
  return date.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

function setConnection(online) {
  const node = $('#connection')
  node.classList.toggle('online', online)
  node.classList.toggle('offline', !online)
  $('span', node).textContent = online ? '本地服务在线' : '连接已断开'
}

function stepStatus(job, index) {
  if (job.status === 'done') return 'done'
  if (job.status === 'error') {
    const progress = Number(job.progress) || 0
    const doneThresholds = [20, 65, 96, 100]
    if (progress >= doneThresholds[index]) return 'done'
    const errorStep = progress < 20 ? 0 : progress < 65 ? 1 : progress < 96 ? 2 : 3
    return index === errorStep ? 'error' : index < errorStep ? 'done' : ''
  }
  let active = 0
  if (['queued', 'starting', 'download'].includes(job.stage)) active = 0
  else if (job.stage === 'transcribe') active = 1
  else if (['transcript_saved', 'note'].includes(job.stage)) active = 2
  else if (job.stage === 'note_saved') active = 3
  if (index < active) return 'done'
  if (index === active) return job.status === 'queued' ? '' : 'active'
  return ''
}

function renderSteps(job) {
  for (const step of $$('.step')) {
    const index = Number(step.dataset.step)
    const status = stepStatus(job, index)
    step.classList.toggle('done', status === 'done')
    step.classList.toggle('active', status === 'active')
    step.classList.toggle('error', status === 'error')
    const dot = $('.step-dot', step)
    dot.textContent = status === 'done' ? '✓' : status === 'error' ? '!' : String(index + 1)
  }
}

function renderJob(job) {
  displayedJob = job
  const pill = $('#statusPill')
  const pillText = $('span', pill)
  if (!job) {
    $('#jobTitle').textContent = '等待你发送一个链接'
    pill.className = 'status-pill idle'
    pillText.textContent = '待机'
    $('#jobEmpty').hidden = false
    $('#jobBody').hidden = true
    return
  }
  $('#jobEmpty').hidden = true
  $('#jobBody').hidden = false
  const title = job.title || (['queued', 'processing'].includes(job.status) ? '正在读取视频信息…' : job.url)
  $('#jobTitle').textContent = title
  if (job.status === 'done') {
    pill.className = 'status-pill success'
    pillText.textContent = '已保存'
  } else if (job.status === 'error') {
    pill.className = 'status-pill error'
    pillText.textContent = '处理失败'
  } else if (job.status === 'queued') {
    pill.className = 'status-pill queued'
    pillText.textContent = '排队中'
  } else {
    pill.className = 'status-pill working'
    pillText.textContent = '处理中'
  }
  $('#jobUrl').textContent = job.url || ''

  const metaItems = []
  if (job.subject) metaItems.push(`<span id="jobSubject" class="meta-badge subject">${escapeHTML(job.subject)}</span>`)
  if (job.author) metaItems.push(`<span class="meta-badge">${escapeHTML(job.author)}</span>`)
  if (job.duration) metaItems.push(`<span class="meta-badge">${escapeHTML(job.duration)}</span>`)
  const metaRow = $('#jobMetaRow')
  metaRow.innerHTML = metaItems.join('')
  metaRow.hidden = !metaItems.length

  const progress = Math.max(0, Math.min(100, Number(job.progress) || 0))
  const fill = $('#progressFill')
  fill.style.width = `${job.status === 'error' ? Math.max(progress, 8) : progress}%`
  fill.classList.toggle('error', job.status === 'error')
  renderSteps(job)
  $('#stageLabel').textContent = job.status === 'error' ? job.error || job.stage_label || '处理失败' : job.stage_label || '准备中'
  $('#stagePercent').textContent = `${Math.round(progress)}%`

  const queuedNote = $('#queuedNote')
  if (job.status === 'queued') {
    queuedNote.hidden = false
    queuedNote.textContent = state?.queuedCount ? `正在排队，前面还有 ${state.queuedCount} 个链接。` : '已加入处理队列。'
  } else if (state?.queuedCount > 0 && job.status === 'processing') {
    queuedNote.hidden = false
    queuedNote.textContent = `后面还有 ${state.queuedCount} 个链接在排队。`
  } else {
    queuedNote.hidden = true
  }

  const errorBox = $('#errorBox')
  errorBox.hidden = job.status !== 'error'
  errorBox.textContent = job.status === 'error' ? `没有完成：${job.error || '请稍后重试。'}` : ''

  const logDetails = $('#logDetails')
  const logs = job.logs || []
  logDetails.hidden = !logs.length || job.status === 'done'
  $('#jobLogs').textContent = logs.join('\n')

  const resultBox = $('#resultBox')
  const done = job.status === 'done' && job.note_path
  resultBox.hidden = !done
  if (done) {
    $('#resultSubtitle').textContent = [job.subject && `学科：${job.subject}`, job.author, job.duration && `时长 ${job.duration}`].filter(Boolean).join(' · ') || '逐字稿与知识笔记都已生成'
    $('#notePath').textContent = job.note_path
    $('#transcriptPath').textContent = job.transcript_path || ''
    $('#notePath').title = job.note_path
    $('#transcriptPath').title = job.transcript_path || ''
  }
}

function renderHistory(history) {
  $('#historyCount').textContent = history.length
  const list = $('#historyList')
  if (!history.length) {
    list.innerHTML = '<div class="empty-history">还没有保存过笔记。发送第一条链接试试。</div>'
    return
  }
  list.innerHTML = history.slice(0, 8).map((item, index) => {
    const colors = HISTORY_PALETTE[index % HISTORY_PALETTE.length]
    const status = item.status === 'error' ? '失败' : '已保存'
    const meta = [item.subject, item.author, formatDate(item.finished_at), status].filter(Boolean)
    return `<div class="history-item">
      <span class="history-index" style="--history-bg:${colors[0]};--history-ink:${colors[1]}">${String(index + 1).padStart(2, '0')}</span>
      <div class="history-copy">
        <span class="history-title" title="${escapeHTML(item.title || item.url)}">${escapeHTML(item.title || item.url)}</span>
        <span class="history-meta">${meta.map((part) => `<span>${escapeHTML(part)}</span>`).join('<i></i>')}</span>
      </div>
      <div class="history-actions">
        ${item.note_path ? `<button type="button" class="mini-button primary" data-history-action="open" data-history-index="${index}" data-kind="note">打开笔记</button>` : ''}
        ${item.transcript_path ? `<button type="button" class="mini-button" data-history-action="open" data-history-index="${index}" data-kind="transcript">逐字稿</button>` : ''}
      </div>
    </div>`
  }).join('')
}

function render(next) {
  state = next
  const job = state.current || state.history?.[0] || null
  renderJob(job)
  renderHistory(state.history || [])
  if (state.vault) {
    $('#vaultPill').title = state.vault
    $('#vaultPill').textContent = `Obsidian · ${state.vaultName || '本地库'}`
    $('#vaultPath').textContent = `保存到 ${state.vault}`
  }
}

function applyState(next) {
  const previous = state?.current
  const serialized = JSON.stringify(next)
  state = next
  if (previous && next.current && previous.id === next.current.id) {
    if (previous.status === 'processing' && next.current.status === 'done') toast('知识笔记已保存到 Obsidian')
    if (previous.status === 'processing' && next.current.status === 'error') toast('这次处理没有完成，请查看错误信息', 'error')
  }
  if (serialized === lastSerialized) return
  lastSerialized = serialized
  render(next)
}

async function refresh() {
  try {
    const payload = await api('/api/state')
    if (!payload.ok) throw new Error('状态异常')
    setConnection(true)
    applyState(payload)
  } catch {
    setConnection(false)
  }
}

async function submitLink(event) {
  event.preventDefault()
  if (submitting) return
  const input = $('#linkInput')
  const value = input.value.trim()
  if (!/BV[0-9A-Za-z]{10}|https?:\/\/b23\.tv\/[A-Za-z0-9_-]+/i.test(value)) {
    toast('没有找到 B 站链接，请粘贴 BV 链接或 b23.tv 分享链接', 'error')
    input.focus()
    return
  }
  submitting = true
  const button = $('#submitButton')
  const label = $('span', button)
  button.disabled = true
  label.textContent = '发送中…'
  try {
    const payload = await api('/api/submit', { method: 'POST', body: { text: value } })
    input.value = ''
    toast(payload.job?.status === 'queued' ? '链接已排队，前面任务完成后会自动处理' : '链接已收到，正在后台处理')
    lastSerialized = ''
    applyState(payload.data)
  } catch (error) {
    toast(`发送失败：${error.message}`, 'error')
  } finally {
    submitting = false
    button.disabled = false
    label.textContent = '生成 Obsidian 笔记'
  }
}

async function openTarget(path, mode) {
  if (!path) {
    toast('这个文件路径不可用', 'error')
    return
  }
  try {
    await api('/api/open', { method: 'POST', body: { path, mode: mode || 'open' } })
    toast(mode === 'reveal' ? '已在 Finder 中显示' : mode === 'obsidian' ? '正在用 Obsidian 打开' : '正在打开文件')
  } catch (error) {
    toast(`打开失败：${error.message}`, 'error')
  }
}

function init() {
  $('#linkForm').addEventListener('submit', submitLink)
  $('#linkInput').addEventListener('input', () => {
    $('#clearButton').style.opacity = $('#linkInput').value ? '1' : '.75'
  })
  $('#linkInput').addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') submitLink(event)
  })
  $('#clearButton').addEventListener('click', () => {
    $('#linkInput').value = ''
    $('#linkInput').focus()
  })
  $('#resultBox').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action="open"]')
    if (!button || !displayedJob) return
    const path = button.dataset.target === 'transcript' ? displayedJob.transcript_path : displayedJob.note_path
    openTarget(path, button.dataset.mode)
  })
  $('#historyList').addEventListener('click', (event) => {
    const button = event.target.closest('[data-history-action="open"]')
    if (!button) return
    const item = state?.history?.[Number(button.dataset.historyIndex)]
    if (!item) return
    openTarget(button.dataset.kind === 'transcript' ? item.transcript_path : item.note_path, 'obsidian')
  })
  refresh()
  setInterval(() => { if (!document.hidden) refresh() }, 700)
  setInterval(() => { if (document.hidden) refresh() }, 2200)
  $('#linkInput').focus()
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init)
else init()
