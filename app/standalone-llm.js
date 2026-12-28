import { createLlmClient } from '../lib/llm.js'
import { sanitizeName, subjectKey } from '../lib/state.js'

const SUBJECT_RULES = [
  [/python/i, 'Python编程'],
  [/javascript|typescript|react|vue(?:\.js)?|前端|html|css/i, '前端开发'],
  [/深度学习|神经网络|pytorch|tensorflow/i, '深度学习'],
  [/机器学习|人工智能|scikit|sklearn/i, '机器学习'],
  [/算法|数据结构/i, '算法与数据结构'],
  [/线性代数|高等数学|微积分|概率论|数学/i, '数学'],
  [/java(?!script)/i, 'Java编程'],
  [/ros|机器人/i, '机器人'],
  [/雅思|托福|ielts|英语/i, '英语'],
  [/物理/i, '物理'],
  [/化学/i, '化学'],
  [/生物/i, '生物'],
  [/历史/i, '历史'],
  [/哲学/i, '哲学'],
  [/心理/i, '心理学'],
  [/经济|金融/i, '经济学'],
  [/摄影|剪辑|视觉设计|平面设计/i, '设计创作'],
]

const COURSE_HINT = /教程|入门|课程|教学|讲解|基础|速成|公开课|精讲|实战|原理|科普|解析|指南|学习|网课|考研|考试|训练营/i
const NON_COURSE_HINT = /纯音乐|音乐现场|mv\b|鬼畜|搞笑|段子|综艺|游戏实况|直播闲聊|vlog|开箱|吃播|美食探店|娱乐八卦/i
const GENERIC_TAGS = new Set(['科技猎手', '程序员', '计算机', '计算机技术', '编程', '编程入门', '知识', '校园学习', '学习', '公开课', '教程'])
const STOP_WORDS = new Set([
  '我们', '你们', '他们', '这个', '那个', '一个', '一种', '一些', '可以', '就是', '还是', '不是', '然后', '因为', '所以',
  '如果', '但是', '以及', '或者', '已经', '需要', '进行', '通过', '没有', '什么', '怎么', '为什么', '这里', '那里', '时候',
  '大家', '今天', '一下', '这样', '那样', '比较', '非常', '其实', '基本上', 'the', 'and', 'that', 'this', 'with', 'for',
])

function text(value, max = 200) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function findExistingSubject(name, existingSubjects = []) {
  const wanted = subjectKey(name)
  if (!wanted) return name
  for (const existing of existingSubjects) {
    const key = subjectKey(existing)
    if (!key) continue
    if (key === wanted || key.includes(wanted) || wanted.includes(key)) return existing
  }
  return name
}

