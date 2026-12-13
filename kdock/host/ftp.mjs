/**
 * FTP / FTPS client used by the KDock "Files" page network mode.
 *
 * Implements the subset KDock needs: login, binary transfers, MLSD/LIST
 * listing, SIZE, MKD/RMD/DELE/RNFR/RNTO and passive data connections. Explicit
 * FTPS upgrades the control connection with AUTH TLS and protects data too;
 * implicit FTPS starts TLS immediately.
 */
import * as net from 'node:net'
import * as tls from 'node:tls'
import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, posix } from 'node:path'

function splitHostPort(line) {
  const match = /(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/.exec(line)
  if (!match) return null
  const [, a, b, c, d, p1, p2] = match
  return { host: `${a}.${b}.${c}.${d}`, port: (Number(p1) << 8) + Number(p2) }
}

class FtpSession {
  constructor(options) {
    this.options = options
    this.socket = null
    this.buffer = ''
    this.pending = []
    this.queued = []
    this.closed = false
    this.mlsd = false
    this.label = `FTP ${options.host}:${options.port}`
  }

  get secure() {
    return this.options.tls
  }

  async connect() {
    const options = this.options
    await new Promise((resolve, reject) => {
      const socket = options.implicit
        ? tls.connect({ host: options.host, port: options.port, rejectUnauthorized: !options.insecure, servername: options.host })
        : net.connect({ host: options.host, port: options.port })
      this.socket = socket
      socket.setTimeout(20_000)
      socket.once('connect', () => resolve())
      socket.once('secureConnect', () => resolve())
      socket.once('error', reject)
      socket.once('timeout', () => reject(new Error('FTP 连接超时')))
    })
    this.attach(this.socket)
    await this.expect([220])
    if (options.explicit) {
      await this.cmd('AUTH TLS', [234])
      const secured = await new Promise((resolve, reject) => {
        const secureSocket = tls.connect(
          {
            socket: this.socket,
            rejectUnauthorized: !options.insecure,
            servername: options.host,
          },
          () => resolve(secureSocket),
        )
        secureSocket.once('error', reject)
      })
      this.detach()
      this.socket = secured
      this.attach(secured)
    }
    await this.cmd(`USER ${options.user}`, [230, 331])
    if (this.lastCode === 331) await this.cmd(`PASS ${options.password ?? ''}`, [230, 202])
    try {
      await this.cmd('OPTS UTF8 ON', [200])
    } catch {
      /* optional */
    }
    try {
      const [, feat] = await this.cmd('FEAT', [211])
      this.mlsd = /MLSD|MLST/i.test(feat)
    } catch {
      this.mlsd = false
    }
    await this.cmd('TYPE I', [200])
    return this
  }

  attach(socket) {
    this.buffer = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      this.buffer += chunk
      this.drain()
    })
    socket.on('close', () => {
      this.closed = true
      for (const waiter of this.pending.splice(0)) waiter.reject(new Error('FTP 连接已关闭'))
    })
  }

  detach() {
    if (!this.socket) return
    this.socket.removeAllListeners('data')
    this.socket.removeAllListeners('close')
  }

  drain() {
    for (;;) {
      const match = /^(\d{3})([ -])([^\r\n]*)\r?\n/.exec(this.buffer)
      if (!match) return
      const code = Number(match[1])
      let text = match[3]
      let consumed = match[0].length
      if (match[2] === '-') {
        const endToken = `${match[1]} `
        for (;;) {
          const index = this.buffer.indexOf('\n', consumed)
          if (index < 0) return
          const line = this.buffer.slice(consumed, index + 1)
          text += `\n${line.trimEnd()}`
          consumed = index + 1
          if (line.startsWith(endToken)) break
        }
      }
      this.buffer = this.buffer.slice(consumed)
      this.lastCode = code
      if (process.env.KDOCK_FTP_DEBUG) console.error(`[ftp] << ${code} ${text.split('\n')[0]}`)
      const waiter = this.pending.shift()
      if (waiter) waiter.resolve([code, text])
      else this.queued.push([code, text])
    }
  }

  expect(codes) {
    const queued = this.queued.shift()
    if (queued) {
      return codes.includes(queued[0])
        ? Promise.resolve(queued)
        : Promise.reject(new Error(`FTP ${queued[0]}: ${queued[1]}`))
    }
    return new Promise((resolve, reject) => {
      this.pending.push({
        resolve: ([code, text]) => (codes.includes(code) ? resolve([code, text]) : reject(new Error(`FTP ${code}: ${text}`))),
        reject,
      })
      this.drain()
    })
  }

  cmd(line, codes) {
    if (process.env.KDOCK_FTP_DEBUG) console.error(`[ftp] >> ${line}`)
    const queued = this.queued.shift()
    if (queued) {
      return codes.includes(queued[0])
        ? Promise.resolve(queued)
        : Promise.reject(new Error(`FTP ${queued[0]}: ${queued[1]}`))
    }
    return new Promise((resolve, reject) => {
      this.pending.push({
        resolve: ([code, text]) => (codes.includes(code) ? resolve([code, text]) : reject(new Error(`FTP ${code}: ${text}`))),
        reject,
      })
      this.socket.write(`${line}\r\n`)
    })
  }

  async passive() {
    try {
      const [, text] = await this.cmd('EPSV', [229])
      const match = /\(\|\|\|(\d+)\|\)/.exec(text)
      if (match) return { host: this.options.host, port: Number(match[1]) }
    } catch {
      /* fall back to PASV */
    }
    const [, text] = await this.cmd('PASV', [227])
    const parsed = splitHostPort(text)
    if (!parsed) throw new Error(`FTP PASV 应答无法解析: ${text}`)
    // Many embedded servers answer with an internal address; prefer the
    // control connection's peer like KDock does.
    const peer = this.socket.remoteAddress?.replace(/^::ffff:/, '')
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(parsed.host) && peer && peer !== parsed.host) {
      parsed.host = peer
    }
    return parsed
  }

  dataSocket() {
    return new Promise((resolve, reject) => {
      this.passive()
        .then(({ host, port }) => {
          const socket = this.options.dataTls
            ? tls.connect({ host, port, rejectUnauthorized: !this.options.insecure, servername: this.options.host })
            : net.connect({ host, port })
          const event = this.options.dataTls ? 'secureConnect' : 'connect'
          socket.once(event, () => resolve(socket))
          socket.once('error', reject)
        })
        .catch(reject)
    })
  }

  async list(path) {
    const remote = path && path !== '/' ? path : ''
    if (this.mlsd) {
      const socket = await this.dataSocket()
      await this.cmd(`MLSD ${remote}`, [150, 125])
      const raw = await readAll(socket)
      await this.expect([226, 250])
      return parseMlsd(raw)
    }
    const socket = await this.dataSocket()
    await this.cmd(`LIST ${remote}`, [150, 125])
    const raw = await readAll(socket)
    await this.expect([226, 250])
    return parseList(raw)
  }

  async stat(path) {
    try {
      const [, text] = await this.cmd(`SIZE ${path}`, [213])
      const match = /\d+/.exec(text)
      return { size: match ? Number(match[0]) : null }
    } catch {
      return { size: null }
    }
  }

  async get(path, saveTo, onProgress) {
    const socket = await this.dataSocket()
    await this.cmd(`RETR ${path}`, [150, 125])
    await mkdir(dirname(saveTo), { recursive: true })
    const file = createWriteStream(saveTo)
    let bytes = 0
    for await (const chunk of socket) {
      bytes += chunk.length
      onProgress?.(bytes)
      if (!file.write(chunk)) {
        await new Promise((resolve) => file.once('drain', resolve))
      }
    }
    await new Promise((resolve, reject) => {
      file.end((error) => (error ? reject(error) : resolve()))
    })
    await this.expect([226, 250])
    return bytes
  }

  async put(path, data, onProgress) {
    const socket = await this.dataSocket()
    await this.cmd(`STOR ${path}`, [150, 125])
    await new Promise((resolve, reject) => {
      socket.on('error', reject)
      socket.end(data, () => {
        onProgress?.(data.length)
        resolve()
      })
    })
    await this.expect([226, 250])
    return data.length
  }

  async mkdir(path) {
    await this.cmd(`MKD ${path}`, [257, 250])
  }

  async remove(path, isDir) {
    await this.cmd(`${isDir ? 'RMD' : 'DELE'} ${path}`, [250])
  }

  async rename(from, to) {
    await this.cmd(`RNFR ${from}`, [350])
    await this.cmd(`RNTO ${to}`, [250])
  }

  async quit() {
    try {
      await this.cmd('QUIT', [221])
    } catch {
      /* ignore */
    }
    try {
      this.socket.destroy()
    } catch {
      /* ignore */
    }
  }
}

