import { BilibiliClient } from './bilibili.js'
import { resolveConfig } from './config.js'
import { DocsStore, findPython } from './docs.js'
import { createLlmClient } from './llm.js'
import { createObserver } from './observer.js'
import { createPipeline } from './pipeline.js'
import { SessionDelivery } from './session.js'
import { StateStore } from './state.js'

export const name = 'dsh-video-coursemap'
export const inject = ['llm', 'tools']

function statusMessage(status) {
  const lines = [
    '视频课程知识地图 Agent 2.1 状态：',
    `- 启用：${status.enabled}`,
    `- 输出目录：${status.outputDir}`,
    `- 平台检测：${status.platformSupported ? 'macOS 前台浏览器可用' : '当前平台不支持实时前台观察'}`,
    `- Word 转换：${status.pythonReady ? '就绪' : '未就绪（缺少带 python-docx 的 Python）'}`,
    `- 新会话交付：${status.sessionDeliveryReady ? '可用' : '不可用'}`,
    `- 记忆工具：${status.memoryToolVisible ? '可见' : '不可见（交付会话可能无法写入记忆）'}`,
    `- 学科数：${status.subjects.length}`,
    ...status.subjects.map((s) => `  · ${s.subject}（${s.videos} 个视频）`),
  ]
  if (status.lastObservation?.title) {
    lines.push(`- 最近前台标题：${status.lastObservation.title}`)
  }
  if (status.recentVideos.length) {
    lines.push('- 最近处理：')
    for (const item of status.recentVideos.slice(0, 6)) {
      lines.push(`  · ${item.title || item.key}｜${item.subject || '未分类'}｜${item.status}/${item.delivery}${item.error ? `｜${item.error}` : ''}`)
    }
  }
  if (status.monitorError) lines.push(`- 观察提示：${status.monitorError}`)
  return lines.join('\n')
}

function doctorMessage(result) {
  return [
    '课程助手诊断：',
    `- 平台前台读取：${result.platformSupported ? '支持' : '不支持'}`,
    `- 最近观察结果：${result.observationReason}${result.observationError ? `（${result.observationError.slice(0, 200)}）` : ''}`,
    result.browser ? `- 前台浏览器：${result.browser}` : '',
    result.videoUrl ? `- 当前视频：${result.videoUrl}` : '',
    `- Word 转换 Python：${result.pythonReady ? '可用' : '不可用'}`,
    `- 新会话控制器：${result.sessionDeliveryReady ? '可用' : '不可用'}`,
    `- memory 工具：${result.memoryToolVisible ? '可见' : '不可见'}`,
    `- 知识地图目录：${result.outputDir}`,
    `- 交付会话目录：${result.sessionCwd}`,
    result.observationReason === 'permission'
      ? '修复：在「系统设置 → 隐私与安全性 → 自动化」中允许 DSH 控制所用浏览器，然后重试。'
      : '',
  ].filter(Boolean).join('\n')
}

function scanMessage(result, docs) {
  if (!result.ok) return `处理失败：${result.error || result.message || '未知错误'}`
  if (result.outcome === 'skipped') return result.message || `「${result.key}」已处理，保持静默。`
  if (result.outcome === 'ignored') return `已判定「${result.title}」不是知识课程，保持静默。`
  if (result.outcome === 'observing' || result.outcome === 'silent' || result.outcome === 'busy' || result.outcome === 'disabled') {
    return `当前静默：${result.outcome}${result.reason ? `（${result.reason}）` : ''}`
  }
  const doc = result.paths?.videoDoc
  const lines = [
    `已生成「${result.subject}」课程笔记：${result.title || result.key}`,
    doc ? `- 单课 Word：${doc}` : '',
    result.paths?.manualDoc ? `- 学科手册：${docs.relativePath(result.paths.manualDoc)}` : '',
  ].filter(Boolean)
  if (result.outcome === 'generated-delivery-failed') {
    lines.push(`- 新会话交付失败：${result.error || '稍后自动重试'}`)
  } else if (result.sessionId) {
    lines.push(`- 新会话：${result.sessionId}（Word 交付和记忆记录由该会话完成）`)
  }
  return lines.join('\n')
}

