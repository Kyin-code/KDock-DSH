/**
 * KDock device file transfer over a serial link (cshell + base64).
 *
 * Device shell contract (KDock's own cshell):
 *   ls <dir>                              → `DIR <size> <name>` / `FILE <size> <name>` lines
 *   get <file> -t base64                  → `get: <file> (<n> bytes)`, base64 lines, `end`,
 *                                            `get: region crc32=<hex8>`
 *   put <file> -t base64 -s <n>           → `paste base64`, base64 stream, `end`
 *
 * The same commands also work over TCP client links for development/testing
 * (`KDOCK_DEVICE_FILES_ALLOW_TCP=1`); production device files are documented
 * for serial and the TCP 6666 service channel, which is a binary protocol and
 * not ported yet.
 */
import { writeFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { crc32 } from './firmware.mjs'
import { connectSvc } from './svc1.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

class Console {
  constructor(links, slot) {
    this.links = links
    this.slot = slot
    this.buffer = ''
    this.waiters = new Set()
    this.unsubscribe = links.subscribe(slot, (bytes) => {
      this.buffer += bytes.toString('utf8')
      if (this.buffer.length > 4 * 1024 * 1024) this.buffer = this.buffer.slice(-1024 * 1024)
      for (const waiter of [...this.waiters]) waiter()
    })
  }

  clear() {
    this.buffer = ''
  }

  async waitUntil(patterns, timeout, quietMs = 0) {
    const started = Date.now()
    let lastLen = this.buffer.length
    let lastChange = Date.now()
    return new Promise((resolve) => {
      const tick = () => {
        for (const pattern of patterns) {
          if (this.buffer.includes(pattern)) {
            cleanup()
            resolve(pattern)
            return
          }
        }
        if (this.buffer.length !== lastLen) {
          lastLen = this.buffer.length
          lastChange = Date.now()
        }
        if (quietMs > 0 && Date.now() - lastChange >= quietMs) {
          cleanup()
          resolve(null)
          return
        }
        if (Date.now() - started >= timeout) {
          cleanup()
          resolve(null)
        }
      }
      const timer = setInterval(tick, 25)
      const waiter = () => tick()
      const cleanup = () => {
        clearInterval(timer)
        this.waiters.delete(waiter)
      }
      this.waiters.add(waiter)
      tick()
    })
  }

  /** Run one shell command and collect its output until the shell goes quiet. */
  async run(command, { timeout = 10_000, quiet = 220 } = {}) {
    this.clear()
    await this.links.writeRaw(this.slot, Buffer.from(`${command}\r`))
    await sleep(30)
    const pattern = await this.waitUntil([], timeout, quiet)
    void pattern
    return this.buffer
  }

  close() {
    this.unsubscribe()
  }
}

function parseEntries(text) {
  const entries = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('cshell')) continue
    let match = /^(DIR|FILE)\s+(\d+)\s+(.+)$/.exec(trimmed)
    if (!match) match = /^([DF])\s+(\d+)\s+(.+)$/.exec(trimmed)
    if (!match) continue
    const isDir = match[1] === 'DIR' || match[1] === 'D'
    entries.push({ name: match[3].trim(), is_dir: isDir, size: Number(match[2]) || 0 })
  }
  entries.sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
  return entries
}

function decodePayload(text, expected) {
  const lines = text.split(/\r?\n/)
  let inPayload = false
  let declared = null
  let deviceCrc = null
  const chunks = []
  for (const raw of lines) {
    const line = raw.trim()
    if (line.startsWith('get: region crc32=')) {
      deviceCrc = Number.parseInt(line.slice('get: region crc32='.length).slice(0, 8), 16)
      continue
    }
    if (!inPayload) {
      const header = /^get: .*\((\d+) bytes\)/.exec(line)
      if (header) {
        declared = Number(header[1])
        inPayload = true
      }
      continue
    }
    if (line === 'end') {
      inPayload = false
      continue
    }
    if (!line || line.startsWith('get:') || line.startsWith('put:') || line.startsWith('cshell')) continue
    if (!/^[A-Za-z0-9+/=]+$/.test(line)) continue
    chunks.push(line)
  }
  const data = Buffer.from(chunks.join(''), 'base64')
  if (declared !== null && data.length !== declared) {
    throw new Error(`收到的长度不对：设备说 ${declared} 字节，实际 ${data.length}`)
  }
  if (expected !== null && data.length !== expected) {
    throw new Error(`文件长度与本地不符：期望 ${expected}，收到 ${data.length}`)
  }
  return { data, deviceCrc }
}

