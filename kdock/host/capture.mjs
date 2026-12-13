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
import { existsSync } from 'node:fs'
import { createInterface } from 'node:readline'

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

export function createCapture({ emit, dataDir }) {
  let tshark = null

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
    const cmd = findExe('USBPcapCMD.exe', ['C:/Program Files/USBPcap', 'C:/Program Files (x86)/USBPcap'])
    return {
      installed: false,
      commandInstalled: !!cmd,
      driverReady: false,
      driverState: cmd ? 'driver-not-verified' : 'not-installed',
      cmd: cmd || null,
      rootHubs: [],
      rebootPending: false,
      devices: [],
      states: {},
    }
  }

  return {
    tsharkInfo,
    startTshark,
    stopTshark,
    usbpcapInfo,
    startUsbpcap() {
      throw new Error('USBPcap 采集需要管理员权限的过滤驱动；请先安装 USBPcap 并用管理员身份运行 DSH')
    },
    stopUsbpcap() {
      return null
    },
    dispose() {
      stopTshark()
    },
  }
}
