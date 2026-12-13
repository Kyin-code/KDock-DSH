/**
 * Native link manager for the KDock panel.
 *
 * Mirrors the desktop app's `MainLinks` model: stable slots, one live endpoint
 * per slot, a session log, byte/character counters and the same events
 * (`link://data`, `link://tail`, `link://state`, `link://error`,
 * `main://opened`). Serial goes through a Windows PowerShell relay; TCP, UDP
 * and SSH are native Node / OpenSSH processes.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createSocket as createUdpSocket } from 'node:dgram'
import * as net from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const LIST_PORTS = join(HERE, 'list-ports.ps1')
const SERIAL_RELAY = join(HERE, 'serial-relay.ps1')
const MAX_LOG_LINES = 40_000
const POLL_TIMEOUT_MS = 50

const POWERSHELL = process.env.SystemRoot
  ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : 'powershell.exe'

/** @typedef {'TX' | 'RX' | 'SYS'} Direction */

/** @param {Buffer} bytes */
export function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).toUpperCase().padStart(2, '0')).join(' ')
}

/** @param {Buffer} bytes */
export function asciiColumn(bytes) {
  let out = ''
  for (const byte of bytes) out += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '.'
  return out
}

/** KDock's hex parser: whitespace / comma separated tokens, `0x` prefixes, `_` groups. */
export function hexToBytes(text) {
  const tokens = String(text).split(/[\s,]+/).filter(Boolean)
  const out = []
  let bare = ''
  const flush = () => {
    if (bare.length % 2 !== 0) throw new Error(`HEX 有效位数为奇数（${bare.length} 位）`)
    for (let index = 0; index < bare.length; index += 2) out.push(parseInt(bare.slice(index, index + 2), 16))
    bare = ''
  }
  for (const token of tokens) {
    const prefixed = /^0[xX](.*)$/.exec(token)
    if (prefixed) {
      flush()
      let digits = prefixed[1].replaceAll('_', '')
      if (digits.length === 0) throw new Error('不是合法的 hex 字符: "0x"')
      if (!/^[0-9a-fA-F]+$/.test(digits)) throw new Error(`不是合法的 hex 字符: ${token}`)
      if (digits.length % 2 !== 0) digits = `0${digits}`
      bare += digits
      continue
    }
    const digits = token.replaceAll('_', '')
    if (!/^[0-9a-fA-F]*$/.test(digits)) {
      const bad = [...token].find((char) => !/[0-9a-fA-F_]/.test(char))
      throw new Error(`不是合法的 hex 字符: ${JSON.stringify(bad)}`)
    }
    bare += digits
  }
  flush()
  return Buffer.from(out)
}

/** UI line ending labels → bytes. */
function lineEndingBytes(name) {
  const key = String(name ?? '').trim().toUpperCase()
  if (key === '' || key === 'NONE' || key === '无') return Buffer.alloc(0)
  if (key === 'CR' || key === '\\R') return Buffer.from('\r')
  if (key === 'LF' || key === '\\N') return Buffer.from('\n')
  if (key === 'CRLF' || key === '\\R\\N') return Buffer.from('\r\n')
  throw new Error(`未知行尾: ${name}`)
}

function stripTrailingNewlines(text) {
  let end = text.length
  for (;;) {
    if (text.endsWith('\r\n', end)) end -= 2
    else if (end > 0 && (text[end - 1] === '\n' || text[end - 1] === '\r')) end -= 1
    else break
  }
  return text.slice(0, end)
}

/** @param {string} payload @param {string} mode @param {string} ending @param {boolean} raw */
function encodePayload(payload, mode, ending, raw) {
  if (raw) return Buffer.from(payload, 'utf8')
  if (mode === 'hex') return hexToBytes(payload)
  if (mode === 'text') return Buffer.concat([Buffer.from(stripTrailingNewlines(payload), 'utf8'), lineEndingBytes(ending)])
  throw new Error(`未知发送模式: ${mode}`)
}

