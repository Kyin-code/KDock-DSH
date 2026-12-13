/**
 * Remote screen sharing: an RFB 3.8 VNC client for the KDock "Screen" page.
 *
 * Mirrors the desktop implementation: None / VNC-Auth security, RAW + CopyRect
 * + DesktopSize encodings, a 32bpp RGB framebuffer, pointer/key events, JPEG
 * frames on `rs://frame`, and PNG + ASCII preview snapshots. RTSP/H.264 via
 * ffmpeg is not ported (no ffmpeg on this machine); `rs_ffmpeg` reports none.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import * as net from 'node:net'
import { dirname, join } from 'node:path'
import { deflateSync } from 'node:zlib'
import des from 'des.js'
import jpeg from 'jpeg-js'

const KEY_NAMES = { 0xffe1: 'Shift', 0xffe3: 'Control', 0xffe9: 'Alt' }

function bitReverse(byte) {
  let out = 0
  for (let bit = 0; bit < 8; bit += 1) out |= ((byte >> bit) & 1) << (7 - bit)
  return out
}

export function vncDesResponse(password, challenge) {
  const key = Buffer.alloc(8)
  Buffer.from(String(password ?? ''), 'latin1').copy(key, 0, 0, 8)
  for (let index = 0; index < 8; index += 1) key[index] = bitReverse(key[index])
  const cipher = des.DES.create({ type: 'encrypt', key, padding: 'none' })
  return cipher.update(challenge)
}

export function asciiPreview(rgb, width, height, cols = 48, rows = 14) {
  if (!width || !height || rgb.length < width * height * 3) return ''
  const ramp = ' .:-=+*#%@'
  let out = ''
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const x = Math.min(width - 1, Math.floor((col * width) / cols))
      const y = Math.min(height - 1, Math.floor((row * height) / rows))
      const offset = (y * width + x) * 3
      const lum = Math.floor((rgb[offset] * 299 + rgb[offset + 1] * 587 + rgb[offset + 2] * 114) / 1000)
      out += ramp[Math.min(ramp.length - 1, Math.floor((lum * (ramp.length - 1)) / 255))]
    }
    out += '\n'
  }
  return out
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(bytes) {
  let crc = -1
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ -1) >>> 0
}

function pngChunk(type, data) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, crc])
}

export function encodePng(rgb, width, height) {
  const stride = width * 3
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function findFfmpeg(dataDir) {
  const pathEnv = process.env.PATH ?? ''
  for (const root of pathEnv.split(';')) {
    const dir = root.trim()
    if (!dir) continue
    for (const name of ['ffmpeg.exe', 'ffmpeg']) {
      const candidate = join(dir, name)
      if (existsSync(candidate)) return candidate
    }
  }
  const extras = [
    process.env.DSH_KDOCK_ENV ? join(process.env.DSH_KDOCK_ENV, 'ffmpeg', 'bin') : '',
    process.env.DSH_KDOCK_ENV ? join(process.env.DSH_KDOCK_ENV, 'ffmpeg') : '',
    dataDir ? join(dataDir, 'env', 'ffmpeg', 'bin') : '',
    'C:/ffmpeg/bin',
    'C:/ffmpeg',
    'D:/ffmpeg/bin',
    'D:/ffmpeg',
    'E:/ffmpeg/bin',
    join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Links'),
  ]
  for (const dir of extras) {
    if (!dir) continue
    const candidate = join(dir, 'ffmpeg.exe')
    if (existsSync(candidate)) return candidate
  }
  return ''
}

function ffmpegArgs(url, transport, width, height, fps) {
  const filter = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`
  const args = ['-hide_banner', '-loglevel', 'error', '-fflags', 'nobuffer', '-flags', 'low_delay']
  if (url.toLowerCase().startsWith('rtsp') && transport && transport !== 'auto') {
    args.push('-rtsp_transport', transport)
  }
  if (!url.includes('://')) args.push('-stream_loop', '-1')
  args.push('-i', url, '-an', '-sn', '-vf', filter, '-r', String(fps), '-f', 'rawvideo', '-pix_fmt', 'bgra', '-')
  return args
}

function snapshotResult({ path, bytes, label, kind, width, height, natWidth, natHeight, rgba, ts }) {
  const rgb = Buffer.alloc(width * height * 3)
  for (let index = 0; index < width * height; index += 1) {
    rgb[index * 3] = rgba[index * 4]
    rgb[index * 3 + 1] = rgba[index * 4 + 1]
    rgb[index * 3 + 2] = rgba[index * 4 + 2]
  }
  return { path, bytes, label, kind, width, height, natWidth, natHeight, rgb, ts }
}

class FfmpegSession {
  constructor({ id, kind, url, transport, width, height, fps, quality, emit, dataDir }) {
    this.id = id
    this.kind = kind
    this.url = url
    this.transport = transport
    this.width = width
    this.height = height
    this.fps = fps
    this.quality = quality
    this.emit = emit
    this.dataDir = dataDir
    this.label = `${kind.toUpperCase()} ${url}`
    this.child = null
    this.last = null
    this.stopped = false
    this.stderr = []
  }

  async start() {
    const exe = findFfmpeg(this.dataDir)
    if (!exe) throw new Error('没找到 ffmpeg.exe —— 安装 FFmpeg 后重试（RTSP/RTMP/H.264 都靠它解码）')
    this.emit('rs://info', { session: this.id, label: this.label, kind: this.kind })
    const child = spawn(exe, ffmpegArgs(this.url, this.transport, this.width, this.height, this.fps), {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    this.child = child
    const frameSize = this.width * this.height * 4
    let buffer = Buffer.alloc(0)
    let frames = 0
    child.stdout.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length >= frameSize) {
        const frame = buffer.subarray(0, frameSize)
        buffer = buffer.subarray(frameSize)
        this.publish(frame)
        frames += 1
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      for (const line of chunk.split(/\r?\n/)) {
        if (!line.trim()) continue
        this.stderr.push(line.trim())
        if (this.stderr.length > 40) this.stderr.shift()
      }
    })
    child.on('error', (error) => {
      if (!this.stopped) this.emit('rs://error', { session: this.id, msg: `启动 ffmpeg 失败：${error.message}` })
    })
    child.on('close', (code) => {
      if (this.stopped) return
      if (!this.last) {
        const detail = this.stderr.slice(-3).join('\n')
        this.emit('rs://error', {
          session: this.id,
          msg: `ffmpeg 没有输出画面${detail ? `：${detail}` : `（退出码 ${code}）`}`,
        })
      }
      this.emit('rs://stopped', { session: this.id })
    })
    this.child = child
    return this
  }

  publish(bgra) {
    const rgba = Buffer.alloc(bgra.length)
    for (let offset = 0; offset < bgra.length; offset += 4) {
      rgba[offset] = bgra[offset + 2]
      rgba[offset + 1] = bgra[offset + 1]
      rgba[offset + 2] = bgra[offset]
      rgba[offset + 3] = 255
    }
    const encoded = jpeg.encode({ data: rgba, width: this.width, height: this.height }, this.quality)
    this.last = {
      rgba,
      width: this.width,
      height: this.height,
      natWidth: this.width,
      natHeight: this.height,
      ts: Date.now(),
    }
    this.emit('rs://frame', {
      session: this.id,
      w: this.width,
      h: this.height,
      bytes: encoded.data.length,
      fps: this.fps,
      data: encoded.data.toString('base64'),
    })
  }

  async snapshot(saveTo) {
    const deadline = Date.now() + 10_000
    while (!this.last && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 120))
    if (!this.last) throw new Error(`${this.label}：等了 10 秒还没收到画面`)
    const result = snapshotResult({
      path: '',
      bytes: 0,
      label: this.label,
      kind: this.kind,
      ...this.last,
    })
    const path = saveTo && String(saveTo).trim() ? String(saveTo) : join(this.dataDir, `shot_${Date.now()}.png`)
    await mkdir(dirname(path), { recursive: true })
    const png = encodePng(result.rgb, result.width, result.height)
    await writeFile(path, png)
    return {
      path,
      bytes: png.length,
      label: this.label,
      kind: this.kind,
      w: result.width,
      h: result.height,
      nat_w: result.natWidth,
      nat_h: result.natHeight,
      age_ms: Math.max(0, Date.now() - this.last.ts),
      preview: asciiPreview(result.rgb, result.width, result.height, 48, 14),
      hint: 'preview 是粗字符画：@ = 亮/白，空格 = 暗/黑；只能看版面，读不了文字。',
    }
  }

  pointer() {}
  key() {}

  close() {
    this.stopped = true
    try {
      this.child?.kill()
    } catch {
      /* ignore */
    }
  }
}


