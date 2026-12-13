/**
 * KDock internal service channel: SVC1 request / SVR1 response frames.
 *
 * Used by the network upgrade path and by device files over TCP (port 6666 by
 * default). Frame layout follows the device firmware:
 *
 *   request  = "SVC1" + u16BE len + [flag:u8][cmd:u8][plen:u16BE][seq:u16BE][payload][crc8]
 *   response = "SVR1" + u16BE len + [flag:u16BE][plen:u16BE][seq:u16BE][status:i16BE][data][crc8]
 *
 * `plen` counts itself (2) plus the data; CRC8 is poly 0x07 with init 0 over
 * the whole inner frame including the CRC position excluded.
 */
import * as net from 'node:net'

export const SVC = {
  PING: 0x01,
  LIST: 0x02,
  OPEN: 0x04,
  WRITE: 0x05,
  READ: 0x06,
  CLOSE: 0x07,
  CRC: 0x08,
  DELETE: 0x09,
  OTA_VERIFY: 0x0c,
  OTA_APPLY: 0x0d,
  REBOOT: 0x0e,
}

const STATUS_TEXT = {
  0: 'OK',
  1: '参数不对',
  2: '设备端句柄用完 / 文件不存在',
  '-3': '不是 .fw 升级包',
  '-5': '包头 CRC 错',
  '-7': 'payload CRC 不匹配',
  '-8': '板卡型号不匹配（拿错包了）',
  '-15': '硬件版本不同，不允许升级',
  '-16': '版本低于允许的最低版本',
  '-17': '升级包版本格式太旧',
  0x7fff: '网口桥超时（内部 SPI 没回）',
}

export function crc8(bytes) {
  let crc = 0
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff
  }
  return crc
}

export function statusText(status) {
  return STATUS_TEXT[status] ?? STATUS_TEXT[String(status)] ?? `设备返回错误 ${status}`
}

function buildRequest(seq, command, payload) {
  const inner = Buffer.alloc(6 + payload.length + 1)
  inner[0] = 0
  inner[1] = command
  inner.writeUInt16BE(payload.length, 2)
  inner.writeUInt16BE(seq & 0xffff, 4)
  payload.copy(inner, 6)
  inner[inner.length - 1] = crc8(inner.subarray(0, inner.length - 1))
  const out = Buffer.alloc(6 + inner.length)
  out.write('SVC1', 0, 'ascii')
  out.writeUInt16BE(inner.length, 4)
  inner.copy(out, 6)
  return out
}

export class SvcClient {
  constructor() {
    this.socket = null
    this.buffer = Buffer.alloc(0)
    this.seq = 0x2000
    this.waiting = null
    this.closed = false
    this.notes = ''
  }

