/**
 * External flasher integration for the KDock "Flash" page.
 *
 * KDock never bundles a debug probe stack: it discovers the user's OpenOCD /
 * J-Link / STM32CubeProgrammer / pyOCD / esptool / WCH-Link / AURIX tools,
 * builds the command line in the page, and runs it here. Output is streamed on
 * `flash://log`; the exit code arrives on `flash://done`.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const TOOL_ROOTS = [
  'D:/env/openocd',
  'F:/ENV',
  'D:/ENV',
  'E:/ENV',
  'H:/ENV',
  'G:/ENV',
  'C:/Program Files',
  'C:/Program Files (x86)',
  'D:/tools',
  'C:/xpack-openocd',
]

function whichSync(name) {
  const pathEnv = process.env.PATH ?? ''
  for (const root of pathEnv.split(';')) {
    if (!root) continue
    for (const candidate of [name, `${name}.exe`, `${name}.cmd`, `${name}.bat`]) {
      const full = join(root.trim(), candidate)
      if (existsSync(full)) return full
    }
  }
  return ''
}

async function firstExisting(paths) {
  for (const path of paths) {
    if (path && existsSync(path)) return path
  }
  return ''
}

function runCapture(exe, args, timeout = 8000) {
  return new Promise((resolvePromise) => {
    let child
    try {
      child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      resolvePromise('')
      return
    }
    let out = ''
    child.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      out += chunk.toString('utf8')
    })
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      resolvePromise(out.trim())
    }, timeout)
    child.on('error', () => {
      clearTimeout(timer)
      resolvePromise('')
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolvePromise(out.trim())
    })
  })
}

async function findOpenocd(override) {
  let exe = ''
  let from = ''
  if (override && existsSync(override)) {
    exe = override
    from = 'manual'
  }
  if (!exe) {
    const inPath = whichSync('openocd')
    if (inPath) {
      exe = inPath
      from = 'path'
    }
  }
  if (!exe) {
    for (const root of TOOL_ROOTS) {
      try {
        const entries = await readdir(root, { withFileTypes: true })
        for (const entry of entries) {
          if (!entry.isDirectory() || !/openocd/i.test(entry.name)) continue
          const found = await firstExisting([join(root, entry.name, 'bin', 'openocd.exe')])
          if (found) {
            exe = found
            from = 'auto'
            break
          }
        }
      } catch {
        /* missing root */
      }
      if (exe) break
    }
  }
  if (!exe) return { exe: '', found: false, from: '', version: '', scripts: '' }
  const versionText = await runCapture(exe, ['--version'])
  const version = versionText.split('\n')[0]?.trim() ?? ''
  const scriptsCandidates = [
    join(dirname(exe), '..', 'share', 'openocd', 'scripts'),
    join(dirname(exe), '..', 'scripts'),
    join(dirname(exe), 'scripts'),
  ]
  const scripts = await firstExisting(scriptsCandidates)
  return { exe, found: true, from, version, scripts }
}

async function findTool(names, extraPaths = [], override) {
  let exe = ''
  let from = ''
  if (override && existsSync(override)) {
    exe = override
    from = 'manual'
  }
  if (!exe) {
    for (const name of names) {
      exe = whichSync(name)
      if (exe) {
        from = 'path'
        break
      }
    }
  }
  if (!exe) {
    exe = await firstExisting(extraPaths)
    if (exe) from = 'auto'
  }
  if (!exe) return { exe: '', found: false, from: '', version: '' }
  let version = ''
  for (const args of [['--version'], ['-version'], ['-?']]) {
    const text = await runCapture(exe, args, 5000)
    if (text) {
      version = text.split('\n')[0]?.trim() ?? ''
      break
    }
  }
  return { exe, found: true, from, version }
}

