/**
 * Serial `.fw` online upgrade for the KDock panel.
 *
 * Mirrors the desktop flow: clear the line, ask the device for `upload firmware`,
 * wait for its YMODEM prompt, send the package with YMODEM, wait for the device
 * to confirm the upload, then ask it to flash and reboot. Progress is published
 * on the same `upgrade://state` / `upgrade://log` events the KDock UI listens to.
 */
import { sendYmodem } from './ymodem.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

class ByteQueue {
  constructor() {
    this.buffer = Buffer.alloc(0)
    this.waiters = new Set()
    this.lastActivity = Date.now()
  }

  push(bytes) {
    this.buffer = Buffer.concat([this.buffer, bytes])
    this.lastActivity = Date.now()
    for (const waiter of [...this.waiters]) waiter()
  }

  clear() {
    this.buffer = Buffer.alloc(0)
  }

  text() {
    return this.buffer.toString('utf8')
  }

  /** Wait until one of `bytes` appears; returns the byte or null on timeout. */
  waitForByte(bytes, timeout) {
    const wanted = new Set(bytes)
    return new Promise((resolve) => {
      let finished = false
      const finish = (value) => {
        if (finished) return
        finished = true
        cleanup()
        resolve(value)
      }
      const check = () => {
        for (let index = 0; index < this.buffer.length; index += 1) {
          if (wanted.has(this.buffer[index])) {
            const value = this.buffer[index]
            this.buffer = this.buffer.subarray(index + 1)
            finish(value)
            return
          }
        }
        // Keep only enough tail to decode a split UTF-8 sequence.
        if (this.buffer.length > 8192) this.buffer = this.buffer.subarray(-4096)
      }
      const timer = setTimeout(() => finish(null), timeout)
      const waiter = () => check()
      const cleanup = () => {
        clearTimeout(timer)
        this.waiters.delete(waiter)
      }
      this.waiters.add(waiter)
      check()
    })
  }

  /** Wait until any text pattern appears; returns the pattern or null. */
  waitForText(patterns, timeout) {
    return new Promise((resolve) => {
      let finished = false
      const finish = (value) => {
        if (finished) return
        finished = true
        cleanup()
        resolve(value)
      }
      const check = () => {
        const text = this.text()
        for (const pattern of patterns) {
          const index = text.indexOf(pattern)
          if (index >= 0) {
            this.buffer = this.buffer.subarray(Buffer.byteLength(text.slice(0, index + pattern.length), 'utf8'))
            finish(pattern)
            return
          }
        }
      }
      const timer = setTimeout(() => finish(null), timeout)
      const waiter = () => check()
      const cleanup = () => {
        clearTimeout(timer)
        this.waiters.delete(waiter)
      }
      this.waiters.add(waiter)
      check()
    })
  }

  /** Resolve once no data arrived for `quietMs`, or after `totalMs`. */
  quiet(quietMs, totalMs) {
    return new Promise((resolve) => {
      const started = Date.now()
      const timer = setInterval(() => {
        if (Date.now() - this.lastActivity >= quietMs) {
          clearInterval(timer)
          resolve(true)
        } else if (Date.now() - started >= totalMs) {
          clearInterval(timer)
          resolve(false)
        }
      }, 250)
      if (Date.now() - this.lastActivity >= quietMs) {
        clearInterval(timer)
        resolve(true)
      }
    })
  }
}

