/**
 * Monitor-page capture bridge: Wireshark's tshark (network) and USBPcap.
 *
 * KDock does not bundle either tool; it discovers the user's installation and
 * spawns it. tshark lines are converted to the same compact records KDock
 * emits on `net://cap`. USBPcap needs its filter driver plus elevation, so this
 * port reports the discovered state and surfaces a clear error when capturing
 * is requested without the driver.
 */
import { spawn } from 'node:child_process'
import { closeSync, existsSync, openSync } from 'node:fs'
import { createInterface } from 'node:readline'

const USBPCAP_DIRS = ['C:/Program Files/USBPcap', 'C:/Program Files (x86)/USBPcap']

const TOOL_SEARCH = [
  'C:/Program Files/Wireshark',
  'C:/Program Files (x86)/Wireshark',
  'D:/wireshark',
  'E:/wireshark',
  'F:/wireshark',
]

function findExe(name, extra = []) {
  const pathEnv = process.env.PATH ?? ''
  for (const root of pathEnv.split(';')) {
    const candidate = root.trim() ? `${root.trim()}\\${name}` : ''
    if (candidate && existsSync(candidate)) return candidate
  }
  for (const dir of [...TOOL_SEARCH, ...extra]) {
    const candidate = `${dir}\\${name}`
    if (existsSync(candidate)) return candidate
  }
  return ''
}

function runText(exe, args, timeout = 8000) {
  return new Promise((resolveText) => {
    let child
    try {
      child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      resolveText('')
      return
    }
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
      resolveText(out)
    }, timeout)
    child.on('error', () => {
      clearTimeout(timer)
      resolveText('')
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolveText(out)
    })
  })
}

/** pcap (DLT_USBPCAP) parser; shared by the capture path and unit tests. */
export class UsbPcapParser {
  constructor() {
    this.buffer = Buffer.alloc(0)
    this.headerDone = false
  }

  feed(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    const out = []
    let pos = 0
    if (!this.headerDone) {
      if (this.buffer.length < 24) return out
      if (this.buffer.readUInt32LE(0) !== 0xa1b2c3d4) {
        this.buffer = Buffer.alloc(0)
        return out
      }
      pos = 24
      this.headerDone = true
    }
    while (this.buffer.length >= pos + 16) {
      const tsSeconds = this.buffer.readUInt32LE(pos)
      const tsMicros = this.buffer.readUInt32LE(pos + 4)
      const ts = tsSeconds * 1_000_000 + tsMicros
      const length = this.buffer.readUInt32LE(pos + 8)
      if (length > 4 * 1024 * 1024) {
        this.buffer = Buffer.alloc(0)
        return out
      }
      if (this.buffer.length < pos + 16 + length) break
      const record = decodeUsbPacket(this.buffer.subarray(pos + 16, pos + 16 + length), ts)
      if (record) out.push(record)
      pos += 16 + length
    }
    if (pos > 0) this.buffer = this.buffer.subarray(pos)
    return out
  }
}

function decodeUsbPacket(d, fallbackTs) {
  if (d.length < 27) return null
  const hlen = d.readUInt16LE(0)
  if (hlen < 27 || d.length < hlen) return null
  const status = d.readUInt32LE(10)
  const info = d[16]
  const bus = d.readUInt16LE(17)
  const dev = d.readUInt16LE(19)
  const ep = d[21]
  const xfer = d[22]
  const dlen = d.readUInt32LE(23)
  if (xfer === 0xfe || xfer === 0xff) return null
  const payload = d.subarray(hlen)
  const kind = { 0: 'iso', 1: 'int', 2: 'ctl', 3: 'bulk' }[xfer] || '?'
  const record = {
    t: fallbackTs,
    bus,
    dev,
    ep: '0x' + ep.toString(16).toUpperCase().padStart(2, '0'),
    xfer: kind,
    dir: info & 1 ? 'IN' : 'OUT',
    status,
    len: dlen,
    data: payload.toString('base64'),
  }
  if (xfer === 2) {
    const stage = hlen > 27 ? d[27] : 0xff
    record.stage = stage
    if (stage === 0 && payload.length >= 8) {
      const bm = payload[0]
      record.setup = {
        bmRequestType: '0x' + bm.toString(16).toUpperCase().padStart(2, '0'),
        bRequest: '0x' + payload[1].toString(16).toUpperCase().padStart(2, '0'),
        wValue: payload.readUInt16LE(2),
        wIndex: payload.readUInt16LE(4),
        wLength: payload.readUInt16LE(6),
      }
    }
  }
  return record
}

function isElevated() {
  return new Promise((resolveCheck) => {
    let child
    try {
      child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
        ],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
      )
    } catch {
      resolveCheck(false)
      return
    }
    let out = ''
    child.stdout.on('data', (chunk) => {
      out += chunk
    })
    child.on('error', () => resolveCheck(false))
    child.on('close', () => resolveCheck(/^true/i.test(out.trim())))
  })
}

function probeUsbPcapDevices() {
  const devices = []
  for (let index = 1; index <= 8; index += 1) {
    const path = '\\\\.\\USBPcap' + index
    try {
      closeSync(openSync(path, 'r+'))
      devices.push({ device: path, index, state: 'ready' })
    } catch (error) {
      if (error.code === 'EACCES' || error.code === 'EPERM') {
        devices.push({ device: path, index, state: 'elevation-required' })
      }
    }
  }
  return devices
}

