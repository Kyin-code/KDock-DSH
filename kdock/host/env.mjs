/**
 * Environment setup page: detect the external toolchain KDock can drive.
 *
 * The desktop app owns a large download/install catalog. Inside DSH we cannot
 * silently download and run installers, so this port keeps the same scan
 * contract (`env_scan` → items / missingRequired / outdated) and reports
 * `autoInstall: false`; installing stays a user action (winget or the official
 * download page linked in each row). `env_install` explains that.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

const CACHE_MS = 5 * 60 * 1000

const TOOLS = [
  {
    id: 'python', name: 'Python 3', desc: '分析器、脚本和 pip 组件的运行环境', url: 'https://www.python.org/downloads/',
    exe: 'python.exe', versionArgs: ['--version'], required: false, sizeMb: 30,
  },
  {
    id: 'git', name: 'Git', desc: '仓库操作、拉取组件源码', url: 'https://git-scm.com/download/win',
    exe: 'git.exe', versionArgs: ['--version'], required: false, sizeMb: 60,
  },
  {
    id: 'node', name: 'Node.js', desc: '前端构建与部分工具链依赖', url: 'https://nodejs.org/',
    exe: 'node.exe', versionArgs: ['--version'], sizeMb: 80,
  },
  {
    id: 'openocd', name: 'OpenOCD', desc: '烧录 / 调试服务，自带 interface/target 配置库', url: 'https://github.com/openocd-org/openocd/releases',
    globs: ['D:/env/openocd/OpenOCD-*/bin/openocd.exe', 'C:/Program Files/OpenOCD/bin/openocd.exe', 'D:/ENV/OpenOCD-*/bin/openocd.exe', 'F:/ENV/OpenOCD-*/bin/openocd.exe'],
    exe: 'openocd.exe', versionArgs: ['--version'], sizeMb: 90,
  },
  {
    id: 'armgcc', name: 'Arm GNU Toolchain', desc: 'arm-none-eabi 编译 / objcopy', url: 'https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads',
    globs: ['C:/Program Files (x86)/Arm GNU Toolchain arm-none-eabi/*/bin/arm-none-eabi-gcc.exe', 'C:/Program Files/Arm GNU Toolchain arm-none-eabi/*/bin/arm-none-eabi-gcc.exe', 'D:/ENV/*/bin/arm-none-eabi-gcc.exe'],
    exe: 'arm-none-eabi-gcc.exe', versionArgs: ['--version'], sizeMb: 200,
  },
  {
    id: 'cmake', name: 'CMake', desc: '工程配置与构建', url: 'https://cmake.org/download/',
    exe: 'cmake.exe', versionArgs: ['--version'], sizeMb: 60,
  },
  {
    id: 'ninja', name: 'Ninja', desc: '快速增量构建', url: 'https://github.com/ninja-build/ninja/releases',
    exe: 'ninja.exe', versionArgs: ['--version'], sizeMb: 5,
  },
  {
    id: 'make', name: 'Make', desc: '传统 Makefile 构建', url: 'https://gnuwin32.sourceforge.net/packages/make.htm',
    exe: 'make.exe', versionArgs: ['--version'], sizeMb: 5,
  },
  {
    id: 'gdb', name: 'GDB', desc: 'MI 调试客户端', url: 'https://sourceware.org/gdb/download/',
    exe: 'gdb.exe', versionArgs: ['--version'], sizeMb: 40,
  },
  {
    id: 'adb', name: 'Android Platform Tools', desc: 'ADB 设备、shell 与文件传输', url: 'https://developer.android.com/studio/releases/platform-tools',
    exe: 'adb.exe', versionArgs: ['version'], sizeMb: 15,
  },
  {
    id: 'sigrok', name: 'sigrok-cli', desc: '逻辑分析仪采集前端', url: 'https://sigrok.org/wiki/Downloads',
    exe: 'sigrok-cli.exe', versionArgs: ['--version'], sizeMb: 30,
  },
  {
    id: 'tshark', name: 'Wireshark / tshark', desc: 'Monitor 页网络抓包', url: 'https://www.wireshark.org/download.html',
    exe: 'tshark.exe', versionArgs: ['--version'], sizeMb: 90,
  },
  {
    id: 'usbpcap', name: 'USBPcap', desc: 'Windows USB 抓包驱动（需管理员）', url: 'https://desowin.org/usbpcap/',
    exe: 'USBPcapCMD.exe', sizeMb: 2,
  },
  {
    id: 'jlink', name: 'J-Link 软件', desc: 'J-Link 烧录 / GDB Server', url: 'https://www.segger.com/downloads/jlink/',
    exe: 'JLink.exe', versionArgs: ['-?'], sizeMb: 120,
  },
  {
    id: 'stm32cli', name: 'STM32CubeProgrammer', desc: 'STM32 官方烧录命令行', url: 'https://www.st.com/en/development-tools/stm32cubeprog.html',
    exe: 'STM32_Programmer_CLI.exe', versionArgs: ['--version'], sizeMb: 300,
  },
  {
    id: 'pyocd', name: 'pyOCD', desc: 'CMSIS-DAP 烧录 / GDB Server', url: 'https://pyocd.io/',
    exe: 'pyocd.exe', versionArgs: ['--version'], sizeMb: 20,
  },
  {
    id: 'esptool', name: 'esptool', desc: 'ESP 系列烧录', url: 'https://docs.espressif.com/projects/esptool/',
    exe: 'esptool.exe', versionArgs: ['version'], sizeMb: 5,
  },
  {
    id: 'ffmpeg', name: 'FFmpeg', desc: '远程屏幕 / 视频流解码', url: 'https://ffmpeg.org/download.html',
    exe: 'ffmpeg.exe', versionArgs: ['-version'], sizeMb: 90,
  },
  {
    id: 'dsview', name: 'DSView', desc: 'DreamSourceLab 逻辑分析仪与解码器', url: 'https://www.dreamsourcelab.com/download/',
    globs: ['D:/ENV/dsview/DSView.exe', 'C:/Program Files/DSView/DSView.exe', 'C:/Program Files (x86)/DSView/DSView.exe'],
    exe: 'DSView.exe', sizeMb: 200,
  },
]

