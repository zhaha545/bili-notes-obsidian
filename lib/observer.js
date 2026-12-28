import { execFile as nodeExecFile } from 'node:child_process'
import { promisify } from 'node:util'
import { parseBiliUrl } from './bili-url.js'

const execFileP = promisify(nodeExecFile)

// Bundle IDs of browsers whose active tab can be read through standard AppleScript.
export const MAC_BROWSERS = {
  'com.apple.Safari': 'Safari',
  'com.google.Chrome': 'Google Chrome',
  'com.microsoft.edgemac': 'Microsoft Edge',
  'com.brave.Browser': 'Brave Browser',
  'com.vivaldi.Vivaldi': 'Vivaldi',
  'com.operasoftware.Opera': 'Opera',
  'org.chromium.Chromium': 'Chromium',
  'com.google.Chrome.canary': 'Google Chrome Canary',
}

const MAC_BROWSER_PROCESSES = {
  Safari: 'Safari',
  'Google Chrome': 'Google Chrome',
  'Microsoft Edge': 'Microsoft Edge',
  'Brave Browser': 'Brave Browser',
  Vivaldi: 'Vivaldi',
  Opera: 'Opera',
  Chromium: 'Chromium',
  'Google Chrome Canary': 'Google Chrome Canary',
}

const FRONTMOST_JXA = `ObjC.import('AppKit');
var a = $.NSWorkspace.sharedWorkspace.frontmostApplication;
JSON.stringify({bundleId: a ? a.bundleIdentifier.js : '', name: a ? a.localizedName.js : ''});`

function browserScript(appName) {
  const ref = appName === 'Safari'
    ? 'current tab of front window'
    : 'active tab of front window'
  return `tell application ${JSON.stringify(appName)}
  if (count of windows) = 0 then error "NO_WINDOW"
  set tabRef to ${ref}
  return (title of tabRef) & linefeed & (URL of tabRef)
end tell`
}

function allBrowserTabsScript(appName) {
  const titleProperty = appName === 'Safari' ? 'name' : 'title'
  return `tell application ${JSON.stringify(appName)}
  set outputText to ""
  repeat with w in windows
    repeat with t in tabs of w
      set outputText to outputText & (URL of t as text) & (ASCII character 9) & (${titleProperty} of t as text) & linefeed
    end repeat
  end repeat
  return outputText
end tell`
}

function classifyExecError(error) {
  const text = String(error?.stderr || error?.message || '')
  if (/-1743|not authorized|not allowed assistive|accessibility|automation/i.test(text)) {
    return 'permission'
  }
  if (/NO_WINDOW/i.test(text)) return 'no-window'
  return 'script-error'
}

async function runOsascript(execFile, args, timeoutMs) {
  return execFile('osascript', args, { timeout: timeoutMs, maxBuffer: 256 * 1024, encoding: 'utf8' })
}

async function readMacFrontmost(execFile, timeoutMs) {
  const { stdout } = await runOsascript(execFile, ['-l', 'JavaScript', '-e', FRONTMOST_JXA], timeoutMs)
  const parsed = JSON.parse(String(stdout || '{}').trim())
  return { bundleId: String(parsed.bundleId || ''), name: String(parsed.name || '') }
}

async function readMacBrowserTab(execFile, appName, timeoutMs) {
  const { stdout } = await runOsascript(execFile, ['-e', browserScript(appName)], timeoutMs)
  const lines = String(stdout || '').replace(/\r/g, '').split('\n').map((s) => s.trim()).filter(Boolean)
  if (lines.length < 2) throw new Error('NO_WINDOW')
  return { title: lines[0], url: lines[lines.length - 1] }
}

async function readMacBrowserTabs(execFile, appName, timeoutMs) {
  const { stdout } = await runOsascript(execFile, ['-e', allBrowserTabsScript(appName)], Math.max(timeoutMs, 10000))
  const tabs = []
  for (const line of String(stdout || '').replace(/\r/g, '').split('\n')) {
    if (!line.trim()) continue
    const [url, ...titleParts] = line.split('\t')
    tabs.push({ url: String(url || '').trim(), title: titleParts.join('\t').trim() })
  }
  return tabs
}

