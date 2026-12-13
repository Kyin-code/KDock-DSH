/**
 * Privilege/driver diagnostics for running inside DSH.
 *
 * DSH runs as the logged-in user, so anything that needs an elevated token or a
 * kernel driver has to be discovered and reported instead of assumed. This
 * module collects local capability state without personal data: no host name,
 * user name, MAC address or device serial numbers leave this file.
 */
import { spawn } from 'node:child_process'
import { createSocket } from 'node:dgram'

const KNOWN_VIDS = {
  '0483': 'STMicroelectronics',
  '1366': 'SEGGER',
  '0403': 'FTDI',
  '1a86': 'WCH',
  '303a': 'Espressif',
  '10c4': 'Silicon Labs',
  '2e8a': 'Raspberry Pi',
  '0d28': 'ARM/DAPLink',
  '1209': 'pid.codes',
  '0925': 'Saleae',
  '2a0e': 'DreamSourceLab',
  '0bda': 'Realtek',
  '18d1': 'Google/Android',
  '2207': 'Rockchip',
  '0x1a86': 'WCH',
}

function runPowerShell(script, timeout = 12_000) {
  return new Promise((resolveRun) => {
    let child
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      resolveRun('')
      return
    }
    let out = ''
    child.stdout.setEncoding('utf8')
    child.stderr.resume()
    child.stdout.on('data', (chunk) => {
      out += chunk
    })
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      resolveRun(out)
    }, timeout)
    child.on('error', () => {
      clearTimeout(timer)
      resolveRun('')
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolveRun(out)
    })
  })
}

function asArray(value) {
  if (value == null || value === '') return []
  return Array.isArray(value) ? value : [value]
}

function parseJson(text, fallback) {
  const trimmed = String(text ?? '').trim()
  const start = trimmed.indexOf('{')
  if (start < 0) return fallback
  try {
    return JSON.parse(trimmed.slice(start))
  } catch {
    return fallback
  }
}

function deviceIdentity(instanceId) {
  const match = /VID_([0-9A-F]{4})&PID_([0-9A-F]{4})/i.exec(String(instanceId ?? ''))
  if (!match) return null
  const vid = match[1].toUpperCase()
  const pid = match[2].toUpperCase()
  return { vid, pid, vendor: KNOWN_VIDS[vid] ?? KNOWN_VIDS[vid.toLowerCase()] ?? '' }
}

function probeKind(name) {
  const text = String(name ?? '')
  if (/ST-?Link/i.test(text)) return 'stlink'
  if (/J-?Link/i.test(text)) return 'jlink'
  if (/CMSIS|DAPLink|Debug Probe/i.test(text)) return 'cmsis-dap'
  if (/Saleae/i.test(text)) return 'saleae'
  if (/DSLogic|DreamSource/i.test(text)) return 'dslogic'
  if (/Android|ADB/i.test(text)) return 'android'
  if (/FTDI|CP210|CH34|USB Serial|UART/i.test(text)) return 'serial'
  if (/ESP32|Espressif/i.test(text)) return 'esp'
  return 'usb'
}

function testUdpPort(port) {
  return new Promise((resolveTest) => {
    const socket = createSocket('udp4')
    const done = (result) => {
      try {
        socket.close()
      } catch {
        /* ignore */
      }
      resolveTest(result)
    }
    const timer = setTimeout(() => done({ port, bindable: false, error: '绑定超时' }), 1500)
    socket.once('error', (error) => {
      clearTimeout(timer)
      done({ port, bindable: false, error: error.code || error.message })
    })
    socket.bind(port, '0.0.0.0', () => {
      clearTimeout(timer)
      done({ port, bindable: true, error: '' })
    })
  })
}

