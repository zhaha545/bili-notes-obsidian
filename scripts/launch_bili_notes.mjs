import { spawn } from 'node:child_process'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const python = process.env.LIANJI_PYTHON || join(root, '.venv-mlx', 'bin', 'python')
const server = join(root, 'app', 'obsidian_server.py')
const logDir = join(homedir(), 'Library', 'Logs')
mkdirSync(logDir, { recursive: true })
const fd = openSync(process.env.LIANJI_LOG || join(logDir, 'BStationNotes.log'), 'a')
// The installer launcher is a shell app, so explicitly select Apple Silicon
// for MLX instead of letting a universal interpreter fall back to x86_64.
const child = spawn('/usr/bin/arch', ['-arm64', python, server], {
  cwd: root,
  detached: true,
  stdio: ['ignore', fd, fd],
  env: { ...process.env, HF_HUB_DISABLE_PROGRESS_BARS: '1', BILI_NOTES_ARCH: 'arm64' },
})
child.unref()
closeSync(fd)
console.log(`[链记] launcher node=${process.arch} started arm64 python pid=${child.pid}`)