function charCount(bytes) {
  return [...bytes.toString('utf8')].length
}

function endpointLabel(endpoint) {
  switch (endpoint?.mode) {
    case 'serial': {
      const config = endpoint.config ?? {}
      return `${endpoint.port} @ ${config.baud ?? '?'} ${config.data_bits ?? '?'}${(config.parity ?? 'none')[0]?.toUpperCase() ?? ''}${config.stop_bits ?? '?'}`
    }
    case 'tcp_client':
      return `TCP ${endpoint.host}:${endpoint.port}`
    case 'tcp_server':
      return `TCP 监听 ${endpoint.host || '0.0.0.0'}:${endpoint.port}`
    case 'udp': {
      const local = `${endpoint.local_addr || '0.0.0.0'}:${endpoint.local_port}`
      return endpoint.remote_host && endpoint.remote_port ? `UDP ${local} → ${endpoint.remote_host}:${endpoint.remote_port}` : `UDP 本地 ${local}`
    }
    case 'ssh':
      return `SSH ${endpoint.user ? `${endpoint.user}@` : ''}${endpoint.host}${endpoint.port ? `:${endpoint.port}` : ''}`
    default:
      return 'unknown'
  }
}

export function createLinkManager({ emit, dataDir }) {
  /** @type {Map<number, any>} */
  const slots = new Map()
  /** @type {Map<number, any>} */
  const extras = new Map()
  let extraSeq = 1
  let activeId = 1
  let disposed = false

  function slotOf(id) {
    const key = Math.max(1, Number(id) || activeId || 1)
    let slot = slots.get(key)
    if (!slot) {
      slot = {
        id: key,
        endpoint: null,
        label: null,
        connected: false,
        listening: false,
        reconnecting: false,
        reconnectAttempt: 0,
        openedAt: 0,
        txBytes: 0,
        rxBytes: 0,
        txChars: 0,
        rxChars: 0,
        log: [],
        socket: null,
        server: null,
        udp: null,
        udpPeer: null,
        proc: null,
        serialReady: false,
        serialPending: [],
        rxFraming: { mode: 'auto', gap_ms: 20 },
        ascii: false,
        subscribers: new Set(),
        extra: false,
      }
      slots.set(key, slot)
    }
    return slot
  }

  function resolve(id) {
    return slotOf(id ?? activeId)
  }

  function summary(slot) {
    return {
      id: slot.id,
      connected: !!slot.connected,
      listening: !!slot.listening,
      reconnecting: !!slot.reconnecting,
      reconnect_attempt: slot.reconnectAttempt,
      mode: slot.endpoint?.mode ?? null,
      label: slot.label,
      tx_bytes: slot.txBytes,
      rx_bytes: slot.rxBytes,
      log_lines: slot.log.length,
    }
  }

  function stats(slot) {
    const elapsed = slot.openedAt ? Date.now() - slot.openedAt : 0
    const seconds = Math.max(elapsed / 1000, 0.001)
    return {
      ...summary(slot),
      tx_chars: slot.txChars,
      rx_chars: slot.rxChars,
      elapsed_ms: elapsed,
      tx_rate: slot.txBytes / seconds,
      rx_rate: slot.rxBytes / seconds,
    }
  }

  function systemLine(slot, text) {
    slot.log.push({ ts_ms: Date.now(), dir: 'SYS', data: bytesToHex(Buffer.from(text, 'utf8')) })
    if (slot.log.length > MAX_LOG_LINES) slot.log.splice(0, slot.log.length - MAX_LOG_LINES)
  }

  function pushRx(slot, bytes) {
    if (!bytes || bytes.length === 0) return
    slot.rxBytes += bytes.length
    slot.rxChars += charCount(bytes)
    const ts = Date.now()
    slot.log.push({ ts_ms: ts, dir: 'RX', data: bytesToHex(bytes) })
    if (slot.log.length > MAX_LOG_LINES) slot.log.splice(0, slot.log.length - MAX_LOG_LINES)
    if (slot.extra) {
      emit('seq://data', { id: slot.id, text: bytes.toString('utf8'), hex: bytesToHex(bytes) })
    } else {
      emit('link://data', {
        slot_id: slot.id,
        ts_ms: ts,
        hex: bytesToHex(bytes),
        text: bytes.toString('utf8'),
        ascii: asciiColumn(bytes),
      })
    }
    for (const subscriber of slot.subscribers) {
      try {
        subscriber(bytes)
      } catch {
        /* a subscriber never breaks the link */
      }
    }
  }

  function setState(slot, state) {
    if (slot.extra) return
    emit('link://state', { slot_id: slot.id, state })
  }

  function fail(slot, error) {
    const message = error instanceof Error ? error.message : String(error)
    emit(slot.extra ? 'seq://error' : 'link://error', slot.extra ? { id: slot.id, message } : { slot_id: slot.id, message })
  }

  function clearEndpoint(slot) {
    slot.endpoint = null
    slot.label = null
    slot.connected = false
    slot.listening = false
    slot.openedAt = 0
    slot.socket = null
    slot.server = null
    slot.udp = null
    slot.udpPeer = null
    slot.proc = null
    slot.serialReady = false
    slot.serialPending = []
  }

  function attachSocket(slot, socket, label) {
    slot.socket = socket
    slot.connected = true
    slot.label = label
    slot.openedAt = Date.now()
    socket.setNoDelay?.(true)
    socket.on('data', (bytes) => pushRx(slot, bytes))
    socket.on('error', (error) => fail(slot, error))
    socket.on('close', () => {
      if (slot.socket !== socket) return
      slot.connected = false
      slot.socket = null
      slot.openedAt = 0
      setState(slot, 'closed')
      emit('link://tail', { slot_id: slot.id, chunk: null })
    })
  }

  async function open(id, endpoint) {
    const slot = resolve(id)
    if (!endpoint || typeof endpoint !== 'object' || typeof endpoint.mode !== 'string') {
      throw new Error('连接参数缺少 mode')
    }
    if (slot.connected || slot.listening) throw new Error('已有一个连接，请先断开')
    slot.endpoint = endpoint
    slot.label = endpointLabel(endpoint)
    systemLine(slot, `open ${slot.label}`)
    setState(slot, 'connecting')

    const mode = endpoint.mode
    if (mode === 'tcp_client') return openTcpClient(slot, endpoint)
    if (mode === 'tcp_server') return openTcpServer(slot, endpoint)
    if (mode === 'udp') return openUdp(slot, endpoint)
    if (mode === 'serial') return openSerial(slot, endpoint)
    if (mode === 'ssh') return openSsh(slot, endpoint)
    clearEndpoint(slot)
    throw new Error(`不支持的连接类型: ${mode}`)
  }

  function opened(slot) {
    if (!slot.extra) {
      emit('main://opened', {
        slot_id: slot.id,
        by: 'user',
        endpoint: slot.endpoint,
      })
    }
    setState(slot, 'connected')
    return `已连接 ${slot.label}`
  }

  function openTcpClient(slot, endpoint) {
    return new Promise((resolvePromise, rejectPromise) => {
      const options = { host: String(endpoint.host || '127.0.0.1'), port: Number(endpoint.port) }
      if (endpoint.local_addr) options.localAddress = endpoint.local_addr
      const socket = net.connect(options)
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        socket.destroy()
        clearEndpoint(slot)
        rejectPromise(new Error(`连接 ${options.host}:${options.port} 超时`))
      }, 10_000)
      socket.once('connect', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        attachSocket(slot, socket, slot.label)
        resolvePromise(opened(slot))
      })
      socket.once('error', (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        clearEndpoint(slot)
        setState(slot, 'closed')
        rejectPromise(new Error(`连接 ${options.host}:${options.port} 失败: ${error.message}`))
      })
    })
  }

  function openTcpServer(slot, endpoint) {
    const host = String(endpoint.host || '0.0.0.0')
    const port = Number(endpoint.port)
    return new Promise((resolvePromise, rejectPromise) => {
      const server = net.createServer()
      let settled = false
      server.once('error', (error) => {
        if (settled) return
        settled = true
        try {
          server.close()
        } catch {
          /* already closed */
        }
        clearEndpoint(slot)
        setState(slot, 'closed')
        rejectPromise(new Error(`监听 ${host}:${port} 失败: ${error.message}`))
      })
      server.listen({ host, port }, () => {
        if (settled) return
        settled = true
        slot.server = server
        slot.listening = true
        slot.openedAt = Date.now()
        setState(slot, 'listening')
        systemLine(slot, `listen ${host}:${port}`)
        emit('main://opened', { slot_id: slot.id, by: 'user', endpoint: slot.endpoint })
        resolvePromise(`TCP 监听 ${host}:${port}`)
      })
      server.on('connection', (socket) => {
        if (slot.socket) {
          try {
            socket.destroy()
          } catch {
            /* ignore */
          }
          return
        }
        slot.listening = false
        const peer = `${socket.remoteAddress || '?'}:${socket.remotePort || '?'}`
        attachSocket(slot, socket, `${slot.label} ← ${peer}`)
        setState(slot, 'connected')
      })
      server.on('close', () => {
        slot.listening = false
      })
    })
  }

  function openUdp(slot, endpoint) {
    return new Promise((resolvePromise, rejectPromise) => {
      const socket = createUdpSocket('udp4')
      let settled = false
      socket.once('error', (error) => {
        if (settled) return
        settled = true
        try {
          socket.close()
        } catch {
          /* ignore */
        }
        clearEndpoint(slot)
        setState(slot, 'closed')
        rejectPromise(new Error(`UDP 绑定失败: ${error.message}`))
      })
      socket.bind(Number(endpoint.local_port), endpoint.local_addr || undefined, () => {
        if (settled) return
        settled = true
        slot.udp = socket
        slot.connected = true
        slot.openedAt = Date.now()
        if (endpoint.remote_host && endpoint.remote_port) {
          slot.udpPeer = { address: endpoint.remote_host, port: Number(endpoint.remote_port) }
        }
        socket.on('message', (message, rinfo) => {
          slot.udpPeer = { address: rinfo.address, port: rinfo.port }
          pushRx(slot, message)
        })
        socket.on('error', (error) => fail(slot, error))
        resolvePromise(opened(slot))
      })
    })
  }

  function openSerial(slot, endpoint) {
    const config = endpoint.config ?? {}
    const parity = String(config.parity ?? 'none')
    const relayParity = parity === 'odd' ? 'Odd' : parity === 'even' ? 'Even' : 'None'
    const dataBits = String(config.data_bits ?? 'eight') === 'seven' ? 7 : 8
    const stopBits = String(config.stop_bits ?? 'one') === 'two' ? 'Two' : 'One'
    const flow = String(config.flow_control ?? 'none')
    const handshake = flow === 'hardware' ? 'Hardware' : flow === 'software' ? 'Software' : 'None'
    return new Promise((resolvePromise, rejectPromise) => {
      let child
      try {
        child = spawn(
          POWERSHELL,
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            SERIAL_RELAY,
            '-Port',
            String(endpoint.port),
            '-Baud',
            String(Number(config.baud) || 115_200),
            '-Parity',
            relayParity,
            '-DataBits',
            String(dataBits),
            '-StopBits',
            stopBits,
            '-Handshake',
            handshake,
            '-Dtr',
            config.dtr === false ? '0' : '1',
            '-Rts',
            config.rts ? '1' : '0',
          ],
          { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
        )
      } catch (error) {
        clearEndpoint(slot)
        rejectPromise(error)
        return
      }
      slot.proc = child
      let settled = false
      let buffer = ''
      const stdout = child.stdout
      stdout.setEncoding('utf8')
      stdout.on('data', (chunk) => {
        buffer += chunk
        let index
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index).replace(/\r$/, '')
          buffer = buffer.slice(index + 1)
          handleRelayLine(line)
        }
      })
      child.stderr.setEncoding('utf8')
      let stderr = ''
      child.stderr.on('data', (chunk) => {
        stderr += chunk
      })
      child.on('error', (error) => {
        if (!settled) {
          settled = true
          clearEndpoint(slot)
          rejectPromise(error)
          return
        }
        fail(slot, error)
      })
      child.on('close', () => {
        slot.proc = null
        const wasConnected = slot.connected
        slot.connected = false
        slot.openedAt = 0
        if (!settled) {
          settled = true
          clearEndpoint(slot)
          rejectPromise(new Error(`串口 ${endpoint.port} 打开失败: ${stderr.trim() || '进程已退出'}`))
          return
        }
        if (wasConnected) setState(slot, 'closed')
      })

      function handleRelayLine(line) {
        if (line === 'OK OPEN') {
          if (settled) return
          settled = true
          slot.connected = true
          slot.openedAt = Date.now()
          resolvePromise(opened(slot))
          return
        }
        if (line.startsWith('RX ')) {
          try {
            pushRx(slot, Buffer.from(line.slice(3), 'base64'))
          } catch {
            /* malformed frame from the relay */
          }
          return
        }
        if (line.startsWith('ERR ')) {
          const message = line.slice(4)
          if (!settled) {
            settled = true
            try {
              child.kill()
            } catch {
              /* ignore */
            }
            clearEndpoint(slot)
            rejectPromise(new Error(`串口 ${endpoint.port}: ${message}`))
          } else {
            fail(slot, message)
          }
        }
      }
    })
  }

  function findSsh() {
    return process.env.SystemRoot
      ? join(process.env.SystemRoot, 'System32', 'OpenSSH', 'ssh.exe')
      : 'ssh.exe'
  }

  function openSsh(slot, endpoint) {
    const host = String(endpoint.host || '')
    if (!host) return Promise.reject(new Error('SSH 主机不能为空'))
    const user = String(endpoint.user || '')
    const port = Number(endpoint.port) || 22
    const args = ['-tt']
    if (endpoint.password) args.push('-o', 'PreferredAuthentications=password,keyboard-interactive')
    args.push('-o', 'StrictHostKeyChecking=accept-new')
    args.push('-p', String(port))
    if (endpoint.extra) args.push(...String(endpoint.extra).split(/\s+/).filter(Boolean))
    args.push(user ? `${user}@${host}` : host)
    const ssh = findSsh()
    return new Promise((resolvePromise, rejectPromise) => {
      let child
      try {
        child = spawn(ssh, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      } catch (error) {
        clearEndpoint(slot)
        rejectPromise(error)
        return
      }
      slot.proc = child
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try {
          child.kill()
        } catch {
          /* ignore */
        }
        clearEndpoint(slot)
        rejectPromise(new Error(`SSH ${host}:${port} 连接超时`))
      }, 15_000)
      child.stdout.on('data', (bytes) => {
        if (!settled && bytes.length > 0) {
          settled = true
          clearTimeout(timer)
          slot.connected = true
          slot.openedAt = Date.now()
          setState(slot, 'connected')
          emit('main://opened', { slot_id: slot.id, by: 'user', endpoint: slot.endpoint })
          resolvePromise(`已连接 ${slot.label}`)
        }
        pushRx(slot, bytes)
      })
      child.stderr.on('data', (bytes) => pushRx(slot, bytes))
      child.on('error', (error) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          clearEndpoint(slot)
          rejectPromise(error)
          return
        }
        fail(slot, error)
      })
      child.on('close', (code) => {
        slot.proc = null
        slot.connected = false
        slot.openedAt = 0
        if (!settled) {
          settled = true
          clearTimeout(timer)
          clearEndpoint(slot)
          rejectPromise(new Error(`SSH 连接失败（退出码 ${code}）`))
          return
        }
        setState(slot, 'closed')
      })
      // Windows OpenSSH needs a moment before it is ready for input; a trailing
      // newline makes the remote shell draw its prompt immediately.
      setTimeout(() => {
        try {
          child.stdin.write('\r')
        } catch {
          /* the process may already be gone */
        }
      }, 400)
    })
  }

  async function write(id, payload, mode, lineEnding, raw) {
    const slot = resolve(id)
    const bytes = encodePayload(String(payload ?? ''), String(mode || 'text'), String(lineEnding || 'none'), !!raw)
    if (bytes.length === 0) throw new Error('没有可发送的内容')
    await rawWrite(slot, bytes)
    slot.txBytes += bytes.length
    slot.txChars += charCount(bytes)
    slot.log.push({ ts_ms: Date.now(), dir: 'TX', data: bytesToHex(bytes) })
    if (slot.log.length > MAX_LOG_LINES) slot.log.splice(0, slot.log.length - MAX_LOG_LINES)
    return { bytes: bytes.length, hex: bytesToHex(bytes), ascii: asciiColumn(bytes), text: bytes.toString('utf8') }
  }

  function rawWrite(slot, bytes) {
    if (slot.socket && slot.connected && slot.endpoint?.mode !== 'tcp_server') {
      return new Promise((resolvePromise, rejectPromise) => {
        slot.socket.write(bytes, (error) => (error ? rejectPromise(error) : resolvePromise(undefined)))
      })
    }
    if (slot.endpoint?.mode === 'tcp_server') {
      if (!slot.socket) throw new Error('还没有客户端连进来')
      return new Promise((resolvePromise, rejectPromise) => {
        slot.socket.write(bytes, (error) => (error ? rejectPromise(error) : resolvePromise(undefined)))
      })
    }
    if (slot.udp) {
      if (!slot.udpPeer) throw new Error('还没有对端地址：先收到一包或填写远端地址')
      return new Promise((resolvePromise, rejectPromise) => {
        slot.udp.send(bytes, slot.udpPeer.port, slot.udpPeer.address, (error) =>
          error ? rejectPromise(error) : resolvePromise(undefined),
        )
      })
    }
    if (slot.proc && slot.proc.stdin.writable) {
      const line = bytes.toString('base64')
      if (slot.endpoint?.mode === 'serial') {
        slot.proc.stdin.write(`TX ${line}\n`)
      } else {
        slot.proc.stdin.write(bytes)
      }
      return Promise.resolve()
    }
    throw new Error('当前没有打开的连接')
  }

  async function close(id) {
    const slot = resolve(id)
    const label = slot.label || 'link'
    try {
      if (slot.proc) {
        try {
          if (slot.endpoint?.mode === 'serial') slot.proc.stdin.write('CLOSE\n')
          else slot.proc.kill()
        } catch {
          /* ignore */
        }
      }
      if (slot.socket) {
        try {
          slot.socket.destroy()
        } catch {
          /* ignore */
        }
      }
      if (slot.server) {
        try {
          slot.server.close()
        } catch {
          /* ignore */
        }
      }
      if (slot.udp) {
        try {
          slot.udp.close()
        } catch {
          /* ignore */
        }
      }
    } finally {
      systemLine(slot, `close ${label}`)
      clearEndpoint(slot)
      setState(slot, 'closed')
      emit('link://tail', { slot_id: slot.id, chunk: null })
    }
    return `已断开 ${label}`
  }

  function signals(id, dtr, rts) {
    const slot = resolve(id)
    if (slot.proc && slot.endpoint?.mode === 'serial' && slot.proc.stdin.writable) {
      if (typeof dtr === 'boolean') slot.proc.stdin.write(`DTR ${dtr ? 1 : 0}\n`)
      if (typeof rts === 'boolean') slot.proc.stdin.write(`RTS ${rts ? 1 : 0}\n`)
    }
    return null
  }

  let portsCache = { at: 0, value: [] }
  async function listPorts() {
    if (Date.now() - portsCache.at < 2500) return portsCache.value
    const value = await new Promise((resolvePromise) => {
      if (!existsSync(LIST_PORTS)) return resolvePromise([])
      const child = spawn(
        POWERSHELL,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', LIST_PORTS],
        { windowsHide: true },
      )
      let out = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        out += chunk
      })
      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
        resolvePromise([])
      }, 6000)
      child.on('close', () => {
        clearTimeout(timer)
        try {
          const parsed = JSON.parse(out.trim() || '[]')
          resolvePromise(Array.isArray(parsed) ? parsed : [parsed])
        } catch {
          resolvePromise([])
        }
      })
      child.on('error', () => {
        clearTimeout(timer)
        resolvePromise([])
      })
    })
    portsCache = { at: Date.now(), value }
    return value
  }

  async function saveSession(id, path) {
    const slot = resolve(id)
    const target = String(path || '').trim()
    if (!target) throw new Error('保存路径不能为空')
    await mkdir(dirname(target), { recursive: true })
    const jsonl = slot.log.map((line) => JSON.stringify(line)).join('\n') + (slot.log.length ? '\n' : '')
    if (/\.(log|txt)$/i.test(target)) {
      await writeFile(target, readableLog(slot), 'utf8')
    } else {
      await writeFile(target, jsonl, 'utf8')
      await writeFile(target.replace(/\.[^.\\/]+$/, '.log'), readableLog(slot), 'utf8')
    }
    return slot.log.length
  }

  async function loadSession(id, path) {
    const slot = resolve(id)
    const text = await readFile(String(path), 'utf8')
    const lines = []
    for (const [index, raw] of text.split('\n').entries()) {
      if (!raw.trim()) continue
      let value
      try {
        value = JSON.parse(raw)
      } catch (error) {
        throw new Error(`解析 ${path} 失败（第 ${index + 1} 行）: ${error.message}`)
      }
      if (value && typeof value.data === 'string') {
        lines.push({ ts_ms: Number(value.ts_ms) || Date.now(), dir: String(value.dir || 'SYS'), data: value.data })
      } else if (value && value.hex !== undefined) {
        lines.push({ ts_ms: Date.now(), dir: 'SYS', data: String(value.hex) })
      }
    }
    slot.log = lines
    return lines.length
  }

  async function exportCsv(id, path) {
    const slot = resolve(id)
    const target = String(path || '').trim()
    if (!target) throw new Error('导出路径不能为空')
    await mkdir(dirname(target), { recursive: true })
    const rows = ['ts_ms,dir,hex,ascii']
    for (const line of slot.log) {
      const bytes = Buffer.from(String(line.data).split(/[\s,]+/).filter(Boolean).map((pair) => parseInt(pair, 16)))
      rows.push(`${line.ts_ms},${line.dir},${line.data},"${asciiColumn(bytes).replaceAll('"', '""')}"`)
    }
    await writeFile(target, rows.join('\n'), 'utf8')
    return slot.log.length
  }

  function readableLog(slot) {
    const header = slot.label ? `# KDock session — ${slot.label}\n` : '# KDock session\n'
    const rows = slot.log.map((line) => {
      const bytes = Buffer.from(String(line.data).split(/[\s,]+/).filter(Boolean).map((pair) => parseInt(pair, 16)))
      const stamp = new Date(line.ts_ms).toISOString()
      return `[${stamp}] ${line.dir.padEnd(3)} ${asciiColumn(bytes)}`
    })
    return header + rows.join('\n') + (rows.length ? '\n' : '')
  }

  return {
    async open(id, endpoint) {
      return open(id, endpoint)
    },
    async close(id) {
      return close(id)
    },
    async extraOpen(endpoint) {
      if (!endpoint || typeof endpoint.mode !== 'string') throw new Error('连接参数缺少 mode')
      const id = 1000 + extraSeq++
      const slot = slotOf(id)
      slot.extra = true
      extras.set(id, slot)
      try {
        await open(id, endpoint)
        return { id, label: slot.label }
      } catch (error) {
        extras.delete(id)
        slots.delete(id)
        throw error
      }
    },
    async extraWrite(id, payload, mode, lineEnding, raw) {
      const key = Number(id)
      const slot = extras.get(key)
      if (!slot) throw new Error(`连接 ${id} 不存在（可能已断开）`)
      const bytes = encodePayload(String(payload ?? ''), String(mode || 'text'), String(lineEnding || 'none'), !!raw)
      if (bytes.length === 0) throw new Error('没有可发送的内容')
      await rawWrite(slot, bytes)
      return bytes.length
    },
    async extraClose(id) {
      const key = Number(id)
      const slot = extras.get(key)
      if (!slot) return null
      extras.delete(key)
      try {
        await close(key)
      } catch {
        /* already gone */
      }
      slots.delete(key)
      emit('seq://closed', key)
      return null
    },
    extraList() {
      return [...extras.values()].map((slot) => ({ id: slot.id, label: slot.label }))
    },
    write,
    signals,
    listPorts,
    saveSession,
    loadSession,
    exportCsv,
    summary(id) {
      return summary(resolve(id))
    },
    stats(id) {
      return stats(resolve(id))
    },
    log(id) {
      return resolve(id).log
    },
    clearLog(id) {
      resolve(id).log = []
      return null
    },
    subscribe(id, callback) {
      const slot = resolve(id)
      slot.subscribers.add(callback)
      return () => slot.subscribers.delete(callback)
    },
    endpoint(id) {
      return resolve(id).endpoint
    },
    logSys(id, text) {
      systemLine(resolve(id), text)
      return null
    },
    writeRaw(id, bytes) {
      const slot = resolve(id)
      return rawWrite(slot, Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes))
    },
    list() {
      return [...slots.values()]
        .filter((slot) => !slot.extra)
        .map(summary)
        .sort((a, b) => a.id - b.id)
    },
    ensure(id) {
      const slot = slotOf(id)
      return summary(slot)
    },
    activate(id) {
      const slot = slotOf(id)
      activeId = slot.id
      return summary(slot)
    },
    remove(id) {
      const key = Math.max(1, Number(id) || 0)
      const slot = slots.get(key)
      if (!slot) return false
      try {
        if (slot.proc) slot.proc.kill()
        if (slot.socket) slot.socket.destroy()
        if (slot.server) slot.server.close()
        if (slot.udp) slot.udp.close()
      } catch {
        /* ignore */
      }
      slots.delete(key)
      return true
    },
    setFraming(id, mode, gapMs) {
      const slot = resolve(id)
      slot.rxFraming = { mode: String(mode || 'auto'), gap_ms: Math.max(4, Math.min(50, Number(gapMs) || 20)) }
      return slot.rxFraming
    },
    framing(id) {
      return resolve(id).rxFraming
    },
    setAscii(id, enabled) {
      resolve(id).ascii = !!enabled
      return null
    },
    pollTimeout() {
      return POLL_TIMEOUT_MS
    },
    dispose() {
      disposed = true
      for (const slot of slots.values()) {
        try {
          if (slot.proc) slot.proc.kill()
          if (slot.socket) slot.socket.destroy()
          if (slot.server) slot.server.close()
          if (slot.udp) slot.udp.close()
        } catch {
          /* ignore */
        }
      }
      slots.clear()
    },
    get disposed() {
      return disposed
    },
  }
}