class VncSession {
  constructor({ id, host, port, password, fps, quality, viewOnly, emit, dataDir }) {
    this.id = id
    this.host = host
    this.port = port
    this.password = password
    this.fps = Math.min(60, Math.max(1, Number(fps) || 15))
    this.quality = Math.min(95, Math.max(20, Number(quality) || 70))
    this.viewOnly = !!viewOnly
    this.emit = emit
    this.dataDir = dataDir
    this.kind = 'vnc'
    this.label = `VNC ${host}:${port}`
    this.socket = null
    this.buffer = Buffer.alloc(0)
    this.waiter = null
    this.width = 0
    this.height = 0
    this.natWidth = 0
    this.natHeight = 0
    this.framebuffer = null
    this.last = null
    this.stopped = false
    this.lastFrameAt = 0
    this.closed = false
  }

  async connect() {
    await new Promise((resolveConnect, rejectConnect) => {
      const socket = net.connect({ host: this.host, port: this.port })
      this.socket = socket
      socket.setNoDelay(true)
      const timer = setTimeout(() => {
        socket.destroy()
        rejectConnect(new Error(`连接 ${this.host}:${this.port} 超时`))
      }, 5000)
      socket.once('connect', () => {
        clearTimeout(timer)
        resolveConnect()
      })
      socket.once('error', (error) => {
        clearTimeout(timer)
        rejectConnect(error)
      })
      socket.on('data', (chunk) => {
        this.buffer = Buffer.concat([this.buffer, chunk])
        if (this.waiter) this.waiter()
      })
      socket.on('close', () => {
        this.closed = true
        if (!this.stopped) {
          this.emit('rs://stopped', { session: this.id })
        }
      })
      socket.on('error', () => {
        /* close handler reports */
      })
    })
    this.emit('rs://info', { session: this.id, label: this.label, kind: 'vnc' })
    await this.handshake()
    this.requestUpdate(false)
  }