export function createFlash({ emit }) {
  let child = null
  let sequence = 0

  function safeEmit(event, payload) {
    try {
      emit(event, payload)
    } catch {
      /* ignore */
    }
  }

  return {
    async tools(overrides) {
      const override = (key) => {
        const value = overrides?.[key]
        return typeof value === 'string' && value.trim() ? value.trim() : undefined
      }
      const openocd = await findOpenocd(override('openocd'))
      const jlink = await findTool(
        ['JLink', 'JLinkExe', 'JLink.exe'],
        ['C:/Program Files/SEGGER/JLink/JLink.exe', 'C:/Program Files (x86)/SEGGER/JLink/JLink.exe'],
        override('jlink'),
      )
      const stm32cli = await findTool(
        ['STM32_Programmer_CLI'],
        ['C:/Program Files/STMicroelectronics/STM32Cube/STM32CubeProgrammer/bin/STM32_Programmer_CLI.exe'],
        override('stm32cli'),
      )
      const pyocd = await findTool(['pyocd'], [], override('pyocd'))
      const esptool = await findTool(['esptool', 'esptool.py', 'esptool.exe'], [], override('esptool'))
      const wchlink = await findTool(['wch-link', 'wlink', 'WCH-LinkUtility'], [], override('wchlink'))
      const aurix = await findTool(['AURIXFlasher', 'AURIXFlasher.exe'], [], override('aurix'))
      return {
        openocd: { ...openocd, scripts: openocd.scripts },
        jlink,
        stm32cli,
        pyocd,
        esptool,
        wchlink,
        aurix,
      }
    },

    async scripts(kind, scriptsDir) {
      const toolKind = String(kind ?? 'all').toLowerCase()
      let root = String(scriptsDir ?? '').trim()
      if (!root && (toolKind === 'openocd' || toolKind === 'all' || toolKind === 'target' || toolKind === 'board' || toolKind === 'interface')) {
        const openocd = await findOpenocd()
        root = openocd.scripts
      }
      if (!root || !existsSync(root)) return []
      const groups =
        toolKind === 'target' || toolKind === 'board' || toolKind === 'interface'
          ? [toolKind]
          : ['interface', 'target', 'board']
      const rows = []
      for (const group of groups) {
        const dir = join(root, group)
        let entries = []
        try {
          entries = await readdir(dir, { withFileTypes: true })
        } catch {
          continue
        }
        for (const entry of entries) {
          if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.cfg')) continue
          const fullPath = join(dir, entry.name)
          let desc = ''
          try {
            const text = await readFile(fullPath, 'utf8')
            const comment = text
              .split(/\r?\n/)
              .map((line) => line.trim())
              .find((line) => line.startsWith('#') && line.replace(/^#+\s*/, '').length > 2)
            desc = comment ? comment.replace(/^#+\s*/, '').slice(0, 120) : ''
          } catch {
            /* unreadable file */
          }
          rows.push({ name: entry.name.replace(/\.cfg$/i, ''), desc, group, path: fullPath })
        }
      }
      rows.sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name))
      return rows
    },

    run(exe, args) {
      const command = String(exe ?? '').trim()
      if (!command) throw new Error('没有选择烧录工具')
      this.stop()
      const runId = ++sequence
      safeEmit('flash://log', `> ${command} ${(args ?? []).join(' ')}\n`)
      const process = spawn(command, Array.isArray(args) ? args.map(String) : [], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      child = process
      const pipe = (stream) => {
        stream.setEncoding('utf8')
        stream.on('data', (chunk) => {
          if (runId === sequence) safeEmit('flash://log', chunk)
        })
      }
      pipe(process.stdout)
      pipe(process.stderr)
      process.on('error', (error) => {
        if (runId === sequence) {
          safeEmit('flash://log', `启动失败: ${error.message}\n`)
          safeEmit('flash://done', -1)
        }
      })
      process.on('close', (code) => {
        if (runId === sequence) {
          child = null
          safeEmit('flash://done', code ?? -1)
        }
      })
      return null
    },

    stop() {
      if (!child) return null
      sequence += 1
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      child = null
      safeEmit('flash://done', -1)
      return null
    },

    async jlinkDevices(path, exe) {
      const explicit = String(path ?? '').trim()
      if (!explicit) {
        const jlink = await findTool(['JLink', 'JLinkExe'], [
          'C:/Program Files/SEGGER/JLink/JLink.exe',
        ])
        if (!jlink.found) return { source: 'none', path: '', count: 0, devices: [] }
      }
      // J-Link's device database is only exposed by the vendor utility; the
      // page falls back to OpenOCD target files when this returns empty.
      return { source: 'none', path: explicit, count: 0, devices: [] }
    },

    async pyocdTargets(exe) {
      const pyocd = exe
        ? { exe, found: existsSync(String(exe)) }
        : await findTool(['pyocd'])
      if (!pyocd.found) return []
      const text = await runCapture(pyocd.exe, ['list', '--targets', '--no-header'], 20_000)
      const rows = []
      for (const line of text.split('\n')) {
        const parts = line.trim().split(/\s+/)
        if (parts.length < 2) continue
        if (/^name$/i.test(parts[0])) continue
        rows.push({ name: parts[0], vendor: parts[1] })
      }
      return rows
    },

    dispose() {
      this.stop()
    },
  }
}
