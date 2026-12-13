/**
 * Logic-analyzer capture through sigrok-cli, matching KDock's logic page.
 *
 * The device list comes from `sigrok-cli --scan` (plus `--show` for supported
 * samplerates), and one capture runs `sigrok-cli -O binary` into a temp file.
 * Data is returned base64-packed with the same unitsize inference the desktop
 * app uses (8-channel fx2lafw = 1 byte/sample, 16-channel = 2).
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

const SEARCH_DIRS = [
  'C:/Program Files/sigrok/sigrok-cli',
  'C:/Program Files/sigrok',
  'D:/ENV',
  'F:/ENV',
  'I:/ENV',
  'D:/env',
]
const MAX_SAMPLES = 20_000_000

function findCli() {
  const pathEnv = process.env.PATH ?? ''
  for (const root of pathEnv.split(';')) {
    const candidate = root.trim() ? join(root.trim(), 'sigrok-cli.exe') : ''
    if (candidate && existsSync(candidate)) return candidate
  }
  for (const dir of SEARCH_DIRS) {
    const candidate = join(dir, 'sigrok-cli.exe')
    if (existsSync(candidate)) return candidate
    const nested = join(dir, 'sigrok-cli', 'sigrok-cli.exe')
    if (existsSync(nested)) return nested
  }
  return ''
}

function runBoth(exe, args, timeout = 20_000) {
  return new Promise((resolveRun) => {
    const child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      resolveRun({ stdout, stderr, code: -1 })
    }, timeout)
    child.on('error', (error) => {
      clearTimeout(timer)
      resolveRun({ stdout, stderr: stderr || error.message, code: -1 })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveRun({ stdout, stderr, code })
    })
  })
}

export function parseDevices(text) {
  const out = []
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('The following') || trimmed.startsWith('demo -')) continue
    const parts = trimmed.split(' - ')
    if (parts.length < 2) continue
    const id = parts[0].trim()
    let rest = parts.slice(1).join(' - ')
    let channels = []
    const withIndex = rest.lastIndexOf(' with ')
    if (withIndex >= 0) {
      const tail = rest.slice(withIndex + 6)
      rest = rest.slice(0, withIndex)
      const colon = tail.indexOf(': ')
      if (colon >= 0) {
        channels = tail
          .slice(colon + 2)
          .split(/\s+/)
          .map((name) => name.replace(/[,.]$/, '').trim())
          .filter(Boolean)
      }
    }
    out.push({ id, name: rest.trim(), channels })
  }
  return out
}

export function parseRates(text) {
  const rates = []
  let on = false
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!on) {
      if (trimmed.startsWith('samplerate') && trimmed.includes('supported')) on = true
      continue
    }
    const parts = trimmed.split(/\s+/)
    if (parts.length < 2) break
    const value = parseHz(parts[0], parts[1])
    if (!value) break
    rates.push(value)
  }
  return rates
}

function parseHz(number, unit) {
  const value = Number.parseFloat(number)
  if (!Number.isFinite(value)) return 0
  switch (unit.toLowerCase()) {
    case 'khz':
      return Math.round(value * 1e3)
    case 'mhz':
      return Math.round(value * 1e6)
    case 'ghz':
      return Math.round(value * 1e9)
    default:
      return Math.round(value)
  }
}

export function inferBps(totalChans, enabledChans, requested, byteLength) {
  const fallback = totalChans > 8 ? 2 : 1
  if (requested > 0) {
    const req = requested
    if (enabledChans <= 8 && byteLength === req) return 1
    if (byteLength === req * 2) return 2
    if (enabledChans > 8 && byteLength % 2 === 0) return 2
  }
  if (byteLength % fallback === 0) return fallback
  const alt = fallback === 1 ? 2 : 1
  if (byteLength % alt === 0) return alt
  throw new Error(`返回的数据长度不是 ${fallback} 字节/采样的整数值（${byteLength} 字节）`)
}

export function createLogic({ dataDir, emit }) {
  const channelCache = new Map()

  async function totalChannels(cli, id) {
    if (channelCache.has(id)) return channelCache.get(id)
    const show = await runBoth(cli, ['-d', id, '--show'])
    let total = 8
    for (const line of show.stdout.split(/\r?\n/)) {
      const match = / with\s+(\d+)\s+channels/.exec(line)
      if (match) {
        total = Number(match[1])
        break
      }
    }
    channelCache.set(id, total)
    return total
  }

  return {
    async devices() {
      const cli = findCli()
      if (!cli) throw new Error('没找到 sigrok-cli.exe —— 到「环境配置」页装 sigrok-cli，或者把它的目录加进 PATH')
      const scan = await runBoth(cli, ['--scan'])
      if (scan.code !== 0 && !scan.stdout.trim()) {
        throw new Error(scan.stderr.trim() || 'sigrok-cli 扫描失败')
      }
      const devices = parseDevices(scan.stdout)
      const warnings = scan.stderr
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith('sr:'))
        .slice(0, 6)
      for (const device of devices) {
        const show = await runBoth(cli, ['-d', device.id, '--show'])
        let rates = parseRates(show.stdout)
        if (rates.length === 0) {
          await new Promise((resolve) => setTimeout(resolve, 400))
          const retry = await runBoth(cli, ['-d', device.id, '--show'])
          rates = parseRates(retry.stdout)
        }
        device.rates = rates
        for (const line of show.stdout.split(/\r?\n/)) {
          const match = / with\s+(\d+)\s+channels/.exec(line)
          if (match) {
            channelCache.set(device.id, Number(match[1]))
            break
          }
        }
      }
      return {
        cli,
        devices,
        warnings,
        raw: scan.stdout.split(/\r?\n/).slice(0, 8).join('\n'),
      }
    },

    async capture({ device, rate, samples, channels }) {
      const cli = findCli()
      if (!cli) throw new Error('没找到 sigrok-cli.exe —— 到「环境配置」页装 sigrok-cli，或者把它的目录加进 PATH')
      if (!String(device ?? '').trim()) throw new Error('没有选设备')
      const samplerate = Number(rate) || 0
      if (!samplerate) throw new Error('采样率不能为 0')
      const wanted = Array.isArray(channels) ? channels.filter(Boolean) : []
      if (wanted.length === 0) throw new Error('至少要选一个通道')
      if (wanted.length > 16) throw new Error('这一版最多支持 16 个通道')
      const count = Math.min(MAX_SAMPLES, Math.max(1, Number(samples) || 1000))
      const dir = join(dataDir, 'logic')
      await mkdir(dir, { recursive: true })
      const stamp = Date.now()
      const bin = join(dir, `cap-${stamp}.bin`)
      const log = join(dir, `cap-${stamp}.log`)
      const total = await totalChannels(cli, device)
      const args = [
        '-d', String(device),
        '-C', wanted.join(','),
        '--config', `samplerate=${samplerate}`,
        '--samples', String(count),
        '-O', 'binary',
        '-o', bin,
      ]
      const run = await runBoth(cli, args, Math.min(600, Math.ceil(count / samplerate) + 31) * 1000)
      let bytes = Buffer.alloc(0)
      let logText = run.stderr
      try {
        bytes = await readFile(bin)
      } catch {
        /* capture wrote nothing */
      }
      try {
        logText = `${await readFile(log, 'utf8')}\n${run.stderr}`
      } catch {
        /* no log file */
      }
      await rm(bin, { force: true }).catch(() => {})
      await rm(log, { force: true }).catch(() => {})
      if (bytes.length === 0) {
        const message = (logText.trim().split(/\r?\n/).filter(Boolean).pop() ?? '').trim()
        const hint = message.includes('LIBUSB_ERROR_ACCESS')
          ? '设备被占用 / 需要重新插拔（或让 Windows 重启一下这个 USB 设备）'
          : message.includes('No such device')
            ? '设备掉线了（检查线缆 / 重新插拔）'
            : ''
        throw new Error(
          message ? `没采到数据：${hint ? `${hint}；` : ''}${message}` : `没采到数据（设备 ${device}）`,
        )
      }
      const bps = inferBps(total, wanted.length, count, bytes.length)
      const got = Math.floor(bytes.length / bps)
      const warning = got < count ? `设备只采到 ${got} / ${count} 点` : null
      emit('logic://capture', { device, samples: got })
      return {
        rate: samplerate,
        n: got,
        bps,
        requested: count,
        channels: wanted,
        data: bytes.toString('base64'),
        warning,
        log: logText.split(/\r?\n/).slice(0, 6).join('\n'),
      }
    },
  }
}