export function createSysinfo({ links, env, net }) {
  async function diagnose() {
    const [netInfo, ports, systemText, envScan, udp69] = await Promise.all([
      net.info().catch(() => ({})),
      links.listPorts().catch(() => []),
      runPowerShell(
        [
          "$ErrorActionPreference='SilentlyContinue'",
          '$elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
          "$services = Get-Service -Name USBPcap,WinUSB,libusbK,libusb0,usbser,FTDIBUS -ErrorAction SilentlyContinue | Select-Object Name,@{n='Status';e={$_.Status.ToString()}},@{n='StartType';e={$_.StartType.ToString()}}",
          "$devices = Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -match '^USB\\\\VID_' -and ($_.FriendlyName -match 'ST-?Link|J-?Link|CMSIS|DAP|Debug Probe|Android|ADB|USB Serial|UART|FTDI|CP210|CH34|ESP32|Saleae|DSLogic') } | Select-Object FriendlyName,Status,Class,InstanceId",
          "$firewall = Get-NetFirewallProfile -ErrorAction SilentlyContinue | Select-Object Name,Enabled,@{n='DefaultInboundAction';e={$_.DefaultInboundAction.ToString()}}",
          '[pscustomobject]@{ elevated = [bool]$elevated; services = @($services); devices = @($devices); firewall = @($firewall) } | ConvertTo-Json -Depth 5 -Compress',
        ].join('; '),
      ).catch(() => ''),
      env.scan({ force: false }).catch(() => ({ items: [] })),
      testUdpPort(69),
    ])

    const system = parseJson(systemText, { elevated: false, services: [], devices: [], firewall: [] })
    const tools = {}
    for (const item of envScan.items ?? []) {
      tools[item.id] = { installed: !!item.installed, version: item.version || '', path: item.path || '' }
    }

    const usbDevices = asArray(system.devices)
      .map((device) => {
        const identity = deviceIdentity(device.InstanceId)
        if (!identity) return null
        const name = String(device.FriendlyName ?? '').trim()
        return {
          name: name || `${identity.vendor} device`,
          status: String(device.Status ?? ''),
          class: String(device.Class ?? ''),
          kind: probeKind(name),
          vendor: identity.vendor,
          vid: identity.vid,
          pid: identity.pid,
        }
      })
      .filter(Boolean)
      .slice(0, 24)

    const services = asArray(system.services).map((service) => ({
      name: String(service.Name ?? ''),
      status: String(service.Status ?? ''),
      startType: String(service.StartType ?? ''),
    }))
    const serviceOf = (name) => services.find((service) => service.name.toLowerCase() === name.toLowerCase())

    const hasKind = (...kinds) => usbDevices.some((device) => kinds.includes(device.kind))
    const tool = (id) => tools[id]?.installed === true

    const usbpcapInstalled = !!serviceOf('USBPcap') || tool('tshark') === true
    const usbpcapService = serviceOf('USBPcap')
    const capabilities = [
      {
        id: 'serial',
        name: '串口传输',
        state: ports.length > 0 ? 'ready' : 'no-device',
        detail: ports.length > 0 ? `发现 ${ports.length} 个串口` : '未发现串口；插上设备后在传输页刷新',
        needsAdmin: false,
      },
      {
        id: 'tftp',
        name: 'TFTP 服务（UDP 69）',
        state: udp69.bindable ? 'ready' : 'blocked',
        detail: udp69.bindable
          ? '可以绑定；Windows 防火墙可能仍需放行入站'
          : `绑定失败：${udp69.error}（可能被占用或被策略拦截）`,
        needsAdmin: false,
      },
      {
        id: 'adb',
        name: 'ADB',
        state: !tool('adb') ? 'missing-tool' : hasKind('android') ? 'ready' : 'tool-only',
        detail: !tool('adb')
          ? '未安装 platform-tools'
          : hasKind('android')
            ? '已发现 Android USB 接口'
            : 'adb 已安装，但未发现 Android 设备（可能需要厂商 USB 驱动）',
        needsAdmin: false,
      },
      {
        id: 'openocd',
        name: 'OpenOCD 烧录 / 调试',
        state: !tool('openocd') ? 'missing-tool' : hasKind('stlink', 'cmsis-dap', 'jlink') ? 'ready' : 'tool-only',
        detail: !tool('openocd')
          ? '未安装 OpenOCD'
          : hasKind('stlink', 'cmsis-dap', 'jlink')
            ? '已发现调试探针'
            : 'OpenOCD 已安装，但未发现 ST-Link/CMSIS-DAP/J-Link（探头可能需要 WinUSB/libusb 驱动）',
        needsAdmin: false,
      },
      {
        id: 'jlink',
        name: 'J-Link',
        state: !tool('jlink') ? 'missing-tool' : hasKind('jlink') ? 'ready' : 'tool-only',
        detail: !tool('jlink') ? '未安装 SEGGER J-Link 软件' : hasKind('jlink') ? '已发现 J-Link' : '软件已安装，未发现 J-Link 探头',
        needsAdmin: false,
      },
      {
        id: 'sigrok',
        name: '逻辑分析仪采集',
        state: !tool('sigrok') ? 'missing-tool' : hasKind('saleae', 'dslogic') ? 'ready' : 'tool-only',
        detail: !tool('sigrok')
          ? '未安装 sigrok-cli'
          : hasKind('saleae', 'dslogic')
            ? '已发现逻辑分析仪'
            : 'sigrok-cli 已安装，但未发现 Saleae/DSLogic（可能需要 WinUSB/libusbK 驱动）',
        needsAdmin: false,
      },
      {
        id: 'usbpcap',
        name: 'USB 抓包',
        state: !usbpcapInstalled
          ? 'missing-tool'
          : usbpcapService?.status === 'Running'
            ? system.elevated
              ? 'ready'
              : 'needs-admin'
            : 'needs-driver',
        detail: !usbpcapInstalled
          ? '未安装 USBPcap'
          : usbpcapService?.status === 'Running'
            ? system.elevated
              ? '驱动服务正在运行'
              : '驱动服务已运行，但 DSH 是标准用户；抓包需要以管理员身份启动'
            : '已安装 USBPcap，但驱动服务未运行/未安装（需要管理员安装驱动）',
        needsAdmin: true,
      },
      {
        id: 'screen',
        name: '屏幕共享（VNC）',
        state: 'ready',
        detail: 'VNC 为内置实现，仅需要网络连通性',
        needsAdmin: false,
      },
      {
        id: 'stream',
        name: 'RTSP/RTMP/H.264 屏幕流',
        state: tool('ffmpeg') ? 'ready' : 'missing-tool',
        detail: tool('ffmpeg') ? '已安装 ffmpeg' : '未安装 ffmpeg；流媒体解码不可用',
        needsAdmin: false,
      },
      {
        id: 'scope',
        name: '示波器（RIGOL SCPI）',
        state: 'ready',
        detail: '仅需 TCP 5555 网络连通，不需要管理员',
        needsAdmin: false,
      },
      {
        id: 'firewall',
        name: '入站连接（TFTP / 设备主动连接）',
        state: (system.firewall ?? []).some((profile) => profile.Enabled) ? 'may-block' : 'ready',
        detail: 'Windows 防火墙启用时，TFTP 69 或设备主动连入可能被拦截，需要管理员放行',
        needsAdmin: true,
      },
    ]

    const warnings = []
    if (!system.elevated) {
      warnings.push('DSH 当前以标准用户权限运行：安装驱动、USBPcap 抓包、修改防火墙规则会失败。')
    }
    if (usbpcapInstalled && usbpcapService?.status !== 'Running') {
      warnings.push('USBPcap 驱动未运行：USB 抓包需要管理员安装/启动驱动。')
    }
    if (!udp69.bindable) warnings.push(`UDP 69 无法绑定：${udp69.error}`)

    return {
      generatedAt: Date.now(),
      elevated: !!system.elevated,
      network: {
        primaryIpv4: netInfo.primaryIpv4 ?? '',
        ipv4: netInfo.ipv4 ?? [],
        ipv6: netInfo.ipv6 ?? [],
        gateways: netInfo.gateways ?? [],
        dns: netInfo.dns ?? [],
      },
      serialPorts: ports.map((port) => ({ port: port.port ?? port.name ?? '', label: port.label ?? '' })).slice(0, 24),
      usbDevices,
      services,
      firewall: asArray(system.firewall).map((profile) => ({
        name: String(profile.Name ?? ''),
        enabled: !!profile.Enabled,
        inbound: String(profile.DefaultInboundAction ?? ''),
      })),
      capabilities,
      adminRequired: [
        '安装/更新 USB 驱动（WinUSB、libusbK、USBPcap、厂商驱动）',
        'USB 抓包（USBPcap 需要管理员权限与驱动服务）',
        '修改 Windows 防火墙入站规则（TFTP 69 或设备主动连入）',
      ],
      notes: [
        '标准用户即可：串口、TCP/UDP/SSH、FTP/FTPS、VNC、示波器、ADB（驱动已装好时）。',
        '烧录与逻辑分析仪本身不需要管理员，但探头必须被系统正确识别（WinUSB/libusbK/厂商驱动）。',
        '需要提权的场景请在 DSH 外部用管理员身份启动或以管理员权限完成一次驱动安装，再回到 DSH。',
      ],
      warnings,
    }
  }

  return { diagnose }
}