  async readBytes(count, timeout = 10_000) {
    const deadline = Date.now() + timeout
    while (this.buffer.length < count) {
      if (this.closed) throw new Error('连接已关闭')
      if (Date.now() > deadline) throw new Error('等待服务器数据超时')
      await new Promise((resolveWait) => {
        const timer = setTimeout(() => {
          this.waiter = null
          resolveWait()
        }, 200)
        this.waiter = () => {
          clearTimeout(timer)
          this.waiter = null
          resolveWait()
        }
      })
    }
    const out = this.buffer.subarray(0, count)
    this.buffer = this.buffer.subarray(count)
    return out
  }

  send(bytes) {
    if (this.stopped || this.closed || !this.socket) return
    this.socket.write(bytes)
  }

  async handshake() {
    const version = await this.readBytes(12)
    const text = version.toString('ascii')
    const match = /^RFB (\d{3})\.(\d{3})\n$/.exec(text)
    if (!match) throw new Error(`不是 VNC 服务器：${JSON.stringify(text.slice(0, 16))}`)
    const major = Number(match[1])
    const minor = Number(match[2])
    const legacy = major === 3 && minor <= 3
    const chosen = legacy ? 'RFB 003.003\n' : 'RFB 003.008\n'
    this.send(Buffer.from(chosen, 'ascii'))
    if (legacy) {
      const type = (await this.readBytes(4)).readUInt32BE(0)
      if (type === 0) {
        const length = (await this.readBytes(4)).readUInt32BE(0)
        const reason = await this.readBytes(length)
        throw new Error(`服务器拒绝连接：${reason.toString('utf8')}`)
      }
      if (type === 2) {
        await this.vncAuth(true)
      }
    } else {
      const count = (await this.readBytes(1))[0]
      if (count === 0) {
        const length = (await this.readBytes(4)).readUInt32BE(0)
        const reason = await this.readBytes(length)
        throw new Error(`服务器拒绝连接：${reason.toString('utf8')}`)
      }
      const types = [...(await this.readBytes(count))]
      let security = 0
      if (types.includes(1)) security = 1
      else if (types.includes(2)) security = 2
      if (!security) throw new Error(`不支持的 VNC 安全类型：${types.join(',')}`)
      this.send(Buffer.from([security]))
      if (security === 2) await this.vncAuth(false)
      const result = (await this.readBytes(4)).readUInt32BE(0)
      if (result !== 0) {
        let detail = ''
        try {
          const length = (await this.readBytes(4, 2000)).readUInt32BE(0)
          detail = (await this.readBytes(length, 2000)).toString('utf8')
        } catch {
          /* no reason string */
        }
        throw new Error(`VNC 认证失败${detail ? `：${detail}` : ''}`)
      }
    }
    this.send(Buffer.from([1])) // ClientInit: shared
    const init = await this.readBytes(24)
    this.width = init.readUInt16BE(0)
    this.height = init.readUInt16BE(2)
    this.natWidth = this.width
    this.natHeight = this.height
    const nameLength = init.readUInt32BE(20)
    const name = nameLength ? (await this.readBytes(nameLength)).toString('utf8') : ''
    if (name) this.label = `VNC ${this.host}:${this.port}${name ? ` (${name})` : ''}`
    this.framebuffer = Buffer.alloc(this.width * this.height * 4)
    this.setPixelFormat()
    this.setEncodings()
  }

