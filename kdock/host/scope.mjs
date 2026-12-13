/**
 * RIGOL DS1000Z-family oscilloscope control (SCPI over TCP 5555).
 *
 * Mirrors KDock's `scope` module: line-oriented `ask`, IEEE 488.2 definite-length
 * block reads for waveform/screenshot data, preamble-based scaling, automatic
 * measurements and the channel/timebase/trigger control surface.
 */
import * as net from 'node:net'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const CONNECT_TIMEOUT = 3000
const LINE_TIMEOUT = 4000

class Scpi {
  constructor() {
    this.socket = null
    this.buffer = Buffer.alloc(0)
    this.pending = null
  }

  connect(host, port) {
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host, port })
      this.socket = socket
      const timer = setTimeout(() => {
        socket.destroy()
        reject(new Error(`连不上 ${host}:${port}`))
      }, CONNECT_TIMEOUT)
      socket.once('connect', () => {
        clearTimeout(timer)
        socket.setNoDelay(true)
        socket.on('data', (chunk) => this.onData(chunk))
        socket.on('error', (error) => this.fail(error))
        socket.on('close', () => this.fail(new Error('示波器连接已关闭')))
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
    if (this.pending) this.pending()
  }

  fail(error) {
    if (this.pendingError) this.pendingError(error)
  }

  waitFor(predicate, timeout = LINE_TIMEOUT) {
    return new Promise((resolve, reject) => {
      let done = false
      const finish = (value) => {
        if (done) return
        done = true
        cleanup()
        resolve(value)
      }
      const fail = (error) => {
        if (done) return
        done = true
        cleanup()
        reject(error)
      }
      const timer = setTimeout(() => fail(new Error('示波器响应超时')), timeout)
      const check = () => {
        const result = predicate()
        if (result !== undefined) finish(result)
      }
      const cleanup = () => {
        clearTimeout(timer)
        this.pending = null
        this.pendingError = null
      }
      this.pending = check
      this.pendingError = fail
      check()
    })
  }

  async ask(command, timeout = LINE_TIMEOUT) {
    if (!this.socket) throw new Error('示波器还没连接')
    this.socket.write(`${command}\n`)
    return this.waitFor(() => {
      const index = this.buffer.indexOf(0x0a)
      if (index < 0) return undefined
      const line = this.buffer.subarray(0, index + 1).toString('utf8').trim()
      this.buffer = this.buffer.subarray(index + 1)
      return line
    }, timeout)
  }

  /** Send a set command; SCPI does not answer these. */
  send(command) {
    if (!this.socket) throw new Error('示波器还没连接')
    this.socket.write(`${command}\n`)
  }

  /** Read one IEEE 488.2 definite-length block body. */
  async readBlock(timeout = 15_000) {
    return this.waitFor(() => {
      if (this.buffer.length < 2) return undefined
      if (this.buffer[0] !== 0x23) {
        // Some firmware prefixes a newline; skip it.
        const start = this.buffer.indexOf(0x23)
        if (start < 0) {
          if (this.buffer.length > 8) this.buffer = this.buffer.subarray(-2)
          return undefined
        }
        this.buffer = this.buffer.subarray(start)
        return undefined
      }
      const digits = this.buffer[1] - 0x30
      if (!(digits >= 1 && digits <= 9)) return undefined
      if (this.buffer.length < 2 + digits) return undefined
      const length = Number(this.buffer.subarray(2, 2 + digits).toString('ascii'))
      const total = 2 + digits + length
      if (this.buffer.length < total) return undefined
      const body = Buffer.from(this.buffer.subarray(2 + digits, total))
      this.buffer = this.buffer.subarray(total)
      return body
    }, timeout)
  }

  async drain(ms) {
    const until = Date.now() + ms
    while (Date.now() < until) await new Promise((resolve) => setTimeout(resolve, Math.min(50, until - Date.now())))
    this.buffer = Buffer.alloc(0)
  }

  close() {
    if (this.socket) {
      try {
        this.socket.destroy()
      } catch {
        /* ignore */
      }
      this.socket = null
    }
  }
}

function num(text) {
  if (text === null || text === undefined) return null
  const value = Number.parseFloat(String(text))
  return Number.isFinite(value) ? value : null
}

