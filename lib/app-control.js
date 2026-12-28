import { join } from 'node:path'
import { atomicWriteJson, readJsonFile } from './state.js'

export const APP_CONTROL_FILE = 'app-control.json'

export function appControlPath(stateDir) {
  return join(stateDir, APP_CONTROL_FILE)
}

export function readAppControl(stateDir) {
  return readJsonFile(appControlPath(stateDir), null)
}

export function writeAppControl(stateDir, patch) {
  const current = readAppControl(stateDir) || {}
  const next = { ...current, ...patch }
  atomicWriteJson(appControlPath(stateDir), next)
  return next
}

export function isStandalonePolling(stateDir, now = Date.now(), maxAgeMs = 15000) {
  const control = readAppControl(stateDir)
  return Boolean(
    control?.appActive === true
    && Number.isFinite(Number(control.heartbeatAt))
    && now - Number(control.heartbeatAt) < maxAgeMs,
  )
}