  async vncAuth(legacy) {
    const challenge = await this.readBytes(16)
    const response = vncDesResponse(this.password, challenge)
    this.send(response)
    if (legacy) {
      const result = (await this.readBytes(4)).readUInt32BE(0)
      if (result !== 0) throw new Error('VNC 密码错误')
    }
  }

  setPixelFormat() {
    const message = Buffer.alloc(20)
    message[0] = 0
    message[4] = 32 // bpp
    message[5] = 24 // depth
    message[6] = 0 // little endian
    message[7] = 1 // true colour
    message.writeUInt16BE(255, 8)
    message.writeUInt16BE(255, 10)
    message.writeUInt16BE(255, 12)
    message[14] = 16 // red shift
    message[15] = 8 // green shift
    message[16] = 0 // blue shift
    this.send(message)
  }

  setEncodings() {
    const encodings = [0, 1, -223]
    const message = Buffer.alloc(4 + encodings.length * 4)
    message[0] = 2
    message.writeUInt16BE(encodings.length, 2)
    encodings.forEach((encoding, index) => message.writeInt32BE(encoding, 4 + index * 4))
    this.send(message)
  }

  requestUpdate(incremental) {
    if (this.stopped || this.closed) return
    const message = Buffer.alloc(10)
    message[0] = 3
    message[1] = incremental ? 1 : 0
    message.writeUInt16BE(this.width, 6)
    message.writeUInt16BE(this.height, 8)
    this.send(message)
  }

  async loop() {
    let dirty = false
    while (!this.stopped && !this.closed) {
      let type
      try {
        type = (await this.readBytes(1, 60_000))[0]
      } catch (error) {
        if (!this.stopped && !this.closed) this.emit('rs://error', { session: this.id, msg: error.message })
        break
      }
      if (type === 0) {
        const header = await this.readBytes(3)
        const count = header.readUInt16BE(1)
        for (let index = 0; index < count; index += 1) {
          const rect = await this.readBytes(12)
          const x = rect.readUInt16BE(0)
          const y = rect.readUInt16BE(2)
          const w = rect.readUInt16BE(4)
          const h = rect.readUInt16BE(6)
          const encoding = rect.readInt32BE(8)
          if (encoding === 0) {
            const data = await this.readBytes(w * h * 4, 60_000)
            this.blitRaw(x, y, w, h, data)
            dirty = true
          } else if (encoding === 1) {
            const source = await this.readBytes(4)
            this.blitCopy(x, y, w, h, source.readUInt16BE(0), source.readUInt16BE(2))
            dirty = true
          } else if (encoding === -223) {
            this.resize(w, h)
          }
        }
        if (dirty) {
          this.publishFrame()
          dirty = false
        }
        this.scheduleNext()
      } else if (type === 1) {
        const header = await this.readBytes(5)
        const count = header.readUInt16BE(3)
        await this.readBytes(count * 6, 20_000)
      } else if (type === 2) {
        this.emit('rs://bell', { session: this.id })
      } else if (type === 3) {
        const header = await this.readBytes(7)
        const length = header.readUInt32BE(3)
        const text = await this.readBytes(length, 20_000)
        this.emit('rs://clipboard', { session: this.id, text: text.toString('utf8') })
      } else {
        this.emit('rs://error', { session: this.id, msg: `未知服务器消息 ${type}` })
        break
      }
    }
  }