function readAll(socket) {
  return (async () => {
    const chunks = []
    for await (const chunk of socket) {
      if (process.env.KDOCK_FTP_DEBUG) console.error(`[ftp] data chunk ${chunk.length}`)
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    if (process.env.KDOCK_FTP_DEBUG) console.error('[ftp] data end')
    return Buffer.concat(chunks).toString('utf8')
  })()
}

function parseMlsd(raw) {
  const rows = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    const space = line.indexOf(' ')
    if (space < 0) continue
    const facts = line.slice(0, space)
    const name = line.slice(space + 1)
    const map = Object.fromEntries(
      facts
        .split(';')
        .filter(Boolean)
        .map((pair) => {
          const index = pair.indexOf('=')
          return index < 0 ? [pair.toLowerCase(), ''] : [pair.slice(0, index).toLowerCase(), pair.slice(index + 1)]
        }),
    )
    rows.push({
      name,
      size: Number(map.size) || 0,
      is_dir: String(map.type ?? '').toLowerCase() === 'dir',
      mtime: formatMtime(map.modify),
    })
  }
  return rows
}

function parseList(raw) {
  const rows = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    if (/^total\s/i.test(line)) continue
    const match = /^([\-dl])[rwxsStT-]{9}\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\w{3}\s+\d{1,2}\s+(?:\d{1,2}:\d{2}|\d{4}))\s+(.*)$/.exec(line)
    if (!match) continue
    rows.push({
      name: match[4],
      size: Number(match[2]) || 0,
      is_dir: match[1] === 'd',
      mtime: match[3].trim(),
    })
  }
  return rows
}