async function readRunningMacBrowsers(execFile, timeoutMs) {
  const names = [...new Set(Object.values(MAC_BROWSER_PROCESSES))]
  const checks = await Promise.all(names.map(async (appName) => {
    try {
      const { stdout } = await execFile('/usr/bin/pgrep', ['-x', MAC_BROWSER_PROCESSES[appName]], {
        timeout: Math.min(timeoutMs, 1500), encoding: 'utf8',
      })
      return String(stdout || '').trim() ? appName : ''
    } catch {
      return ''
    }
  }))
  return checks.filter(Boolean)
}

export function createObserver(options = {}) {
  const platform = options.platform || process.platform
  const execFile = options.execFile || execFileP
  const timeoutMs = options.timeoutMs || 6000
  const readFrontmost = options.frontmost || (() => readMacFrontmost(execFile, timeoutMs))
  const readBrowserTab = options.browserTab || ((appName) => readMacBrowserTab(execFile, appName, timeoutMs))
  const readBrowserTabs = options.browserTabs || ((appName) => readMacBrowserTabs(execFile, appName, timeoutMs))
  const readRunningBrowsers = options.runningBrowsers || (() => readRunningMacBrowsers(execFile, timeoutMs))

  return {
    platform,
    supported: platform === 'darwin',
    async observe() {
      if (platform !== 'darwin') {
        return { frontmost: null, browser: null, title: '', url: '', video: null, reason: 'unsupported-platform' }
      }
      let frontmost
      try {
        frontmost = await readFrontmost()
      } catch (error) {
        return {
          frontmost: null, browser: null, title: '', url: '', video: null,
          reason: classifyExecError(error), error: String(error?.stderr || error?.message || error),
        }
      }
      const browser = MAC_BROWSERS[frontmost.bundleId]
      if (!browser) {
        return { frontmost, browser: null, title: '', url: '', video: null, reason: 'not-supported-browser' }
      }
      try {
        const tab = await readBrowserTab(browser)
        const video = parseBiliUrl(tab.url)
        return {
          frontmost,
          browser,
          title: String(tab.title || '').trim(),
          url: String(tab.url || '').trim(),
          video,
          reason: video ? 'video' : 'not-bili-video',
        }
      } catch (error) {
        return {
          frontmost, browser, title: '', url: '', video: null,
          reason: classifyExecError(error), error: String(error?.stderr || error?.message || error),
        }
      }
    },
    /**
     * Read Bilibili videos from every open window's tabs in running browsers.
     * Does not require any browser to be frontmost and does not read page contents or cookies.
     */
    async scanVideos() {
      if (platform !== 'darwin') {
        return { videos: [], browsers: [], errors: [], tabsScanned: 0 }
      }
      let running
      try {
        running = await readRunningBrowsers()
      } catch (error) {
        return { videos: [], browsers: [], tabsScanned: 0, errors: [{ browser: '', reason: classifyExecError(error), error: String(error?.message || error) }] }
      }
      const videos = []
      const browsers = []
      const errors = []
      const seen = new Set()
      let tabsScanned = 0
      for (const browser of [...new Set(running)].filter((name) => name in MAC_BROWSER_PROCESSES)) {
        browsers.push(browser)
        let tabs
        try {
          tabs = await readBrowserTabs(browser)
        } catch (error) {
          errors.push({
            browser,
            reason: classifyExecError(error),
            error: String(error?.stderr || error?.message || error).slice(0, 300),
          })
          continue
        }
        for (const tab of tabs || []) {
          tabsScanned += 1
          const video = parseBiliUrl(tab.url)
          if (!video || seen.has(video.key)) continue
          seen.add(video.key)
          videos.push({
            ...video,
            browser,
            title: String(tab.title || '').replace(/_哔哩哔哩_bilibili.*$/i, '').trim(),
            url: String(tab.url || '').trim(),
          })
        }
      }
      return { videos, browsers, errors, tabsScanned }
    },
  }
}