  scheduleNext() {
    if (this.stopped || this.closed) return
    const wait = Math.max(0, Math.round(1000 / this.fps) - (Date.now() - this.lastFrameAt))
    setTimeout(() => {
      if (!this.stopped && !this.closed) this.requestUpdate(true)
    }, wait)
  }

  blitRaw(x, y, w, h, data) {
    for (let row = 0; row < h; row += 1) {
      if (y + row >= this.height) continue
      let target = ((y + row) * this.width + x) * 4
      let source = row * w * 4
      for (let col = 0; col < w; col += 1) {
        if (x + col >= this.width) break
        this.framebuffer[target] = data[source + 2]
        this.framebuffer[target + 1] = data[source + 1]
        this.framebuffer[target + 2] = data[source]
        this.framebuffer[target + 3] = 255
        target += 4
        source += 4
      }
    }
  }

  blitCopy(x, y, w, h, sourceX, sourceY) {
    for (let row = 0; row < h; row += 1) {
      if (y + row >= this.height) break
      for (let col = 0; col < w; col += 1) {
        if (x + col >= this.width) break
        const from = ((sourceY + row) * this.width + (sourceX + col)) * 4
        const to = ((y + row) * this.width + (x + col)) * 4
        this.framebuffer.copy(this.framebuffer, to, from, from + 4)
      }
    }
  }

  resize(width, height) {
    if (width <= 0 || height <= 0) return
    const next = Buffer.alloc(width * height * 4)
    for (let y = 0; y < Math.min(height, this.height); y += 1) {
      this.framebuffer.copy(next, y * width * 4, y * this.width * 4, y * this.width * 4 + Math.min(width, this.width) * 4)
    }
    this.width = width
    this.height = height
    this.natWidth = width
    this.natHeight = height
    this.framebuffer = next
  }

  publishFrame() {
    const now = Date.now()
    this.lastFrameAt = now
    const encoded = jpeg.encode({ data: this.framebuffer, width: this.width, height: this.height }, this.quality)
    this.last = { rgba: Buffer.from(this.framebuffer), width: this.width, height: this.height, ts: now }
    this.emit('rs://frame', {
      session: this.id,
      w: this.width,
      h: this.height,
      bytes: encoded.data.length,
      fps: this.fps,
      data: encoded.data.toString('base64'),
    })
  }

  async snapshot(saveTo) {
    const deadline = Date.now() + 10_000
    while (!this.last && Date.now() < deadline) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 120))
    }
    if (!this.last) throw new Error(`${this.label}：等了 10 秒还没收到画面（检查 VNC 是否在共享桌面）`)
    const { width, height, rgba, ts } = this.last
    const rgb = Buffer.alloc(width * height * 3)
    for (let index = 0; index < width * height; index += 1) {
      rgb[index * 3] = rgba[index * 4]
      rgb[index * 3 + 1] = rgba[index * 4 + 1]
      rgb[index * 3 + 2] = rgba[index * 4 + 2]
    }
    const path = saveTo && String(saveTo).trim() ? String(saveTo) : join(this.dataDir, `shot_${Date.now()}.png`)
    await mkdir(dirname(path), { recursive: true })
    const png = encodePng(rgb, width, height)
    await writeFile(path, png)
    return {
      path,
      bytes: png.length,
      label: this.label,
      kind: this.kind,
      w: width,
      h: height,
      nat_w: this.natWidth,
      nat_h: this.natHeight,
      age_ms: Math.max(0, Date.now() - ts),
      preview: asciiPreview(rgb, width, height, 48, 14),
      hint: 'preview 是粗字符画：@ = 亮/白，空格 = 暗/黑；只能看版面，读不了文字。',
    }
  }

  pointer(x, y, mask) {
    if (this.viewOnly) return
    const message = Buffer.alloc(6)
    message[0] = 5
    message[1] = mask & 0xff
    message.writeUInt16BE(Number(x) & 0xffff, 2)
    message.writeUInt16BE(Number(y) & 0xffff, 4)
    this.send(message)
  }

  key(keysym, down) {
    if (this.viewOnly) return
    const message = Buffer.alloc(8)
    message[0] = 4
    message[1] = down ? 1 : 0
    message.writeUInt32BE(Number(keysym) >>> 0, 4)
    this.send(message)
  }

  close() {
    if (this.stopped) return
    this.stopped = true
    try {
      this.socket?.destroy()
    } catch {
      /* ignore */
    }
  }
}