export function createOta({ links, emit }) {
  const state = { running: false, percent: 0, text: '未升级' }
  let queue = null
  let unsubscribe = null
  let cancelled = false

  function publish(percent, text, running = true) {
    state.running = running
    state.percent = percent
    state.text = text
    emit('upgrade://state', { running, percent, text })
  }

  function log(text) {
    emit('upgrade://log', text)
    try {
      links.logSys(1, text)
    } catch {
      /* no link yet */
    }
  }

  function sanitizeName(name) {
    const cleaned = String(name || 'firmware.fw').replace(/[^\w.\-]/g, '_')
    return cleaned.toLowerCase().endsWith('.fw') ? cleaned : `${cleaned}.fw`
  }

  return {
    state() {
      return { ...state }
    },

    /** @param {{name: string, data: Buffer, slot?: number}} request */
    async start({ name, data, slot = 1 }) {
      if (state.running) throw new Error('上一次升级还没结束')
      if (!data || data.length === 0) throw new Error('固件内容是空的')
      const endpoint = links.endpoint(slot)
      if (!endpoint) throw new Error('请先连接设备：串口选 COM 口，网口用 TCP Client 连设备 IP:6666')
      if (endpoint.mode !== 'serial' && process.env.KDOCK_OTA_ALLOW_TCP !== '1') {
        throw new Error('DSH 版本目前只移植了串口 YMODEM 在线升级；网口 SVC1 服务通道尚未移植')
      }
      const firmwareName = sanitizeName(name)
      cancelled = false
      state.running = true
      state.percent = 0
      state.text = '准备升级 ...'
      publish(0, '准备升级 ...')

      queue = new ByteQueue()
      unsubscribe = links.subscribe(slot, (bytes) => queue.push(bytes))
      try {
        // 1. Drain whatever the shell printed before the upgrade.
        await sleep(300)
        queue.clear()
        for (let index = 0; index < 2; index += 1) {
          await links.writeRaw(slot, Buffer.from('\r\n'))
          await sleep(150)
        }
        queue.clear()

        // 2. Enter the device's upload state.
        log(`串口升级: ${firmwareName}  (${data.length} B)`)
        log('发送 upload firmware ...')
        await links.writeRaw(slot, Buffer.from('upload firmware\r\n'))
        const prompt = await queue.waitForText(['upload ->', 'Now in your terminal tool', 'YMODEM'], 30_000)
        if (!prompt) throw new Error('设备没有进入 upload/YMODEM 状态（串口要接在跑 app 的那块板上）')
        log('设备已进入接收状态，开始发送固件 ...')

        // 3. YMODEM transfer.
        await sendYmodem({
          name: firmwareName,
          data,
          io: {
            waitFor: (bytes, timeout) => queue.waitForByte(bytes, timeout),
            write: (bytes) => void links.writeRaw(slot, bytes),
          },
          onProgress: (fraction) => {
            const percent = Math.round(fraction * 86)
            if (percent !== state.percent) publish(percent, `发送固件 ${percent}%`)
          },
          log,
          blockDelay: 4,
        })

        // 4. Device confirms it stored the package.
        log('等待设备保存固件 ...')
        const done = await queue.waitForText(['upload: ok', 'upload: crc32'], 120_000)
        if (!done) throw new Error('没等到 upload 完成回显')
        publish(88, '上传完成，通知 app 写入 ...')

        // 5. Ask the app to flash and reboot.
        await links.writeRaw(slot, Buffer.from(`upgrade ${firmwareName} -f -s\r\n`))
        publish(90, '设备重启中，等待新固件 ...')
        await queue.quiet(8_000, 180_000)
        if (cancelled) throw new Error('升级已取消')
        publish(100, '升级成功')
        log('升级成功')
        state.running = false
        return { ok: true, name: firmwareName, bytes: data.length }
      } catch (error) {
        state.running = false
        state.text = error.message
        emit('upgrade://state', { running: false, percent: state.percent, text: error.message })
        log(`升级失败: ${error.message}`)
        throw error
      } finally {
        if (unsubscribe) unsubscribe()
        unsubscribe = null
        queue = null
      }
    },

    cancel() {
      cancelled = true
      state.running = false
      state.text = '已取消'
      emit('upgrade://state', { running: false, percent: state.percent, text: '已取消' })
      return null
    },

    dispose() {
      cancelled = true
      if (unsubscribe) unsubscribe()
      unsubscribe = null
      queue = null
    },
  }
}
