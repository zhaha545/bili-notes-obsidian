import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppSettings } from '../app/app-settings.js'

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'keji-settings-'))
  try { return fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('settings persist polling controls and never expose the API key', () => withTemp((dir) => {
  const file = join(dir, 'settings.json')
  const settings = new AppSettings(file)
  settings.update({ enabled: false, pollIntervalMs: 5 })
  settings.update({ llm: { mode: 'ai', api: 'openai', baseUrl: 'https://example.com/v1', model: 'demo', apiKey: 'secret-value' } })
  const reloaded = new AppSettings(file)
  assert.equal(reloaded.data.enabled, false)
  assert.equal(reloaded.data.pollIntervalMs, 5)
  assert.equal(reloaded.data.llm.apiKey, 'secret-value')
  const view = JSON.stringify(reloaded.publicView())
  assert.equal(view.includes('secret-value'), false)
  assert.equal(reloaded.publicView().llm.hasApiKey, true)
  assert.equal(statSync(file).mode & 0o077, 0)
  assert.ok(readFileSync(file, 'utf8').includes('"pollIntervalMs": 5'))
  reloaded.update({ llm: { mode: 'local', clearApiKey: true } })
  assert.equal(reloaded.data.llm.apiKey, '')
}))

test('rejects polling intervals outside 2–300 seconds', () => withTemp((dir) => {
  const settings = new AppSettings(join(dir, 'settings.json'))
  assert.throws(() => settings.update({ pollIntervalMs: 1 }), /2 到 300/)
  assert.throws(() => settings.update({ pollIntervalMs: 301 }), /2 到 300/)
}))