export function createRemoteScreen({ dataDir, emit }) {
  let sequence = 0
  const sessions = new Map()

  return {
    open(args = {}) {
      const kind = String(args.kind ?? '').toLowerCase() || 'vnc'
      if (kind !== 'vnc') {
        if (!['rtsp', 'rtmp', 'h264', 'ffmpeg'].includes(kind)) {
          throw new Error(`不认识的来源：${kind}（vnc / rtsp / rtmp / h264）`)
        }
        const url = String(args.url ?? '').trim()
        if (!url) throw new Error('要填流地址（rtsp://… / rtmp://… / 本地 .h264 文件路径）')
        const id = sequence++
        const width = Math.min(3840, Math.max(64, Number(args.size_w) || 1280))
        const height = Math.min(2160, Math.max(64, Number(args.size_h) || 720))
        const session = new FfmpegSession({
          id,
          kind,
          url,
          transport: args.transport || 'tcp',
          width,
          height,
          fps: Math.min(60, Math.max(1, Number(args.fps) || 15)),
          quality: Math.min(95, Math.max(20, Number(args.quality) || 70)),
          emit,
          dataDir,
        })
        sessions.set(id, session)
        session.start().catch((error) => {
          sessions.delete(id)
          emit('rs://error', { session: id, msg: error.message })
          session.close()
        })
        return { id, label: session.label, ffmpeg: findFfmpeg(dataDir) || null }
      }
      let host = String(args.host ?? '').trim()
      let port = Number(args.port) || 5900
      const url = String(args.url ?? '').trim()
      if (url) {
        const match = /^vnc:\/\/([^:/]+)(?::(\d+))?/i.exec(url)
        if (match) {
          host = match[1]
          port = Number(match[2]) || port
        } else {
          throw new Error('VNC 地址要写成 vnc://host:port')
        }
      }
      if (!host) throw new Error('VNC 需要填主机地址')
      const id = sequence++
      const session = new VncSession({
        id,
        host,
        port,
        password: args.password ?? '',
        fps: args.fps,
        quality: args.quality,
        viewOnly: args.view_only ?? args.viewOnly,
        emit,
        dataDir,
      })
      sessions.set(id, session)
      session
        .connect()
        .then(() => session.loop())
        .catch((error) => {
          sessions.delete(id)
          emit('rs://error', { session: id, msg: error.message })
          session.close()
        })
      return { id, label: session.label, ffmpeg: findFfmpeg() || null }
    },

    stop(id) {
      const session = sessions.get(Number(id))
      if (!session) return null
      sessions.delete(Number(id))
      session.close()
      emit('rs://stopped', { session: Number(id) })
      return null
    },

    stopAll() {
      for (const [id, session] of sessions) {
        session.close()
        emit('rs://stopped', { session: id })
      }
      sessions.clear()
      return null
    },

    list() {
      return [...sessions.values()].map((session) => ({ id: session.id, kind: session.kind, label: session.label }))
    },

    pointer(id, x, y, mask) {
      const session = sessions.get(Number(id))
      if (!session) throw new Error(`会话 ${id} 不在`)
      session.pointer(x, y, mask)
      return null
    },

    key(id, keysym, down) {
      const session = sessions.get(Number(id))
      if (!session) throw new Error(`会话 ${id} 不在`)
      session.key(keysym, down)
      return null
    },

    snapshot(id, saveTo) {
      const session = sessions.get(Number(id))
      if (!session) return Promise.reject(new Error(`会话 ${id} 不在（先开一路屏幕共享）`))
      return session.snapshot(saveTo)
    },

    ffmpeg() {
      const path = findFfmpeg(dataDir)
      return { path: path || null }
    },

    dispose() {
      this.stopAll()
    },
  }
}

export { KEY_NAMES, findFfmpeg, spawn as _spawn }