function modelChannels(model) {
  const match = /DS1\d(\d\d)Z/i.exec(String(model))
  if (match) return Number(match[1]) >= 4 ? 4 : 2
  return 4
}

export function createScope() {
  let scpi = null
  let label = ''

  function ensure() {
    if (!scpi) throw new Error('示波器还没连接')
    return scpi
  }

  return {
    async connect(host, port) {
      this.close()
      const connection = new Scpi()
      await connection.connect(host, Number(port) || 5555)
      scpi = connection
      label = `${host}:${port}`
      await scpi.drain(150)
      const idn = await scpi.ask('*IDN?')
      return idn.trim()
    },

    close() {
      if (scpi) scpi.close()
      scpi = null
      label = ''
      return null
    },

    state() {
      return { connected: !!scpi, address: label }
    },

    async raw(command) {
      return ensure().ask(String(command))
    },

    async info() {
      const connection = ensure()
      const idn = await connection.ask('*IDN?')
      const parts = idn.split(',')
      const model = (parts[1] ?? '').trim()
      const count = modelChannels(model)
      const channels = []
      for (let index = 1; index <= count; index += 1) {
        const display = await connection.ask(`:CHAN${index}:DISP?`).catch(() => '')
        const scale = await connection.ask(`:CHAN${index}:SCAL?`).catch(() => null)
        const offset = await connection.ask(`:CHAN${index}:OFFS?`).catch(() => null)
        const coupling = await connection.ask(`:CHAN${index}:COUP?`).catch(() => '')
        const probe = await connection.ask(`:CHAN${index}:PROB?`).catch(() => null)
        channels.push({
          n: index,
          display: String(display).trim() === '1',
          scale: num(scale),
          offset: num(offset),
          coupling: String(coupling).trim(),
          probe: num(probe),
        })
      }
      return {
        idn: idn.trim(),
        model,
        channels,
        timebase: num(await connection.ask(':TIM:SCAL?').catch(() => null)),
        timebase_offset: num(await connection.ask(':TIM:OFFS?').catch(() => null)),
        sample_rate: num(await connection.ask(':ACQ:SRAT?').catch(() => null)),
        memory_depth: (await connection.ask(':ACQ:MDEP?').catch(() => '')).trim(),
        trigger: {
          source: (await connection.ask(':TRIG:EDGE:SOUR?').catch(() => '')).trim(),
          level: num(await connection.ask(':TRIG:EDGE:LEV?').catch(() => null)),
          sweep: (await connection.ask(':TRIG:SWE?').catch(() => '')).trim(),
          status: (await connection.ask(':TRIG:STAT?').catch(() => '')).trim(),
        },
      }
    },

    async measure(channel, items) {
      const connection = ensure()
      const channelNumber = Number(channel)
      if (!(channelNumber >= 1 && channelNumber <= 4)) throw new Error(`通道号 ${channel} 不对（1~4）`)
      const list = Array.isArray(items) && items.length > 0 ? items.map((item) => String(item).toUpperCase()) : ['VPP', 'FREQ', 'VMAX', 'VMIN']
      const values = {}
      for (const item of list) {
        const text = await connection.ask(`:MEAS:${item}? CHAN${channelNumber}`).catch(() => null)
        values[item] = num(text)
      }
      return { channel: channelNumber, items: values }
    },

    async wave(channel, points = 1200, mode = 'NORM') {
      const connection = ensure()
      const channelNumber = Number(channel)
      if (!(channelNumber >= 1 && channelNumber <= 4)) throw new Error(`通道号 ${channel} 不对（1~4）`)
      const raw = String(mode).toUpperCase() === 'RAW'
      const requested = raw ? Math.max(1200, Math.min(120000, Number(points) || 1200)) : Math.max(1, Math.min(1200, Number(points) || 1200))
      connection.send(`:WAV:SOUR CHAN${channelNumber}`)
      connection.send(':WAV:FORM BYTE')
      connection.send(`:WAV:MODE ${raw ? 'RAW' : 'NORM'}`)
      connection.send(`:WAV:POIN ${requested}`)
      const preambleText = await connection.ask(':WAV:PRE?')
      const preamble = preambleText.split(',').map((value) => Number.parseFloat(value.trim()))
      const [xincrement, xorigin, xreference, yincrement, yorigin, yreference] = [
        preamble[4],
        preamble[5],
        preamble[6],
        preamble[7],
        preamble[8],
        preamble[9],
      ]
      connection.socket.write(':WAV:DATA?\n')
      const body = await connection.readBlock(60_000)
      const acquired = body.length
      const stride = Math.max(1, Math.ceil(acquired / requested))
      const x = []
      const y = []
      for (let index = 0; index < acquired; index += stride) {
        x.push(Number((((index + xreference) * xincrement + xorigin)).toPrecision(8)))
        y.push(Number(((body[index] - yorigin - yreference) * yincrement).toPrecision(8)))
      }
      return {
        channel: channelNumber,
        mode: raw ? 'RAW' : 'NORM',
        requested,
        acquired,
        stride,
        points: y.length,
        xinc: Number((xincrement * stride).toPrecision(8)),
        x,
        y,
      }
    },

    async screenshot(path) {
      const connection = ensure()
      connection.socket.write(':DISP:DATA? ON,OFF,PNG\n')
      const body = await connection.readBlock(20_000)
      if (!body.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) throw new Error('截屏回的不是 PNG')
      const target = path || join(tmpdir(), 'kdock-scope', `scope_${Date.now()}.png`)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, body)
      return { path: target, bytes: body.length, dataUrl: `data:image/png;base64,${body.toString('base64')}` }
    },

    async savePng(path, dataUrl) {
      const base64 = String(dataUrl).split(',').pop() ?? ''
      const bytes = Buffer.from(base64, 'base64')
      if (bytes.length === 0) throw new Error('图片内容是空的')
      await mkdir(dirname(String(path)), { recursive: true })
      await writeFile(String(path), bytes)
      return { path, bytes: bytes.length }
    },

    async control(args) {
      const connection = ensure()
      const applied = []
      const channel = args?.channel !== undefined ? Math.min(4, Math.max(1, Number(args.channel))) : null
      if (channel) {
        if (args.display !== undefined) {
          connection.send(`:CHAN${channel}:DISP ${args.display ? 1 : 0}`)
          applied.push(`CH${channel} 显示=${!!args.display}`)
        }
        if (args.scale !== undefined) {
          if (Number(args.scale) <= 0) throw new Error('档位（scale，V/div）要大于 0')
          connection.send(`:CHAN${channel}:SCAL ${Number(args.scale)}`)
          applied.push(`CH${channel} 档位=${args.scale} V/div`)
        }
        if (args.offset !== undefined) {
          connection.send(`:CHAN${channel}:OFFS ${Number(args.offset)}`)
          applied.push(`CH${channel} 偏移=${args.offset} V`)
        }
        if (args.coupling !== undefined) {
          connection.send(`:CHAN${channel}:COUP ${String(args.coupling).toUpperCase().slice(0, 3)}`)
          applied.push(`CH${channel} 耦合=${args.coupling}`)
        }
        if (args.probe !== undefined) {
          connection.send(`:CHAN${channel}:PROB ${Number(args.probe)}`)
          applied.push(`CH${channel} 探头=${args.probe}`)
        }
      }
      if (args?.timebase !== undefined) {
        connection.send(`:TIM:SCAL ${Number(args.timebase)}`)
        applied.push(`时基=${args.timebase} s/div`)
      }
      if (args?.timebase_offset !== undefined) {
        connection.send(`:TIM:OFFS ${Number(args.timebase_offset)}`)
        applied.push(`水平偏移=${args.timebase_offset}`)
      }
      if (args?.run !== undefined) {
        connection.send(args.run ? ':RUN' : ':STOP')
        applied.push(args.run ? 'RUN' : 'STOP')
      }
      if (args?.autoset) {
        connection.send(':AUT')
        applied.push('AUTOSET')
      }
      if (args?.trigger_source !== undefined) {
        connection.send(`:TRIG:EDGE:SOUR ${String(args.trigger_source).toUpperCase()}`)
        applied.push(`触发源=${args.trigger_source}`)
      }
      if (args?.trigger_level !== undefined) {
        connection.send(`:TRIG:EDGE:LEV ${Number(args.trigger_level)}`)
        applied.push(`触发电平=${args.trigger_level}`)
      }
      return { applied }
    },
  }
}