function formatMtime(value) {
  if (!value) return ''
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(String(value))
  if (!match) return String(value)
  return `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}`
}

export function createFtpManager({ emit }) {
  /** @type {Map<number, FtpSession>} */
  const sessions = new Map()
  let sequence = 1

  return {
    async open(options) {
      const session = new FtpSession({
        host: String(options.host ?? '').trim(),
        port: Number(options.port) || 21,
        user: String(options.user ?? '') || 'anonymous',
        password: String(options.password ?? ''),
        insecure: !!options.insecure,
        explicit: options.protocol === 'ftps',
        implicit: options.protocol === 'ftps_implicit',
        tls: options.protocol === 'ftps' || options.protocol === 'ftps_implicit',
        dataTls: options.protocol === 'ftps' || options.protocol === 'ftps_implicit',
        localAddr: options.localAddr,
      })
      if (!session.options.host) throw new Error('要填服务器地址')
      await session.connect()
      const id = sequence++
      sessions.set(id, session)
      emit('netfs://progress', { id, path: '', bytes: 0 })
      return { id, label: session.label, note: session.mlsd ? 'MLSD（带时间戳的结构化列表）' : 'LIST（老式列表）' }
    },
    list(id, path) {
      const session = sessions.get(Number(id))
      if (!session) throw new Error(`会话 ${id} 不存在（可能已断开）`)
      return session.list(path)
    },
    stat(id, path) {
      const session = sessions.get(Number(id))
      if (!session) throw new Error(`会话 ${id} 不存在`)
      return session.stat(path)
    },
    async get(id, path, saveTo) {
      const session = sessions.get(Number(id))
      if (!session) throw new Error(`会话 ${id} 不存在`)
      const bytes = await session.get(path, saveTo, (done) => emit('netfs://progress', { id: Number(id), path, bytes: done }))
      emit('netfs://progress', { id: Number(id), path, bytes })
      return { bytes, path: saveTo }
    },
    async put(id, path, data) {
      const session = sessions.get(Number(id))
      if (!session) throw new Error(`会话 ${id} 不存在`)
      const bytes = await session.put(path, data, (done) => emit('netfs://progress', { id: Number(id), path, bytes: done }))
      return { bytes }
    },
    mkdir(id, path) {
      const session = sessions.get(Number(id))
      if (!session) throw new Error(`会话 ${id} 不存在`)
      return session.mkdir(path)
    },
    remove(id, path, isDir) {
      const session = sessions.get(Number(id))
      if (!session) throw new Error(`会话 ${id} 不存在`)
      return session.remove(path, isDir)
    },
    rename(id, from, to) {
      const session = sessions.get(Number(id))
      if (!session) throw new Error(`会话 ${id} 不存在`)
      return session.rename(from, to)
    },
    async close(id) {
      const session = sessions.get(Number(id))
      sessions.delete(Number(id))
      if (session) await session.quit()
      return null
    },
    sessions() {
      return [...sessions.entries()].map(([id, session]) => ({ id, label: session.label }))
    },
    dispose() {
      for (const session of sessions.values()) {
        try {
          session.socket.destroy()
        } catch {
          /* ignore */
        }
      }
      sessions.clear()
    },
  }
}

export { posix as ftpPath }
