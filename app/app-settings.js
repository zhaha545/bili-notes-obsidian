import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const APP_ID = 'keji-course-notes'
export const DEFAULT_PORT = 47831

export function settingsPath(home = homedir()) {
  return join(home, 'Library', 'Application Support', 'KeJi', 'settings.json')
}

export function defaultSettings() {
  return {
    enabled: true,
    pollIntervalMs: 10,
    captureBrowserTabs: true,
    captureClipboard: true,
    llm: {
      mode: 'local',
      api: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: '',
    },
  }
}

function normalize(raw) {
  const base = defaultSettings()
  if (!raw || typeof raw !== 'object') return base
  const settings = {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    pollIntervalMs: Number.isFinite(Number(raw.pollIntervalMs)) && Number(raw.pollIntervalMs) >= 2 && Number(raw.pollIntervalMs) <= 300
      ? Math.round(Number(raw.pollIntervalMs))
      : base.pollIntervalMs,
    captureBrowserTabs: typeof raw.captureBrowserTabs === 'boolean' ? raw.captureBrowserTabs : base.captureBrowserTabs,
    captureClipboard: typeof raw.captureClipboard === 'boolean' ? raw.captureClipboard : base.captureClipboard,
    llm: { ...base.llm, ...(raw.llm && typeof raw.llm === 'object' ? raw.llm : {}) },
  }
  if (!['local', 'ai'].includes(settings.llm.mode)) settings.llm.mode = 'local'
  if (!['openai', 'anthropic'].includes(settings.llm.api)) settings.llm.api = 'openai'
  for (const key of ['baseUrl', 'model', 'apiKey']) {
    settings.llm[key] = typeof settings.llm[key] === 'string' ? settings.llm[key].trim() : ''
  }
  return settings
}

export class AppSettings {
  constructor(file = settingsPath()) {
    this.file = file
    this.data = this.load()
  }

  load() {
    try {
      return normalize(JSON.parse(readFileSync(this.file, 'utf8')))
    } catch {
      return normalize(null)
    }
  }

  save() {
    mkdirSync(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp.${process.pid}`
    writeFileSync(tmp, JSON.stringify(this.data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
    try { chmodSync(tmp, 0o600) } catch { /* best effort */ }
    renameSync(tmp, this.file)
  }

  update(patch = {}) {
    if (typeof patch.enabled === 'boolean') this.data.enabled = patch.enabled
    if (typeof patch.captureBrowserTabs === 'boolean') this.data.captureBrowserTabs = patch.captureBrowserTabs
    if (typeof patch.captureClipboard === 'boolean') this.data.captureClipboard = patch.captureClipboard
    if (patch.pollIntervalMs !== undefined) {
      const value = Number(patch.pollIntervalMs)
      if (!Number.isFinite(value) || value < 2 || value > 300) {
        throw new Error('轮询间隔必须在 2 到 300 秒之间')
      }
      this.data.pollIntervalMs = Math.round(value)
    }
    if (patch.llm && typeof patch.llm === 'object') {
      const next = { ...patch.llm }
      if (typeof next.apiKey === 'string' && !next.apiKey.trim()) delete next.apiKey
      if (next.clearApiKey === true) {
        this.data.llm.apiKey = ''
        delete next.clearApiKey
      }
      for (const key of ['mode', 'api', 'baseUrl', 'model', 'apiKey']) {
        if (next[key] !== undefined) this.data.llm[key] = typeof next[key] === 'string' ? next[key].trim() : next[key]
      }
      if (!['local', 'ai'].includes(this.data.llm.mode)) throw new Error('总结引擎只能是 local 或 ai')
      if (!['openai', 'anthropic'].includes(this.data.llm.api)) throw new Error('AI 接口协议不受支持')
      if (this.data.llm.baseUrl) {
        try { new URL(this.data.llm.baseUrl) } catch { throw new Error('AI 接口地址不是合法 URL') }
      }
      this.data.llm = normalize({ ...this.data, llm: this.data.llm }).llm
    }
    this.save()
    return this.data
  }

  publicView() {
    const key = this.data.llm.apiKey || process.env.COURSE_APP_LLM_API_KEY || ''
    return {
      enabled: this.data.enabled,
      pollIntervalMs: this.data.pollIntervalMs,
      captureBrowserTabs: this.data.captureBrowserTabs,
      captureClipboard: this.data.captureClipboard,
      llm: {
        mode: this.data.llm.mode,
        api: this.data.llm.api,
        baseUrl: this.data.llm.baseUrl,
        model: this.data.llm.model,
        hasApiKey: Boolean(key),
        envFallback: !this.data.llm.apiKey && Boolean(process.env.COURSE_APP_LLM_API_KEY),
      },
    }
  }

  effectiveLlmConfig() {
    const llm = this.data.llm
    const envKey = process.env.COURSE_APP_LLM_API_KEY || ''
    return {
      ...llm,
      apiKey: llm.apiKey || (llm.mode === 'ai' ? envKey : ''),
      model: llm.mode === 'ai' ? (llm.model || process.env.COURSE_APP_LLM_MODEL || 'deepseek-chat') : llm.model,
      baseUrl: llm.mode === 'ai' ? (llm.baseUrl || process.env.COURSE_APP_LLM_BASE_URL || '') : llm.baseUrl,
      api: llm.api || process.env.COURSE_APP_LLM_API || 'openai',
    }
  }
}