export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)
  const stateDir = config.outputDir + '/.state'
  const state = new StateStore(stateDir)
  const pythonPath = findPython()
  const docs = new DocsStore({ outputDir: config.outputDir, pythonPath })
  const observer = createObserver()
  const bili = new BilibiliClient()
  const llm = createLlmClient(ctx, config)
  const delivery = new SessionDelivery({ ctx, config, docs })
  const pipeline = createPipeline({ ctx, config, state, docs, observer, bili, llm, delivery })

  ctx.effect(() => {
    const interval = setInterval(() => {
      pipeline.tick().catch((error) => console.error('[dsh-video-coursemap] 观察异常：', error))
    }, config.pollIntervalMs)
    const startup = setTimeout(() => {
      pipeline.tick().catch((error) => console.error('[dsh-video-coursemap] 首次观察异常：', error))
    }, 3000)
    return () => {
      clearInterval(interval)
      clearTimeout(startup)
      pipeline.dispose()
    }
  }, 'dsh-video-coursemap: foreground poll timer')

  ctx.effect(() => ctx.tools.register({
    name: 'course_map_status',
    description: '查看「视频课程知识地图 Agent」的实时状态、学科数、文档目录、最近处理结果与配置就绪情况。',
    parameters: { type: 'object', properties: {} },
    output: {
      schema: {
        type: 'object', additionalProperties: true, required: ['ok'],
        properties: { ok: { type: 'boolean' }, message: { type: 'string' } },
      },
      render: (_args, value) => [{ type: 'text', text: value.message ?? '' }],
    },
    async execute() {
      const status = pipeline.status()
      return { ok: true, ...status, message: statusMessage(status) }
    },
  }), 'dsh-video-coursemap: status tool')

  ctx.effect(() => ctx.tools.register({
    name: 'course_map_doctor',
    description: '诊断课程助手的前台浏览器权限、B 站视频识别、Word 转换、新会话交付与记忆工具是否就绪。',
    parameters: { type: 'object', properties: {} },
    output: {
      schema: {
        type: 'object', additionalProperties: true, required: ['ok'],
        properties: { ok: { type: 'boolean' }, message: { type: 'string' } },
      },
      render: (_args, value) => [{ type: 'text', text: value.message ?? '' }],
    },
    async execute() {
      try {
        const result = await pipeline.doctor()
        return { ok: true, ...result, message: doctorMessage(result) }
      } catch (error) {
        return { ok: false, message: `诊断失败：${error?.message || error}` }
      }
    },
  }), 'dsh-video-coursemap: doctor tool')

  ctx.effect(() => ctx.tools.register({
    name: 'course_map_scan',
    description: '立即观察一次前台 B 站视频；可传 url 精确处理一个 B 站视频，或传 title 按标题查找；已处理视频保持静默。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '可选：B 站视频页 URL，包含 BV 号与可选分 P' },
        title: { type: 'string', description: '可选：按标题在 B 站检索视频（不如 URL 精确）' },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: true, required: ['ok'],
        properties: { ok: { type: 'boolean' }, message: { type: 'string' } },
      },
      render: (_args, value) => [{ type: 'text', text: value.message ?? '' }],
    },
    async execute(args = {}) {
      const result = await pipeline.manualScan(args)
      return {
        ...result,
        ok: result.ok !== false,
        message: scanMessage(result, docs),
      }
    },
  }), 'dsh-video-coursemap: scan tool')

  console.log(`[dsh-video-coursemap] 已启动 2.1：每 ${config.pollIntervalMs}ms 观察前台浏览器，输出 ${config.outputDir}，Word=${pythonPath ? '就绪' : '不可用'}`)
}