function searchPath(name) {
  const pathEnv = process.env.PATH ?? ''
  for (const root of pathEnv.split(';')) {
    const dir = root.trim()
    if (!dir) continue
    const candidate = join(dir, name)
    if (existsSync(candidate)) return candidate
  }
  return ''
}

async function findGlob(pattern) {
  const normalized = pattern.replaceAll('\\', '/')
  const segments = normalized.split('/')
  let bases = [segments[0] ? `${segments[0]}/` : '']
  for (let index = 1; index < segments.length; index += 1) {
    const segment = segments[index]
    const next = []
    const wildcard = segment.includes('*')
    for (const base of bases) {
      if (!wildcard) {
        const candidate = join(base, segment)
        if (existsSync(candidate)) next.push(candidate)
        continue
      }
      const dir = base || '.'
      try {
        const entries = await readdir(dir, { withFileTypes: true })
        const re = new RegExp(`^${segment.replaceAll('.', '\\.').replaceAll('*', '.*')}$`, 'i')
        for (const entry of entries) {
          if (entry.isDirectory() && re.test(entry.name)) next.push(join(dir, entry.name))
        }
      } catch {
        /* missing base */
      }
    }
    bases = next
    if (bases.length === 0) return ''
  }
  return bases.find((candidate) => existsSync(candidate)) ?? ''
}

function runVersion(exe, args) {
  return new Promise((resolveVersion) => {
    let child
    try {
      child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      resolveVersion('')
      return
    }
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      output += chunk
    })
    child.stderr.on('data', (chunk) => {
      output += chunk
    })
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      resolveVersion(extractVersion(output))
    }, 5000)
    child.on('error', () => {
      clearTimeout(timer)
      resolveVersion('')
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolveVersion(extractVersion(output))
    })
  })
}

function extractVersion(text) {
  const match = /(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?)/.exec(String(text))
  return match ? match[1] : ''
}

export function createEnv({ dataDir, emit }) {
  const envDir = process.env.DSH_KDOCK_ENV?.trim() || join(dataDir, 'env')
  const downloadDir = join(dataDir, 'downloads')
  let cache = { at: 0, value: null }

  async function scanOne(tool, customDir) {
    let path = ''
    if (customDir && tool.exe) {
      const direct = join(customDir, tool.exe)
      if (existsSync(direct)) path = direct
    }
    if (!path) {
      for (const pattern of tool.globs ?? []) {
        path = await findGlob(pattern)
        if (path) break
      }
    }
    if (!path && tool.exe) {
      path = searchPath(tool.exe)
      if (!path) {
        const roots = [customDir, 'C:/Program Files', 'C:/Program Files (x86)', 'D:/env', 'D:/ENV', 'F:/ENV'].filter(Boolean)
        for (const dir of roots) {
          if (existsSync(join(dir, tool.exe))) {
            path = join(dir, tool.exe)
            break
          }
        }
      }
    }
    let version = ''
    if (path && tool.versionArgs) version = await runVersion(path, tool.versionArgs)
    return {
      id: tool.id,
      name: tool.name,
      kind: '工具',
      desc: tool.desc,
      url: tool.url,
      required: !!tool.required,
      minVersion: '',
      sizeMb: tool.sizeMb ?? 0,
      installed: !!path,
      version: version || null,
      outdated: false,
      path: path || null,
      detail: path || '',
      autoInstall: false,
      ...(tool.id === 'usbpcap'
        ? {
            driverReady: false,
            driverState: path ? 'driver-not-verified' : 'not-installed',
            warning: path ? '驱动是否加载需要管理员权限检查' : '',
          }
        : {}),
    }
  }

  return {
    async scan({ force = false, dir = '' } = {}) {
      const customDir = typeof dir === 'string' && dir.trim() ? dir.trim() : ''
      if (!force && !customDir && cache.value && Date.now() - cache.at < CACHE_MS) return cache.value
      const items = await Promise.all(TOOLS.map((tool) => scanOne(tool, customDir)))
      const value = {
        items,
        missingRequired: items.filter((item) => item.required && !item.installed).map((item) => item.id),
        outdated: [],
        downloadDir,
        envDir: customDir || envDir,
      }
      if (!customDir) cache = { at: Date.now(), value }
      emit('env://scan', { total: items.length, installed: items.filter((item) => item.installed).length })
      return value
    },

    install(id) {
      const tool = TOOLS.find((item) => item.id === id)
      if (!tool) throw new Error(`未知组件: ${id}`)
      emit('env://progress', { id, phase: 'manual', pct: 0, text: 'DSH 版本不内置下载器' })
      throw new Error(`${tool.name} 需要在 DSH 外部安装（winget 或官网：${tool.url}），安装后点「重新扫描」`)
    },

    dispose() {
      /* nothing to clean up */
    },
  }
}
