import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'

export const DEFAULTS = {
  enabled: true,
  pollIntervalMs: 10000,
  stablePolls: 2,
  outputDir: null,
  sessionCwd: null,
  autoCreateSession: true,
  provider: null,
  model: null,
  maxTokens: 4096,
  fetchContent: true,
  maxTranscriptChars: 120000,
  maxDanmaku: 180,
  maxComments: 20,
  maxRetry: 3,
}

export function resolveConfig(raw = {}) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('dsh-video-coursemap: 配置必须是对象')
  }
  const config = { ...DEFAULTS }
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue
    if (!(key in DEFAULTS)) throw new Error(`dsh-video-coursemap: 未知配置项 "${key}"`)
    config[key] = value
  }
  for (const key of ['pollIntervalMs', 'stablePolls', 'maxTokens', 'maxTranscriptChars', 'maxDanmaku', 'maxComments', 'maxRetry']) {
    if (!Number.isInteger(config[key]) || config[key] <= 0) {
      throw new Error(`dsh-video-coursemap: ${key} 必须是正整数`)
    }
  }
  if (config.pollIntervalMs < 1000) throw new Error('dsh-video-coursemap: pollIntervalMs 不能小于 1000')
  for (const key of ['enabled', 'autoCreateSession', 'fetchContent']) {
    if (typeof config[key] !== 'boolean') throw new Error(`dsh-video-coursemap: ${key} 必须是布尔值`)
  }
  for (const key of ['provider', 'model']) {
    if (config[key] !== null && (typeof config[key] !== 'string' || !config[key].trim())) {
      throw new Error(`dsh-video-coursemap: ${key} 必须是 null 或非空字符串`)
    }
  }
  const home = homedir()
  config.outputDir = config.outputDir == null ? resolve(home, '课程知识地图') : resolve(String(config.outputDir))
  config.sessionCwd = config.sessionCwd == null ? home : resolve(String(config.sessionCwd))
  if (!isAbsolute(config.outputDir) || !isAbsolute(config.sessionCwd)) {
    throw new Error('dsh-video-coursemap: 输出目录与会话目录必须是绝对路径')
  }
  return config
}