export function classifyLocally({ title, tags = [], description = '', existingSubjects = [] }) {
  const haystack = `${title}\n${(tags || []).join(' ')}\n${description}`
  const specificTags = (tags || []).filter((tag) => tag && !GENERIC_TAGS.has(tag))
  const positive = COURSE_HINT.test(haystack) || specificTags.some((tag) => SUBJECT_RULES.some(([re]) => re.test(tag)))
  if (!positive || (NON_COURSE_HINT.test(title) && !COURSE_HINT.test(haystack))) {
    return { isCourse: false, subject: '', keywords: [] }
  }
  let subject = ''
  for (const [pattern, name] of SUBJECT_RULES) {
    if (pattern.test(haystack)) { subject = name; break }
  }
  if (!subject) subject = sanitizeName(specificTags[0] || text(title.split(/[|｜：:【\[]/)[0], 12), 16)
  subject = findExistingSubject(subject, existingSubjects)
  const keywords = [...new Set((specificTags.length ? specificTags : (tags || [])).map((tag) => text(tag, 24)).filter(Boolean))].slice(0, 6)
  while (keywords.length < 3) {
    const fallback = ['课程主题', '知识框架', '学习方法'][keywords.length]
    if (!keywords.includes(fallback)) keywords.push(fallback)
  }
  return { isCourse: true, subject, keywords }
}

function splitSentences(segments) {
  const source = (segments || []).map((segment) => text(segment.text, 1000)).join('。')
  const chunks = source.split(/[。！？!?；;\n]+/).map((s) => s.trim()).filter((s) => s.length >= 6)
  return [...new Set(chunks)].slice(0, 1200)
}

function extractKeywords(sentences) {
  const counts = new Map()
  const add = (token) => {
    if (token.length < 2 || STOP_WORDS.has(token.toLowerCase())) return
    counts.set(token, (counts.get(token) || 0) + 1)
  }
  for (const sentence of sentences) {
    for (const run of sentence.match(/[\u4e00-\u9fff]{2,}/g) || []) {
      for (let i = 0; i < run.length - 1; i++) add(run.slice(i, i + 2))
    }
    for (const word of sentence.match(/[A-Za-z][A-Za-z0-9+#.-]{2,}/g) || []) add(word.toLowerCase())
  }
  const ranked = [...counts.entries()].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
  const chosen = []
  for (const [word, count] of ranked) {
    if (chosen.some((item) => item.word.includes(word) || word.includes(item.word))) continue
    chosen.push({ word, count })
    if (chosen.length >= 5) break
  }
  return chosen
}

function sentencesWith(sentences, keyword) {
  const needle = keyword.toLowerCase()
  return sentences.filter((sentence) => sentence.toLowerCase().includes(needle))
}

function discussionFrom(data) {
  const discussion = []
  for (const comment of data.comments || []) {
    const value = text(comment, 180)
    if (value.length >= 4) discussion.push(`观众评论：${value}`)
    if (discussion.length >= 3) break
  }
  const counts = new Map()
  for (const item of data.danmaku || []) {
    const value = text(item.text, 48)
    if (value.length < 4) continue
    counts.set(value, (counts.get(value) || 0) + 1)
  }
  for (const [value, count] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
    if (count >= 2 && discussion.length < 5) discussion.push(`弹幕中「${value}」出现了 ${count} 次`)
    if (discussion.length >= 5) break
  }
  if (discussion.length < 5) {
    for (const item of data.danmaku || []) {
      const value = text(item.text, 60)
      if (value.length >= 6 && !value.includes('http')) discussion.push(`观众弹幕：${value}`)
      if (discussion.length >= 3) break
    }
  }
  return [...new Set(discussion)].slice(0, 5)
}

export function summarizeLocally(input) {
  const data = input?.data || input || {}
  const subject = input?.subject || ''
  const sentences = splitSentences(data.transcript?.segments || [])
  const hasTranscript = sentences.length > 0
  const descriptionSentences = splitSentences([{ text: data.description || '' }])
  const discussion = discussionFrom(data)
  const openQuestions = []
  for (const candidate of [...(data.comments || []), ...(data.danmaku || []).map((item) => item.text)]) {
    const value = text(candidate, 180)
    if (/[?？]/.test(value) && value.length >= 6) openQuestions.push(`观众提问：${value}`)
    if (openQuestions.length >= 3) break
  }
  let oneLiner
  let knowledge = []
  let terms = []
  let keywords = []
  const evidenceCaveats = []

  if (hasTranscript) {
    keywords = extractKeywords(sentences)
    for (const { word } of keywords) {
      const matched = sentencesWith(sentences, word)
      if (matched.length) {
        knowledge.push({
          topic: `围绕「${word}」`,
          evidence: 'transcript',
          points: matched.slice(0, 2).map((sentence) => text(sentence, 220)),
        })
      }
    }
    if (!knowledge.length) {
      knowledge.push({ topic: '课程内容', evidence: 'transcript', points: sentences.slice(0, 3).map((sentence) => text(sentence, 220)) })
    } else if (knowledge.length < 2 && sentences.length > 2) {
      const used = new Set(knowledge.flatMap((item) => item.points))
      const extra = sentences.filter((sentence) => !used.has(text(sentence, 220))).slice(0, 2)
      if (extra.length) knowledge.push({ topic: '其它讲授要点', evidence: 'transcript', points: extra.map((sentence) => text(sentence, 220)) })
    }
    const scored = sentences.map((sentence) => ({
      sentence,
      score: keywords.reduce((sum, item) => sum + (sentence.toLowerCase().includes(item.word.toLowerCase()) ? item.count : 0), 0),
    })).sort((a, b) => b.score - a.score)
    oneLiner = text(scored[0]?.sentence || sentences[0], 180)
    terms = keywords.slice(0, 4).map(({ word }) => ({
      term: word,
      explanation: text(sentencesWith(sentences, word)[0] || '字幕中反复出现的主题词', 180),
    }))
    evidenceCaveats.push('本总结由独立应用的本地提炼引擎生成，采用公开字幕句子抽取与关键词聚类，未经人工校对。')
    openQuestions.push('关键词聚类仅呈现字幕中的高频主题；术语之间的因果关系仍需结合原视频核对。')
  } else {
    const tags = (data.tags || []).slice(0, 8)
    oneLiner = '未取得公开字幕；已根据课程标题、简介、标签与观众讨论整理主题线索，不能视为完整讲授内容。'
    const positioning = [`标题定位：${text(data.title, 120)}`]
    if (tags.length) positioning.push(`公开标签：${tags.join('、')}`)
    knowledge.push({ topic: '课程定位与公开主题', evidence: 'description', points: positioning })
    if (descriptionSentences.length) {
      knowledge.push({
        topic: '简介提供的学习线索', evidence: 'description',
        points: descriptionSentences.slice(0, 3).map((sentence) => text(sentence, 220)),
      })
    } else if (tags.length) {
      knowledge.push({
        topic: '需要核实的内容范围', evidence: 'description',
        points: [`标题与标签提到 ${tags.slice(0, 4).join('、')}，但简介未说明具体讲授深度。`],
      })
    }
    if (!descriptionSentences.length && !tags.length) {
      knowledge.push({ topic: '资料不足', evidence: 'description', points: [`当前仅能确认标题「${text(data.title, 100)}」，需要更多公开资料。`] })
    }
    terms = tags.filter((tag) => !GENERIC_TAGS.has(tag)).slice(0, 4).map((tag) => ({
      term: tag,
      explanation: '课程公开标签中的主题词；未取得字幕，具体含义以实际讲授为准。',
    }))
    evidenceCaveats.push('未取得本视频公开字幕，不能把本笔记视为完整课堂内容。')
    openQuestions.unshift('视频实际讲授了哪些关键概念、例子和方法？')
  }

  if (!openQuestions.length) openQuestions.push('哪些知识点需要通过原视频或练习进一步验证？')
  const reviewQuestions = hasTranscript
    ? (keywords.length ? keywords.slice(0, 4) : [{ word: subject }]).map(({ word }) => `关于「${word}」，你能说明哪些关键点并举出一个例子？`)
    : ['这门课程公开标注的受众与主题范围是什么？', '哪些关键概念需要结合讲授正文进一步核实？']

  return {
    oneLiner,
    knowledge: knowledge.slice(0, 8),
    terms: terms.slice(0, 8),
    discussion,
    openQuestions: [...new Set(openQuestions)].slice(0, 6),
    reviewQuestions,
    evidenceCaveats,
  }
}

function cleanEndpoint(base, api) {
  const trimmed = String(base || '').replace(/\/+$/, '')
  if (!trimmed) throw new Error('尚未配置 AI 接口地址')
  if (api === 'anthropic') {
    if (/\/messages$/.test(trimmed)) return trimmed
    if (/\/v1$/.test(trimmed)) return `${trimmed}/messages`
    return `${trimmed}/v1/messages`
  }
  if (/\/chat\/completions$/.test(trimmed)) return trimmed
  if (/\/v1$/.test(trimmed)) return `${trimmed}/chat/completions`
  return `${trimmed}/v1/chat/completions`
}

async function apiComplete(llm, input) {
  const url = cleanEndpoint(llm.baseUrl, llm.api)
  const userText = (input.messages || []).flatMap((message) => message.content || [])
    .filter((block) => block.type === 'text').map((block) => block.text).join('\n')
  const timeout = AbortSignal.timeout(60000)
  const signal = input.signal && AbortSignal.any ? AbortSignal.any([input.signal, timeout]) : timeout
  const headers = { 'Content-Type': 'application/json' }
  let body
  if (llm.api === 'anthropic') {
    headers['x-api-key'] = llm.apiKey
    headers['anthropic-version'] = '2023-06-01'
    body = {
      model: llm.model || 'claude-sonnet-4-20250514',
      max_tokens: input.maxTokens || 4096,
      system: input.system,
      messages: [{ role: 'user', content: userText }],
    }
  } else {
    headers.Authorization = `Bearer ${llm.apiKey}`
    body = {
      model: llm.model || 'deepseek-chat',
      temperature: 0.2,
      max_tokens: input.maxTokens || 4096,
      messages: [
        { role: 'system', content: input.system },
        { role: 'user', content: userText },
      ],
      stream: false,
    }
  }
  let response
  try {
    response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal })
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new Error('AI 接口请求超时')
    throw new Error(`AI 接口连接失败：${String(error?.message || error).slice(0, 180)}`)
  }
  const raw = await response.text()
  let json = null
  try { json = JSON.parse(raw) } catch { /* handled below */ }
  if (!response.ok) {
    const detail = json?.error?.message || json?.message || raw.slice(0, 180)
    throw new Error(`AI 接口返回 HTTP ${response.status}${detail ? `：${detail}` : ''}`)
  }
  if (llm.api === 'anthropic') {
    return (json?.content || []).filter((part) => part.type === 'text').map((part) => part.text).join('')
  }
  const content = json?.choices?.[0]?.message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((part) => part.text || '').join('')
  throw new Error('AI 接口未返回可用文本')
}

export class StandaloneEngine {
  constructor({ getConfig, maxTokens = 4096, maxTranscriptChars = 120000 }) {
    this.getConfig = getConfig
    this.maxTokens = maxTokens
    this.maxTranscriptChars = maxTranscriptChars
    this.fallbackReason = ''
  }

  info() {
    const llm = this.getConfig()
    const mode = llm.mode === 'ai' && llm.apiKey ? 'ai' : 'local'
    return {
      mode,
      label: mode === 'ai' ? `AI 增强 · ${llm.model || '默认模型'}` : '本地提炼',
      configuredMode: llm.mode,
      fallbackReason: this.fallbackReason,
    }
  }

  aiClient() {
    const llm = this.getConfig()
    if (llm.mode !== 'ai') return null
    if (!llm.apiKey) {
      this.fallbackReason = '未配置 AI 接口密钥，已回退本地提炼'
      return null
    }
    const ctx = {
      get: () => undefined,
      llm: {
        async *stream(input) {
          const content = await apiComplete(llm, input)
          yield { type: 'text-delta', text: content }
        },
      },
    }
    return createLlmClient(ctx, {
      provider: llm.api,
      model: llm.model || 'default',
      maxTokens: this.maxTokens,
      maxTranscriptChars: this.maxTranscriptChars,
    })
  }

  async classify(input) {
    const llm = this.getConfig()
    if (llm.mode === 'ai') {
      try {
        const client = this.aiClient()
        if (client) {
          const result = await client.classify(input)
          this.fallbackReason = ''
          return result
        }
      } catch (error) {
        this.fallbackReason = `AI 分类失败，已回退本地：${String(error?.message || error).slice(0, 160)}`
      }
    }
    return classifyLocally(input)
  }

  async summarize(input) {
    const llm = this.getConfig()
    if (llm.mode === 'ai') {
      try {
        const client = this.aiClient()
        if (client) {
          const result = await client.summarize(input)
          this.fallbackReason = ''
          return result
        }
      } catch (error) {
        this.fallbackReason = `AI 总结失败，已回退本地：${String(error?.message || error).slice(0, 160)}`
      }
    }
    return summarizeLocally(input)
  }
}
