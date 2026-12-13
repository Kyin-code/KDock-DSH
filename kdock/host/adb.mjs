/**
 * Android Debug Bridge integration for the KDock panel.
 *
 * KDock's desktop half shells out to the user's own `adb.exe` and `scrcpy.exe`;
 * this module does the same, so no Android SDK or native module ships with the
 * plugin. Screen mirroring is implemented by polling `exec-out screencap -p`
 * and re-emitting frames on the same `adb://frame` event the UI expects.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

const CANDIDATES = [
  process.env.ADB,
  process.env.ANDROID_HOME ? join(process.env.ANDROID_HOME, 'platform-tools', 'adb.exe') : null,
  process.env.ANDROID_SDK_ROOT ? join(process.env.ANDROID_SDK_ROOT, 'platform-tools', 'adb.exe') : null,
  join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
  join(homedir(), 'AppData', 'Local', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
  join(process.env.ProgramFiles ?? '', 'Android', 'platform-tools', 'adb.exe'),
  'C:/platform-tools/adb.exe',
]

const SCRCPY_CANDIDATES = [
  process.env.SCRCPY,
  join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk', 'platform-tools', 'scrcpy.exe'),
  join(process.env.ProgramFiles ?? '', 'scrcpy', 'scrcpy.exe'),
  'C:/scrcpy/scrcpy.exe',
]

function searchPath(name) {
  const pathEnv = process.env.PATH ?? ''
  for (const root of pathEnv.split(';')) {
    const dir = root.trim()
    if (!dir) continue
    const candidate = join(dir, name)
    if (existsSync(candidate)) return candidate
  }
  return ''
}

function findExecutable(candidates, name) {
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate
  }
  return searchPath(name)
}

export function createAdb({ emit, dataDir }) {
  const adb = () => findExecutable(CANDIDATES, 'adb.exe')
  const scrcpy = () => findExecutable(SCRCPY_CANDIDATES, 'scrcpy.exe')
  let mirror = null
  let mirrorSession = 0
  let scrcpyChild = null

  function run(args, { timeout = 20_000 } = {}) {
    return new Promise((resolvePromise, rejectPromise) => {
      const exe = adb()
      if (!exe) {
        rejectPromise(
          new Error(
            '没找到 adb.exe —— 到「环境配置 → Android Platform Tools（adb）」安装，或把 platform-tools 目录加到 PATH。',
          ),
        )
        return
      }
      const child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      const out = []
      const err = []
      child.stdout.on('data', (chunk) => out.push(chunk))
      child.stderr.on('data', (chunk) => err.push(chunk))
      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
        rejectPromise(new Error(`adb ${args[0]} 超时`))
      }, timeout)
      child.on('error', (error) => {
        clearTimeout(timer)
        rejectPromise(error)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        resolvePromise({
          code: code ?? 0,
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8'),
        })
      })
    })
  }

  function deviceArgs(serial, ...rest) {
    return serial ? ['-s', String(serial), ...rest] : [...rest]
  }

  return {
    async status() {
      try {
        const exe = adb()
        const scrcpyPath = scrcpy() || null
        if (!exe) {
          return { ok: false, path: '', version: '', scrcpy: scrcpyPath }
        }
        const result = await run(['version'], { timeout: 8000 })
        const version =
          result.stdout
            .split('\n')
            .find((line) => line.toLowerCase().includes('android debug bridge'))
            ?.trim() ?? ''
        return {
          ok: true,
          path: exe,
          version,
          scrcpy: scrcpyPath,
        }
      } catch (error) {
        return { ok: false, path: '', version: '', scrcpy: null, error: error.message }
      }
    },

    async devices() {
      const result = await run(['devices', '-l'], { timeout: 15_000 })
      const list = []
      for (const line of result.stdout.split('\n').slice(1)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        const parts = trimmed.split(/\s+/)
        const serial = parts.shift() ?? ''
        const state = parts.shift() ?? ''
        const extra = {}
        for (const token of parts) {
          const [key, value] = token.split(':')
          if (key && value !== undefined) extra[key] = value
        }
        list.push({
          serial,
          state,
          model: (extra.model ?? '').replaceAll('_', ' '),
          product: extra.product ?? '',
          device: extra.device ?? '',
          transport_id: extra.transport_id ?? '',
        })
      }
      return list
    },

    async mdns() {
      const result = await run(['mdns', 'services'], { timeout: 15_000 })
      const text = result.stdout.trim() || result.stderr.trim()
      const list = text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !line.toLowerCase().startsWith('list of discovered'))
      return { raw: text, list }
    },

    async connect(host, port) {
      const target = `${host}${port ? `:${port}` : ':5555'}`
      const result = await run(['connect', target], { timeout: 30_000 })
      const text = `${result.stdout.trim()}${result.stderr.trim()}`
      if (/failed|cannot|refused|unable|no route|timed out/i.test(text)) {
        throw new Error(`连 ${target} 失败：${text}`)
      }
      return { target, code: result.code, text, state: 'device' }
    },

    async pair(host, port, code) {
      if (!code || !String(code).trim()) throw new Error('配对要填设备上显示的 6 位配对码')
      const target = `${host}:${port}`
      const result = await run(['pair', target, String(code).trim()], { timeout: 30_000 })
      const text = `${result.stdout.trim()}${result.stderr.trim()}`
      if (!/successfully paired/i.test(text)) throw new Error(`配对失败：${text}`)
      return { target, text }
    },

    async disconnect(host, port) {
      const target = `${host}${port ? `:${port}` : ':5555'}`
      const result = await run(['disconnect', target], { timeout: 10_000 })
      return { target, text: `${result.stdout.trim()}${result.stderr.trim()}` }
    },

    async shell(serial, command, timeout = 20_000) {
      const result = await run(deviceArgs(serial, 'shell', String(command)), { timeout })
      return { code: result.code, stdout: result.stdout, stderr: result.stderr }
    },

    async push(serial, local, remote) {
      const result = await run(deviceArgs(serial, 'push', String(local), String(remote)), { timeout: 10 * 60_000 })
      if (result.code !== 0) throw new Error(`${result.stdout.trim()}${result.stderr.trim()}`)
      return { code: 0, text: result.stdout.trim() }
    },

    async pull(serial, remote, saveTo) {
      await mkdir(dirname(String(saveTo)), { recursive: true })
      const result = await run(deviceArgs(serial, 'pull', String(remote), String(saveTo)), { timeout: 10 * 60_000 })
      if (result.code !== 0) throw new Error(`${result.stdout.trim()}${result.stderr.trim()}`)
      return { code: 0, text: result.stdout.trim(), path: saveTo }
    },

    async install(serial, apk, reinstall) {
      const args = deviceArgs(serial, 'install')
      if (reinstall) args.push('-r')
      args.push(String(apk))
      const result = await run(args, { timeout: 10 * 60_000 })
      const text = `${result.stdout.trim()}${result.stderr.trim()}`
      if (!/success/i.test(text)) throw new Error(`安装失败：${text}`)
      return { text }
    },

    async uninstall(serial, pkg) {
      const result = await run(deviceArgs(serial, 'uninstall', String(pkg)), { timeout: 60_000 })
      return { text: `${result.stdout.trim()}${result.stderr.trim()}` }
    },

    async packages(serial, filter) {
      const result = await run(deviceArgs(serial, 'shell', 'pm list packages -3'), { timeout: 30_000 })
      const needle = String(filter ?? '').toLowerCase()
      return result.stdout
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.startsWith('package:'))
        .map((line) => line.slice('package:'.length).trim())
        .filter((name) => !needle || name.toLowerCase().includes(needle))
        .sort()
    },

    async screenshot(serial, saveTo) {
      const png = await new Promise((resolvePromise, rejectPromise) => {
        const exe = adb()
        if (!exe) return rejectPromise(new Error('没找到 adb.exe'))
        const child = spawn(exe, deviceArgs(serial, 'exec-out', 'screencap', '-p'), {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        const chunks = []
        const timer = setTimeout(() => {
          try {
            child.kill()
          } catch {
            /* ignore */
          }
          rejectPromise(new Error('adb screencap 超时'))
        }, 20_000)
        child.stdout.on('data', (chunk) => chunks.push(chunk))
        child.on('error', (error) => {
          clearTimeout(timer)
          rejectPromise(error)
        })
        child.on('close', () => {
          clearTimeout(timer)
          resolvePromise(Buffer.concat(chunks))
        })
      })
      await mkdir(dirname(String(saveTo)), { recursive: true })
      await writeFile(saveTo, png)
      return { bytes: png.length, path: saveTo }
    },

    async input(serial, kind, a, b, c, d, text, duration) {
      const args = deviceArgs(serial, 'shell', 'input')
      switch (kind) {
        case 'tap':
          args.push('tap', String(a), String(b))
          break
        case 'swipe':
          args.push('swipe', String(a), String(b), String(c), String(d), String(duration ?? 200))
          break
        case 'text':
          args.push('text', String(text ?? ''))
          break
        case 'key':
          args.push('keyevent', String(a ?? text ?? ''))
          break
        default:
          throw new Error(`不支持的输入类型: ${kind}`)
      }
      const result = await run(args, { timeout: 20_000 })
      return { code: result.code, text: `${result.stdout}${result.stderr}`.trim() }
    },

    async mirrorStart(serial, fps, quality, scale) {
      await this.screenshot(serial, join(dataDir, 'cache', 'mirror-probe.png')).catch((error) => {
        throw new Error(`设备不可用: ${error.message}`)
      })
      this.mirrorStop()
      const session = ++mirrorSession
      const interval = Math.max(1000 / Math.max(1, Math.min(30, Number(fps) || 12)), 60)
      const stop = { active: true, timer: null }
      mirror = stop
      const qualityValue = Math.max(20, Math.min(95, Number(quality) || 70))
      const tick = async () => {
        if (!stop.active) return
        const started = Date.now()
        try {
          const frame = await this.screenshotRaw(serial)
          if (!stop.active) return
          emit('adb://frame', {
            session,
            w: frame.width,
            h: frame.height,
            srcW: frame.width,
            srcH: frame.height,
            bytes: frame.data.length,
            data: frame.data.toString('base64'),
            png: true,
            quality: qualityValue,
            scale: Number(scale) || 1,
          })
        } catch (error) {
          emit('adb://error', { session, msg: error.message })
        }
        if (!stop.active) return
        stop.timer = setTimeout(tick, Math.max(60, interval - (Date.now() - started)))
      }
      tick()
      return session
    },

    mirrorStop() {
      if (mirror) {
        mirror.active = false
        if (mirror.timer) clearTimeout(mirror.timer)
        mirror = null
      }
      return null
    },

    async screenshotRaw(serial) {
      return new Promise((resolvePromise, rejectPromise) => {
        const exe = adb()
        if (!exe) return rejectPromise(new Error('没找到 adb.exe'))
        const child = spawn(exe, deviceArgs(serial, 'exec-out', 'screencap', '-p'), {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        const chunks = []
        const timer = setTimeout(() => {
          try {
            child.kill()
          } catch {
            /* ignore */
          }
          rejectPromise(new Error('adb screencap 超时'))
        }, 15_000)
        child.stdout.on('data', (chunk) => chunks.push(chunk))
        child.on('error', (error) => {
          clearTimeout(timer)
          rejectPromise(error)
        })
        child.on('close', () => {
          clearTimeout(timer)
          const data = Buffer.concat(chunks)
          if (data.length < 24) return rejectPromise(new Error('设备没有返回画面'))
          const width = data.readUInt32BE(16)
          const height = data.readUInt32BE(20)
          resolvePromise({ data, width, height })
        })
      })
    },

    scrcpyState() {
      const running = !!scrcpyChild && scrcpyChild.exitCode === null && !scrcpyChild.killed
      if (!running) scrcpyChild = null
      return { running, path: scrcpy() || null }
    },

    scrcpyRun(serial, args) {
      const exe = scrcpy()
      if (!exe) throw new Error('没找到 scrcpy.exe（可放到 PATH 或 C:/scrcpy/scrcpy.exe）')
      this.scrcpyStop()
      const extra = String(args ?? '').split(/\s+/).filter(Boolean)
      const fullArgs = serial ? ['-s', String(serial), ...extra] : extra
      const child = spawn(exe, fullArgs, {
        windowsHide: false,
        detached: true,
        stdio: 'ignore',
      })
      scrcpyChild = child
      child.on('close', () => {
        if (scrcpyChild === child) scrcpyChild = null
      })
      child.unref()
      return { pid: child.pid ?? 0 }
    },

    scrcpyStop() {
      if (scrcpyChild) {
        try {
          scrcpyChild.kill()
        } catch {
          /* ignore */
        }
        scrcpyChild = null
      }
      return null
    },

    dispose() {
      this.mirrorStop()
      this.scrcpyStop()
    },
  }
}