export function createDeviceFiles({ links }) {
  function slotOf(slot) {
    return Number(slot) || 1
  }

  function ensureEndpoint(slot) {
    const endpoint = links.endpoint(slot)
    if (!endpoint) throw new Error('还没有连接：先连上设备')
    if (endpoint.mode !== 'serial' && endpoint.mode !== 'tcp_client') {
      throw new Error(`当前是 ${endpoint.mode}，设备文件只支持串口或 TCP Client(6666)`)
    }
    return endpoint
  }

  function useSvc(endpoint) {
    return endpoint.mode === 'tcp_client' && process.env.KDOCK_DEVICE_FILES_FORCE_CSHELL !== '1'
  }

  function svcOf(endpoint) {
    return connectSvc(endpoint.host, Number(endpoint.port) || 6666, 3000)
  }

  return {
    async list(path, slot = 1) {
      const index = slotOf(slot)
      const endpoint = ensureEndpoint(index)
      if (useSvc(endpoint)) {
        const client = await svcOf(endpoint)
        try {
          return await client.list(String(path || '/').trim() || '/')
        } finally {
          client.close()
        }
      }
      const console = new Console(links, index)
      try {
        const output = await console.run(`ls ${String(path || '/').trim() || '/'}`)
        return parseEntries(output)
      } finally {
        console.close()
      }
    },

    async pull(path, saveTo, slot = 1) {
      const index = slotOf(slot)
      const endpoint = ensureEndpoint(index)
      if (!String(saveTo || '').trim()) throw new Error('没给保存路径')
      if (useSvc(endpoint)) {
        const client = await svcOf(endpoint)
        try {
          const data = await client.readFile(String(path))
          if (data.length === 0) throw new Error('设备返回空文件')
          const localCrc = crc32(data)
          await mkdir(dirname(saveTo), { recursive: true })
          await writeFile(saveTo, data)
          return { bytes: data.length, crc32: localCrc }
        } finally {
          client.close()
        }
      }
      const console = new Console(links, index)
      try {
        console.clear()
        await links.writeRaw(index, Buffer.from(`get ${path} -t base64\r`))
        const stop = await console.waitUntil(
          ['get: region crc32=', 'get: cannot open', 'transfer failed', 'get: aborted', 'unknown mode'],
          900_000,
        )
        if (!stop) throw new Error('设备没有返回文件内容')
        if (stop !== 'get: region crc32=') throw new Error(`设备拒绝取文件: ${console.buffer.trim().slice(-200)}`)
        // Read the rest of the CRC line.
        const started = Date.now()
        while (!/crc32=[0-9a-fA-F]{8}/.test(console.buffer) && Date.now() - started < 2000) await sleep(30)
        const { data, deviceCrc } = decodePayload(console.buffer, null)
        if (data.length === 0) throw new Error('没收到内容：设备没回 base64？')
        const localCrc = crc32(data)
        if (deviceCrc !== null && deviceCrc !== localCrc) {
          throw new Error(
            `CRC 不匹配：设备 ${deviceCrc.toString(16).toUpperCase()} vs 本机 ${localCrc.toString(16).toUpperCase()}（串口丢字节了，重来一次）`,
          )
        }
        await mkdir(dirname(saveTo), { recursive: true })
        await writeFile(saveTo, data)
        return { bytes: data.length, crc32: localCrc }
      } finally {
        console.close()
      }
    },

    async upload(path, data, slot = 1) {
      const index = slotOf(slot)
      const endpoint = ensureEndpoint(index)
      if (!String(path || '').trim()) throw new Error('没给设备上的目标路径')
      if (!data || data.length === 0) throw new Error('本地文件是空的')
      if (useSvc(endpoint)) {
        const client = await svcOf(endpoint)
        try {
          await client.remove(String(path)).catch(() => null)
          const bytes = await client.writeFile(String(path), data)
          const device = await client.crc(String(path)).catch(() => null)
          if (device) {
            const local = crc32(data)
            if (device.size !== data.length || device.crc32 !== local) {
              throw new Error(`CRC 不一致：设备 ${device.crc32.toString(16)} / ${device.size} B`)
            }
          }
          return bytes
        } finally {
          client.close()
        }
      }
      const console = new Console(links, index)
      try {
        console.clear()
        await links.writeRaw(index, Buffer.from(`put ${path} -t base64 -s ${data.length}\r`))
        const ready = await console.waitUntil(['paste base64'], 10_000)
        if (!ready) throw new Error(`设备没进入 base64 接收状态。设备说: ${console.buffer.trim().slice(-200)}`)
        const encoded = data.toString('base64')
        for (let offset = 0; offset < encoded.length; offset += 128) {
          await links.writeRaw(index, Buffer.from(encoded.slice(offset, offset + 128), 'ascii'))
          await sleep(12)
        }
        await links.writeRaw(index, Buffer.from('\r\nend\r\n'))
        const done = await console.waitUntil(['put: ok', 'put: done', 'put: crc32', 'put: fail', 'put: error'], 60_000)
        if (!done) throw new Error('没等到设备的接收完成回显')
        if (done === 'put: fail' || done === 'put: error') {
          throw new Error(`设备写入失败: ${console.buffer.trim().slice(-200)}`)
        }
        return data.length
      } finally {
        console.close()
      }
    },
  }
}
