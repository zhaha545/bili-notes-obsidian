import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const APP_ROOT = resolve('.')

test('standalone server serves the app, state, controls, SSE and release heartbeat', { timeout: 20000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'keji-server-'))
  const port = 49000 + Math.floor(Math.random() * 900)
  const base = `http://127.0.0.1:${port}`
  const settingsFile = join(dir, 'settings.json')
  mkdirSync(join(dir, 'output'), { recursive: true })
  writeFileSync(settingsFile, JSON.stringify({ enabled: false, pollIntervalMs: 5, llm: { mode: 'local' } }))
  const child = spawn(process.execPath, [join(APP_ROOT, 'app/server.js')], {
    cwd: APP_ROOT,
    env: { ...process.env, COURSE_NOTES_PORT: String(port), COURSE_NOTES_OUTPUT_DIR: join(dir, 'output'), COURSE_NOTES_SETTINGS_FILE: settingsFile },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  child.stdout.on('data', (chunk) => { logs += chunk })
  child.stderr.on('data', (chunk) => { logs += chunk })
  try {
    let health = null
    for (let attempt = 0; attempt < 60; attempt++) {
      try {
        const response = await fetch(`${base}/api/health`)
        if (response.ok) { health = await response.json(); break }
      } catch { /* keep waiting */ }
      await sleep(100)
    }
    assert.ok(health?.ok, `server did not start: ${logs}`)
    assert.equal(health.app, 'keji-course-notes')

    const page = await fetch(`${base}/`)
    assert.match(await page.text(), /课记/)
    const css = await fetch(`${base}/styles.css`)
    assert.match(css.headers.get('content-type'), /text\/css/)

    const initial = await (await fetch(`${base}/api/state`)).json()
    assert.equal(initial.ok, true)
    assert.equal(initial.data.control.enabled, false)
    assert.equal(initial.data.app.name, '课记')
    assert.equal(initial.data.generation.pythonReady, true)

    const rejected = await fetch(`${base}/api/control`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) })
    assert.equal(rejected.status, 400)

    const update = await fetch(`${base}/api/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Course-App': '1' },
      body: JSON.stringify({ enabled: false, pollIntervalMs: 3 }),
    })
    const updated = await update.json()
    assert.equal(updated.ok, true)
    assert.equal(updated.data.control.pollIntervalMs, 3)
    assert.equal(updated.data.control.enabled, false)

    const controller = new AbortController()
    const eventsResponse = await fetch(`${base}/api/events`, { signal: controller.signal })
    const reader = eventsResponse.body.getReader()
    const first = await reader.read()
    assert.match(Buffer.from(first.value).toString('utf8'), /event: snapshot/)
    controller.abort()

    const saved = JSON.parse(readFileSync(settingsFile, 'utf8'))
    assert.equal(saved.pollIntervalMs, 3)
    assert.equal(child.exitCode, null)
  } finally {
    child.kill('SIGTERM')
    await Promise.race([
      new Promise((resolveExit) => child.once('exit', resolveExit)),
      sleep(3000),
    ])
    const control = JSON.parse(readFileSync(join(dir, 'output', '.state', 'app-control.json'), 'utf8'))
    assert.equal(control.appActive, false)
    rmSync(dir, { recursive: true, force: true })
  }
})
