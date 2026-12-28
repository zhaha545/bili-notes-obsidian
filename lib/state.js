import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const STATE_VERSION = 2

export function subjectKey(name) {
  return String(name || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .slice(0, 40)
}

export function sanitizeName(name, max = 48) {
  return String(name || '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max) || '未命名'
}

export function safeFilePart(name, max = 80) {
  return String(name || '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max) || '未命名'
}

function emptyState() {
  return { version: STATE_VERSION, videos: {}, subjects: {}, updatedAt: 0 }
}

export class StateStore {
  constructor(stateDir) {
    this.stateDir = stateDir
    this.path = join(stateDir, 'state.json')
    mkdirSync(stateDir, { recursive: true })
    this.data = this.load()
  }

  load() {
    let parsed
    try {
      parsed = JSON.parse(readFileSync(this.path, 'utf8'))
    } catch {
      return emptyState()
    }
    if (!parsed || parsed.version !== STATE_VERSION || typeof parsed !== 'object') {
      return emptyState()
    }
    const state = emptyState()
    if (parsed.videos && typeof parsed.videos === 'object') state.videos = parsed.videos
    if (parsed.subjects && typeof parsed.subjects === 'object') state.subjects = parsed.subjects
    state.updatedAt = Number(parsed.updatedAt) || 0
    // An interrupted run must be retried, never treated as a finished video.
    for (const video of Object.values(state.videos)) {
      if (video && video.status === 'processing') {
        video.status = 'pending'
        video.nextRetryAt = 0
      }
    }
    return state
  }

  save() {
    this.data.updatedAt = Date.now()
    const tmp = `${this.path}.tmp.${process.pid}`
    writeFileSync(tmp, JSON.stringify(this.data, null, 2) + '\n', 'utf8')
    renameSync(tmp, this.path)
  }

  getVideo(key) {
    return this.data.videos[key] || null
  }

  ensureVideo(info) {
    let video = this.data.videos[info.key]
    if (!video) {
      video = {
        key: info.key,
        bvid: info.bvid,
        page: info.page,
        canonicalUrl: info.canonicalUrl,
        detectedTitle: info.title || '',
        title: '',
        subjectKey: '',
        subjectName: '',
        status: 'pending',
        processAttempts: 0,
        deliveryAttempts: 0,
        nextRetryAt: 0,
        nextDeliveryAt: 0,
        lastError: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        processedAt: 0,
        docPaths: {},
        delivery: { status: 'pending', sessionId: '', requestId: '', present: false, memory: false, error: '' },
      }
      this.data.videos[info.key] = video
      this.save()
    }
    return video
  }

  patchVideo(key, patch) {
    const video = this.ensureVideo({ key, bvid: '', page: 1, canonicalUrl: '' })
    const previousDelivery = video.delivery || {}
    const previousPaths = video.docPaths || {}
    Object.assign(video, patch)
    if (patch.delivery) video.delivery = { ...previousDelivery, ...patch.delivery }
    if (patch.docPaths) video.docPaths = { ...previousPaths, ...patch.docPaths }
    video.updatedAt = Date.now()
    this.save()
    return video
  }

  ensureSubject(name) {
    const key = subjectKey(name)
    const display = sanitizeName(name, 24)
    if (!key || !display) return null
    let subject = this.data.subjects[key]
    if (!subject) {
      subject = { key, name: display, createdAt: Date.now(), videos: [], manualDoc: '', manualMd: '' }
      this.data.subjects[key] = subject
      this.save()
    }
    return subject
  }

  canonicalSubject(proposedName, existingSubjects = this.data.subjects) {
    const key = subjectKey(proposedName)
    if (existingSubjects[key]) return existingSubjects[key]
    return this.ensureSubject(proposedName)
  }

  linkVideoToSubject(subject, key) {
    if (!subject) return
    if (!subject.videos.includes(key)) subject.videos.push(key)
    this.save()
  }

  subjectList() {
    return Object.values(this.data.subjects).map((s) => ({
      subject: s.name,
      videos: s.videos.length,
      manualDoc: s.manualDoc,
    }))
  }

  recentVideos(limit = 10) {
    return Object.values(this.data.videos)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, limit)
      .map((v) => ({
        key: v.key,
        title: v.title || v.detectedTitle,
        subject: v.subjectName,
        status: v.status,
        delivery: v.delivery?.status,
        sessionId: v.delivery?.sessionId || '',
        error: v.lastError || v.delivery?.error || '',
      }))
  }
}

export function atomicWriteFile(file, content) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp.${process.pid}`
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, file)
}

export function atomicWriteJson(file, value) {
  atomicWriteFile(file, JSON.stringify(value, null, 2) + '\n')
}

export function readJsonFile(file, fallback = null) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

export function fileExists(file) {
  try { return existsSync(file) } catch { return false }
}