export function createCapture({ emit, dataDir }) {
  let tshark = null
  let usbpcap = null

  async function tsharkInfo() {
    const cmd = findExe('tshark.exe')
    const interfaces = []
    if (cmd) {
      const text = await runText(cmd, ['-D'])
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        const dot = trimmed.indexOf('. ')
        if (dot < 0) continue
        const index = trimmed.slice(0, dot).trim()
        let rest = trimmed.slice(dot + 2)
        let name = ''
        const paren = rest.lastIndexOf(' (')
        if (paren >= 0) {
          name = rest.slice(paren + 2).replace(/\)$/, '').trim()
          rest = rest.slice(0, paren)
        }
        if (!rest.includes('NPF') && !rest.includes('Loopback')) continue
        interfaces.push({ index, device: rest, name })
      }
    }
    return { installed: !!cmd, cmd: cmd || null, interfaces }
  }

  function startTshark(iface) {
    if (!String(iface ?? '').trim()) throw new Error('先选择网卡')
    stopTshark()
    const cmd = findExe('tshark.exe')
    if (!cmd) throw new Error('没装 Wireshark / tshark —— 到「环境配置」里装一个')
    const child = spawn(
      cmd,
      [
        '-i', String(iface),
        '-l', '-T', 'ek',
        '-e', 'frame.time_epoch', '-e', 'frame.number', '-e', 'frame.len',
        '-e', 'eth.src', '-e', 'eth.dst', '-e', 'ip.src', '-e', 'ip.dst',
        '-e', '_ws.col.Protocol', '-e', '_ws.col.Info',
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    tshark = child
    const reader = createInterface({ input: child.stdout })
    reader.on('line', (line) => {
      if (!line.trimStart().startsWith('{')) return
      let value
      try {
        value = JSON.parse(line)
      } catch {
        return
      }
      const layers = value?.layers
      if (!layers) return
      const get = (key) => {
        const entry = layers[key]
        const first = Array.isArray(entry) ? entry[0] : entry
        return typeof first === 'string' ? first : ''
      }
      const seconds = Number.parseFloat(get('frame_time_epoch')) || 0
      const record = {
        t: Math.round(seconds * 1_000_000),
        no: get('frame_number'),
        len: get('frame_len'),
        src: get('ip_src') || get('eth_src'),
        dst: get('ip_dst') || get('eth_dst'),
        proto: get('_ws_col_protocol'),
        info: get('_ws_col_info'),
      }
      emit('net://cap', { record })
    })
    const finish = () => {
      if (tshark === child) tshark = null
      emit('net://cap-end', {})
    }
    child.on('close', finish)
    child.on('error', (error) => {
      emit('net://cap', { record: { t: Date.now() * 1000, no: '', len: '', src: '', dst: '', proto: 'error', info: error.message } })
      finish()
    })
    return { ok: true }
  }

  function stopTshark() {
    if (!tshark) return null
    const child = tshark
    tshark = null
    try {
      child.kill()
    } catch {
      /* ignore */
    }
    emit('net://cap-end', {})
    return null
  }

  async function usbpcapInfo() {
    const cmd = findExe('USBPcapCMD.exe', USBPCAP_DIRS)
    const devices = probeUsbPcapDevices()
    const elevated = await isElevated()
    const driverReady = devices.length > 0
    const driverState = !cmd
      ? 'not-installed'
      : driverReady
        ? elevated
          ? 'ready'
          : 'elevation-required'
        : 'missing'
    return {
      installed: !!cmd && driverReady,
      commandInstalled: !!cmd,
      driverReady,
      driverState,
      elevated,
      cmd: cmd || null,
      rootHubs: devices.map((entry) => 'USBPcap' + entry.index),
      rebootPending: !!cmd && !driverReady,
      devices: devices.map((entry) => entry.device),
      states: Object.fromEntries(devices.map((entry) => [entry.device, entry.state])),
    }
  }

  async function startUsbpcap(device, devices) {
    const cmd = findExe('USBPcapCMD.exe', USBPCAP_DIRS)
    if (!cmd) throw new Error('未安装 USBPcap（USBPcapCMD.exe）—— 先安装 USBPcap 驱动与命令行工具')
    if (!(await isElevated())) {
      throw new Error('USB 抓包需要管理员权限：请以管理员身份启动 DSH 后重试（普通用户无法打开 USBPcap 控制设备）')
    }
    if (!device) throw new Error('没有选择 USB 根集线器')
    this.stopUsbpcap()
    const args = ['-d', String(device)]
    const filter = String(devices ?? '').trim()
    if (filter) args.push('--devices', filter)
    else args.push('-A')
    args.push('-o', '-')
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    usbpcap = { child, parser: new UsbPcapParser(), stderr: [] }
    child.stdout.on('data', (chunk) => {
      if (!usbpcap || usbpcap.child !== child) return
      const records = usbpcap.parser.feed(chunk)
      for (let index = 0; index < records.length; index += 256) {
        emit('usb://cap', { records: records.slice(index, index + 256) })
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      if (usbpcap?.child === child) {
        usbpcap.stderr.push(String(chunk).trim())
        if (usbpcap.stderr.length > 20) usbpcap.stderr.shift()
      }
    })
    child.on('error', (error) => {
      emit('usb://cap', { records: [], error: error.message })
    })
    child.on('close', () => {
      if (usbpcap?.child === child) {
        usbpcap = null
        emit('usb://cap-end', {})
      }
    })
    return { ok: true, device: String(device), elevated: true }
  }

  return {
    tsharkInfo,
    startTshark,
    stopTshark,
    usbpcapInfo,
    startUsbpcap,
    stopUsbpcap() {
      if (!usbpcap) return null
      const current = usbpcap
      usbpcap = null
      try {
        current.child.kill()
      } catch {
        /* ignore */
      }
      emit('usb://cap-end', {})
      return null
    },
    dispose() {
      stopTshark()
      this.stopUsbpcap()
    },
  }
}