  connect(host, port, timeout = 3000) {
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host, port })
      this.socket = socket
      const timer = setTimeout(() => {
        socket.destroy()
        reject(new Error(`连不上 ${host}:${port}`))
      }, timeout)
      socket.once('connect', () => {
        clearTimeout(timer)
        socket.setNoDelay(true)
        socket.on('data', (chunk) => this.onData(chunk))
        socket.on('error', (error) => this.fail(error))
        socket.on('close', () => this.fail(new Error('服务通道已关闭')))
        resolve()
      })
      socket.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
    })
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    if (this.waiting) this.waiting()
  }

  fail(error) {
    this.closed = true
    if (this.waitingError) this.waitingError(error)
  }

  close() {
    if (!this.socket) return
    try {
      this.socket.destroy()
    } catch {
      /* ignore */
    }
    this.socket = null
  }

  nextSeq() {
    this.seq = this.seq >= 0xffff ? 0x2000 : this.seq + 1
    return this.seq
  }

  async transact(command, payload = Buffer.alloc(0), timeout = 6000) {
    if (!this.socket) throw new Error('服务通道没有连接')
    const seq = this.nextSeq()
    const request = buildRequest(seq, command, payload)
    this.socket.write(request)
    const deadline = Date.now() + timeout
    for (;;) {
      const frame = await this.nextFrame(deadline)
      if (frame.seq !== seq) continue
      const status = frame.status
      if (status !== 0) throw new Error(statusText(status))
      return frame.data
    }
  }

  nextFrame(deadline) {
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      }
      const fail = (error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
      const check = () => {
        if (this.buffer.length < 6) return
        if (this.buffer.subarray(0, 4).toString('ascii') !== 'SVR1') {
          // Resynchronise on the magic instead of wedging on garbage.
          const index = this.buffer.indexOf('SVR1')
          if (index < 0) return
          this.buffer = this.buffer.subarray(index)
          return
        }
        const length = this.buffer.readUInt16BE(4)
        if (this.buffer.length < 6 + length) return
        const body = this.buffer.subarray(6, 6 + length)
        this.buffer = this.buffer.subarray(6 + length)
        const plen = body.readUInt16BE(2)
        if (plen + 7 !== length) {
          fail(new Error('响应长度不对'))
          return
        }
        if (crc8(body.subarray(0, 6 + plen)) !== body[6 + plen]) {
          fail(new Error('响应 CRC 不对'))
          return
        }
        finish({
          seq: body.readUInt16BE(4),
          status: body.readInt16BE(6),
          data: body.subarray(8, 6 + plen),
        })
      }
      const timer = setTimeout(() => {
        fail(new Error('服务通道响应超时'))
      }, Math.max(100, deadline - Date.now()))
      const onError = (error) => fail(error)
      const cleanup = () => {
        clearTimeout(timer)
        this.waiting = null
        this.waitingError = null
      }
      this.waiting = check
      this.waitingError = onError
      check()
    })
  }

  async ping() {
    await this.transact(SVC.PING, Buffer.alloc(0), 3000)
    return true
  }

  async list(path) {
    const data = await this.transact(SVC.LIST, Buffer.from(String(path || '/'), 'utf8'))
    const rows = []
    for (const line of data.toString('utf8').split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const match = /^([FD])\s+(\d+)\s+(.+)$/.exec(trimmed)
      if (!match) continue
      rows.push({ name: match[3].trim(), is_dir: match[1] === 'D', size: Number(match[2]) || 0 })
    }
    rows.sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.localeCompare(b.name))
    return rows
  }

  async open(mode, path) {
    const payload = Buffer.concat([Buffer.from([mode & 0xff]), Buffer.from(String(path), 'utf8')])
    const data = await this.transact(SVC.OPEN, payload)
    return data.length >= 2 ? data.readUInt16BE(0) : 0
  }

  async read(handle, offset, length) {
    const payload = Buffer.alloc(6)
    payload.writeUInt16BE(handle, 0)
    payload.writeUInt32BE(offset >>> 0, 2)
    const tail = Buffer.alloc(2)
    tail.writeUInt16BE(length, 0)
    return this.transact(SVC.READ, Buffer.concat([payload, tail]), 8000)
  }

  async write(handle, offset, data) {
    const head = Buffer.alloc(6)
    head.writeUInt16BE(handle, 0)
    head.writeUInt32BE(offset >>> 0, 2)
    const reply = await this.transact(SVC.WRITE, Buffer.concat([head, data]), 10_000)
    return reply.length >= 4 ? reply.readUInt32BE(0) : 0
  }

  async closeHandle(handle) {
    const payload = Buffer.alloc(2)
    payload.writeUInt16BE(handle, 0)
    return this.transact(SVC.CLOSE, payload)
  }

  async crc(path) {
    const data = await this.transact(SVC.CRC, Buffer.from(String(path), 'utf8'), 10_000)
    if (data.length < 8) throw new Error('CRC 响应太短')
    return { crc32: data.readUInt32BE(0), size: data.readUInt32BE(4) }
  }

  async remove(path) {
    return this.transact(SVC.DELETE, Buffer.from(String(path), 'utf8'))
  }

  async otaVerify(path) {
    const data = await this.transact(SVC.OTA_VERIFY, Buffer.from(String(path), 'utf8'), 20_000)
    if (data.length < 2) return { version: 0, payloadCrc: 0, size: 0 }
    const size = data.length >= 10 ? data.readUInt32BE(6) : 0
    return {
      version: data.readUInt16BE(0),
      payloadCrc: data.length >= 6 ? data.readUInt32BE(2) : 0,
      size,
    }
  }

  async otaApply(path) {
    return this.transact(SVC.OTA_APPLY, Buffer.from(String(path), 'utf8'), 20_000)
  }

  async reboot() {
    return this.transact(SVC.REBOOT, Buffer.alloc(0), 5000).catch(() => null)
  }

  /** Read a whole file into a Buffer (device read chunks are capped at 1000 B). */
  async readFile(path) {
    const handle = await this.open(0, path)
    const chunks = []
    let offset = 0
    for (;;) {
      const data = await this.read(handle, offset, 1000)
      if (!data || data.length === 0) break
      chunks.push(data)
      offset += data.length
      if (data.length < 1000) break
    }
    await this.closeHandle(handle).catch(() => null)
    return Buffer.concat(chunks)
  }

  /** Create/truncate and write a whole file with 512-byte chunks. */
  async writeFile(path, data, { chunk = 512, gap = 6, onProgress } = {}) {
    const handle = await this.open(1, path)
    let offset = 0
    while (offset < data.length) {
      const piece = data.subarray(offset, offset + chunk)
      const written = await this.write(handle, offset, piece)
      if (written !== piece.length) throw new Error(`设备只写进 ${written}/${piece.length} 字节`)
      offset += piece.length
      onProgress?.(offset)
      if (gap > 0) await new Promise((resolve) => setTimeout(resolve, gap))
    }
    await this.closeHandle(handle)
    return offset
  }
}

export function connectSvc(host, port, timeout) {
  const client = new SvcClient()
  return client.connect(host, port, timeout).then(() => client)
}
