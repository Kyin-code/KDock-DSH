/**
 * Tauri-compatible command table for the embedded KDock application.
 *
 * Every command the web front end invokes through `__TAURI_INTERNALS__.invoke`
 * arrives here. Commands that map to real capabilities are implemented against
 * Node (links, files, dialogs, ADB / OpenSSH); desktop-only capabilities that
 * have no meaning inside DSH answer with a readable, non-fatal result.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { homedir, networkInterfaces, platform, arch, release, tmpdir, hostname } from 'node:os'
import { fileURLToPath } from 'node:url'
import { asciiColumn, hexToBytes } from './link.mjs'
import { describeFirmware, parseFirmware } from './firmware.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const FILE_DIALOG = join(HERE, 'file-dialog.ps1')
const POWERSHELL = process.env.SystemRoot
  ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : 'powershell.exe'

const APP_VERSION = '0.3.69'

export function createCommands({ links, prefs, adb, tftp, ftp, ota, deviceFiles, scope, flash, gdb, runtime, capture, logic, env, screen, net, sysinfo, emit, dataDir }) {
  /** @type {Map<number, {host: string, port: number, label: string}>} */
  const tftpSessions = new Map()
  let netfsSequence = 1
  /** @type {Map<string, (args: any) => any>} */
  const table = new Map()
  const def = (command, handler) => table.set(command, handler)
  const defAll = (commands, handler) => commands.forEach((command) => def(command, handler))

  const saveDir = () => join(homedir(), 'Downloads')

  async function readJson(file, fallback) {
    try {
      return JSON.parse(await readFile(file, 'utf8'))
    } catch {
      return fallback
    }
  }

  async function writeJson(file, value) {
    await mkdir(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
    await rename(tmp, file)
  }

  function run(command, args, { timeout = 20_000, input } = {}) {
    return new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        stdout += chunk
      })
      child.stderr.on('data', (chunk) => {
        stderr += chunk
      })
      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
        rejectPromise(new Error(`${command} 超时（${timeout} ms）`))
      }, timeout)
      child.on('error', (error) => {
        clearTimeout(timer)
        rejectPromise(error)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        resolvePromise({ code, stdout, stderr })
      })
      if (input !== undefined) child.stdin.end(input)
      else child.stdin.end()
    })
  }

  async function nativeDialog(args) {
    const options = args?.options ?? {}
    const mode = String(args?.mode ?? 'open')
    const filters = Array.isArray(options.filters) ? options.filters : []
    const filter = filters
      .map((row) => `${row?.name ?? 'Files'}|${(row?.extensions ?? []).map((ext) => `*.${ext}`).join(';')}`)
      .join('|')
    const result = await run(
      POWERSHELL,
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        FILE_DIALOG,
        '-Mode',
        mode === 'save' ? 'save' : 'open',
        '-Title',
        String(options.title ?? 'KDock'),
        '-Filter',
        filter || 'All files|*.*',
        '-DefaultPath',
        String(options.defaultPath ?? ''),
        '-Directory',
        options.directory ? '1' : '0',
        '-Multiple',
        options.multiple ? '1' : '0',
      ],
      { timeout: 120_000 },
    )
    try {
      const parsed = JSON.parse(result.stdout.trim() || '{}')
      if (parsed.error) throw new Error(parsed.error)
      if (Array.isArray(parsed.paths)) return parsed.paths
      return parsed.path ?? null
    } catch (error) {
      throw new Error(`文件选择失败: ${error.message}`)
    }
  }

  // ---------------------------------------------------------------- bridge meta
  def('dsh_ping', () => ({ ok: true, app: 'kdock', dataDir }))

  // ---------------------------------------------------------------- windows / app
  defAll(
    ['plugin:window|inner_size', 'plugin:window|outer_size', 'plugin:webview|size'],
    () => ({ width: 1280, height: 800 }),
  )
  defAll(['plugin:window|inner_position', 'plugin:window|outer_position', 'plugin:webview|position'], () => ({ x: 0, y: 0 }))
  def('plugin:window|theme', () => 'dark')
  defAll(
    [
      'plugin:window|is_maximized',
      'plugin:window|is_minimized',
      'plugin:window|is_fullscreen',
      'plugin:window|is_decorated',
      'plugin:window|is_always_on_top',
      'plugin:window|is_enabled',
      'plugin:window|is_closable',
      'plugin:window|is_minimizable',
      'plugin:window|is_maximizable',
    ],
    () => false,
  )
  defAll(['plugin:window|is_focused', 'plugin:window|is_visible', 'plugin:window|is_resizable'], () => true)
  def('plugin:window|title', () => 'KDock')
  def('plugin:window|scale_factor', () => 1)
  def('plugin:window|cursor_position', () => ({ x: 0, y: 0 }))
  def('plugin:window|current_monitor', () => null)
  def('plugin:window|primary_monitor', () => null)
  def('plugin:window|available_monitors', () => [])
  def('plugin:window|monitor_from_point', () => null)
  defAll(
    [
      'plugin:window|show',
      'plugin:window|hide',
      'plugin:window|minimize',
      'plugin:window|maximize',
      'plugin:window|unmaximize',
      'plugin:window|set_focus',
      'plugin:window|set_always_on_top',
      'plugin:window|set_decorations',
      'plugin:window|set_resizable',
      'plugin:window|set_size',
      'plugin:window|set_position',
      'plugin:window|set_title',
      'plugin:window|start_dragging',
      'plugin:window|start_resize_dragging',
      'plugin:window|set_ignore_cursor_events',
      'plugin:window|close',
      'plugin:window|destroy',
      'plugin:webview|show',
      'plugin:webview|hide',
      'plugin:webview|set_focus',
      'plugin:webview|set_size',
      'plugin:webview|set_position',
      'plugin:webview|close',
    ],
    () => null,
  )
  def('plugin:window|url', () => '/kdock/')
  def('plugin:window|get_all_windows', () => [{ label: 'main' }])
  def('plugin:webview|get_all_webviews', () => [{ label: 'main', windowLabel: 'main' }])
  def('plugin:app|version', () => APP_VERSION)
  def('plugin:app|name', () => 'KDock')
  def('plugin:app|tauri_version', () => '2.9.0')
  defAll(['plugin:app|show', 'plugin:app|hide'], () => null)
  def('plugin:os|platform', () => 'windows')
  def('plugin:os|arch', () => 'x86_64')
  def('plugin:os|version', () => release())
  def('plugin:os|locale', () => 'zh-CN')
  def('plugin:os|hostname', () => hostname())
  defAll(['plugin:resources|close'], () => null)

  def('plugin:path|resolve', (args) => {
    const base = args?.baseDirectory
    const relative = String(args?.path ?? '')
    const roots = {
      AppData: join(dataDir, '..'),
      AppConfig: dataDir,
      AppLocalData: join(dataDir, 'local'),
      AppCache: join(dataDir, 'cache'),
      AppLog: join(dataDir, 'logs'),
      Data: dataDir,
      Document: join(homedir(), 'Documents'),
      Desktop: join(homedir(), 'Desktop'),
      Download: join(homedir(), 'Downloads'),
      Home: homedir(),
      Temp: tmpdir(),
      Picture: join(homedir(), 'Pictures'),
      Video: join(homedir(), 'Videos'),
      Audio: join(homedir(), 'Music'),
    }
    const root = roots[base] ?? homedir()
    return resolve(root, relative)
  })
  def('plugin:path|join', (args) => join(...(args?.paths ?? [])))
  def('plugin:path|normalize', (args) => resolve(String(args?.path ?? '')))
  def('plugin:path|dirname', (args) => dirname(String(args?.path ?? '')))
  def('plugin:path|basename', (args) => basename(String(args?.path ?? '')))
  def('plugin:path|extname', (args) => extname(String(args?.path ?? '')))

  // ---------------------------------------------------------------- dialogs / fs plugin
  def('plugin:dialog|open', (args) => nativeDialog({ ...args, mode: 'open' }))
  def('plugin:dialog|save', (args) => nativeDialog({ ...args, mode: 'save' }))
  def('plugin:dialog|message', (args) => args?.message ?? null)
  def('plugin:dialog|ask', () => true)
  def('plugin:dialog|confirm', () => true)

  def('plugin:fs|read_text_file', async (args) => readFile(String(args?.path), 'utf8'))
  def('plugin:fs|read_file', async (args) => {
    const bytes = await readFile(String(args?.path))
    return Array.from(bytes)
  })
  def('plugin:fs|write_text_file', async (args) => {
    const file = String(args?.path)
    const data = args?.data
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, typeof data === 'string' ? data : Buffer.from(data ?? []))
    return null
  })
  def('plugin:fs|write_file', async (args) => {
    const file = String(args?.path)
    const data = args?.data
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, typeof data === 'string' ? data : Buffer.from(data?.data ?? data ?? []))
    return null
  })
  def('plugin:fs|exists', async (args) => existsSync(String(args?.path)))
  def('plugin:fs|stat', async (args) => {
    const info = await stat(String(args?.path))
    return {
      isFile: info.isFile(),
      isDirectory: info.isDirectory(),
      isSymlink: info.isSymbolicLink(),
      size: info.size,
      mtime: info.mtimeMs,
      atime: info.atimeMs,
      birthtime: info.birthtimeMs,
      readonly: false,
    }
  })
  def('plugin:fs|lstat', (args) => table.get('plugin:fs|stat')(args))
  def('plugin:fs|read_dir', async (args) => {
    const dir = String(args?.path)
    const rows = await readdir(dir, { withFileTypes: true })
    return rows.map((row) => ({
      name: row.name,
      path: join(dir, row.name),
      isFile: row.isFile(),
      isDirectory: row.isDirectory(),
      isSymlink: row.isSymbolicLink(),
    }))
  })
  def('plugin:fs|mkdir', async (args) => {
    await mkdir(String(args?.path), { recursive: Boolean(args?.recursive) })
    return null
  })
  def('plugin:fs|remove', async (args) => {
    await rm(String(args?.path), { recursive: Boolean(args?.recursive), force: false })
    return null
  })
  def('plugin:fs|rename', async (args) => {
    await rename(String(args?.oldPath), String(args?.newPath))
    return null
  })
  def('plugin:fs|copy_file', async (args) => {
    await copyFile(String(args?.source), String(args?.destination))
    return null
  })
  def('plugin:fs|size', async (args) => (await stat(String(args?.path))).size)
  def('plugin:fs|chmod', async (args) => {
    await chmod(String(args?.path), Number(args?.mode) || 0o644)
    return null
  })

  // ---------------------------------------------------------------- links
  const slotOf = (args) => args?.slotId ?? args?.slot_id
  def('list_ports', () => links.listPorts())
  def('open_transport', (args) => links.open(slotOf(args), args.endpoint))
  def('close_transport', (args) => links.close(slotOf(args)))
  def('write_data', (args) =>
    links.write(slotOf(args), args.payload, args.mode, args.lineEnding ?? args.line_ending, args.raw),
  )
  def('set_serial_signals', (args) => links.signals(slotOf(args), args.dtr, args.rts))
  def('get_log', (args) => links.log(slotOf(args)))
  def('clear_log', (args) => links.clearLog(slotOf(args)))
  def('get_stats', (args) => links.stats(slotOf(args)))
  def('save_session', (args) => links.saveSession(slotOf(args), args.path))
  def('load_session', (args) => links.loadSession(slotOf(args), args.path))
  def('export_csv', (args) => links.exportCsv(slotOf(args), args.path))
  def('sync_session_archive', (args) =>
    links.saveSession(slotOf(args), join(String(args.dir), `${String(args.fileStem ?? args.file_stem ?? 'session')}.jsonl`)),
  )
  def('main_slot_ensure', (args) => links.ensure(slotOf(args)))
  def('main_slot_activate', (args) => links.activate(slotOf(args)))
  def('main_slot_remove', (args) => links.remove(slotOf(args)))
  def('main_slots_list', () => links.list())
  def('poll_timeout_ms', () => links.pollTimeout())
  def('get_rx_framing', (args) => links.framing(slotOf(args)))
  def('set_rx_framing', (args) => links.setFraming(slotOf(args), args.mode, args.gapMs ?? args.gap_ms))
  def('set_ascii_mode', (args) => links.setAscii(slotOf(args), args.enabled))
  def('set_auto_reconnect', () => null)
  def('replay_plan', (args) => {
    const log = links.log(slotOf(args))
    const speed = Number(args.speed) > 0 ? Number(args.speed) : 1
    const gaps = []
    for (let index = 1; index < log.length; index += 1) {
      gaps.push(Math.max(0, Math.round(Math.max(0, log[index].ts_ms - log[index - 1].ts_ms) / speed)))
    }
    return gaps
  })

  // ---------------------------------------------------------------- preferences / storage
  def('ui_prefs_get', () => prefs.get())
  def('ui_prefs_set', (args) => prefs.set(args.prefs))
  def('default_save_dir', async () => {
    const value = await prefs.get()
    const configured = typeof value.outputDir === 'string' ? value.outputDir.trim() : ''
    return configured || saveDir()
  })
  def('ensure_dir', async (args) => {
    const path = String(args.path ?? '').trim()
    if (!path) throw new Error('目录路径不能为空')
    await mkdir(path, { recursive: true })
    return path
  })
  def('read_connection_names', async (args) => {
    const dir = String(args.dir ?? '').trim()
    if (!dir) return {}
    return readJson(join(dir, 'connection-names.json'), {})
  })
  def('write_connection_names', async (args) => {
    const dir = String(args.dir ?? '').trim()
    if (!dir) throw new Error('目录路径不能为空')
    await writeJson(join(dir, 'connection-names.json'), args.data ?? {})
    return 'ok'
  })
  def('command_table_get', async () => readJson(join(dataDir, 'command-table.json'), {}))
  def('command_table_save', async (args) => {
    await writeJson(join(dataDir, 'command-table.json'), args.table ?? {})
    return null
  })
  def('cache_items', async () => [])
  def('cache_delete', async () => 0)
  def('app_restart', () => null)

  // ---------------------------------------------------------------- files
  def('file_read_text', async (args) => {
    const path = String(args.path)
    const cap = Number(args.maxBytes ?? args.max_bytes) || 16 * 1024 * 1024
    const info = await stat(path)
    if (!info.isFile()) throw new Error('这不是一个文件')
    if (info.size > cap) throw new Error(`文件太大（${(info.size / 1048576).toFixed(1)} MB）`)
    const bytes = await readFile(path)
    let text
    let utf8 = true
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      text = bytes.toString('utf8')
      utf8 = false
    }
    const eol = text.includes('\r\n') ? 'CRLF' : text.includes('\n') ? 'LF' : '—'
    return { text, bytes: bytes.length, utf8, eol }
  })
  def('file_read_bytes', async (args) => {
    const bytes = await readFile(String(args.path))
    return { bytes: bytes.toString('base64'), size: bytes.length }
  })
  def('file_write_text', async (args) => {
    const path = String(args.path)
    const content = String(args.content ?? '')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content, 'utf8')
    return { bytes: Buffer.byteLength(content) }
  })
  def('file_size', async (args) => (await stat(String(args.path))).size)
  def('file_digest', async (args) => digest(String(args.path), Number(args.offset) || 0, Number(args.length) || 0))
  def('write_temp_file', async (args) => {
    const safe = String(args.name ?? '')
      .replace(/[^A-Za-z0-9._-]/g, '')
      .slice(0, 120)
    const path = join(tmpdir(), safe || 'kdock.tmp')
    await writeFile(path, String(args.content ?? ''), 'utf8')
    return path
  })
  def('open_folder', async (args) => {
    const path = String(args.path ?? '')
    if (path && existsSync(path)) {
      spawn('explorer.exe', [path], { windowsHide: true, detached: true, stdio: 'ignore' }).unref()
    }
    return null
  })
  def('resolve_existing_dir', async (args) => {
    const path = String(args.path ?? '').trim()
    if (!path) throw new Error('目录路径不能为空')
    await mkdir(path, { recursive: true })
    return path
  })
  def('bg_load_image', async (args) => {
    const path = String(args.path ?? '').trim()
    if (!path) throw new Error('图片路径不能为空')
    const ext = extname(path).toLowerCase()
    const mimeMap = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.bmp': 'image/bmp',
      '.avif': 'image/avif',
    }
    const mime = mimeMap[ext]
    if (!mime) throw new Error(`不支持的图片格式: ${ext || '(无扩展名)'}`)
    const info = await stat(path)
    if (info.size > 24 * 1024 * 1024) throw new Error('图片过大（上限 24 MB）')
    const bytes = await readFile(path)
    return { path, name: basename(path), mime, b64: bytes.toString('base64') }
  })
  def('bg_list_images', async (args) => {
    const dir = String(args.dir ?? '').trim()
    if (!dir) return []
    const entries = await readdir(dir, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isFile() && /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(entry.name))
      .map((entry) => join(dir, entry.name))
      .sort()
  })
  def('local_run', async (args) => {
    const timeout = Number(args.timeoutMs ?? args.timeout_ms) || 20_000
    const result = await run(process.env.ComSpec || 'cmd.exe', ['/D', '/S', '/C', String(args.cmd ?? '')], { timeout })
    return { code: result.code, stdout: result.stdout, stderr: result.stderr }
  })

  // ---------------------------------------------------------------- system probes
  def('env_scan', (args) => env.scan({ force: args.force, dir: args.dir }))
  def('env_install', (args) => env.install(args.id))
  def('runtime_analyzer_status', () => runtime.status())
  def('runtime_prepare', () => runtime.prepare())
  def('runtime_analyze', (args) =>
    runtime.analyze({
      root: args.root,
      filepath: args.filepath,
      scope: args.scope,
      blobBase: args.blobBase ?? args.blob_base,
      blobArch: args.blobArch ?? args.blob_arch,
      blobEntry: args.blobEntry ?? args.blob_entry,
      vectorBase: args.vectorBase ?? args.vector_base,
    }),
  )
  def('runtime_stop', () => runtime.stop())
  def('workspace_git', async (args) => {
    const path = String(args.path ?? '')
    if (!existsSync(path)) return { repo: false, error: '目录不存在' }
    const git = async (...gitArgs) => {
      try {
        const result = await run('git', ['-C', path, ...gitArgs], { timeout: 8000 })
        return result.code === 0 ? result.stdout.trim() : null
      } catch {
        return null
      }
    }
    const branch = await git('rev-parse', '--abbrev-ref', 'HEAD')
    if (branch === null) return { repo: false, path }
    const head = (await git('log', '-1', '--pretty=%h %s')) ?? ''
    const status = (await git('status', '--porcelain')) ?? ''
    let staged = 0
    let modified = 0
    let untracked = 0
    for (const line of status.split('\n')) {
      if (!line) continue
      const x = line[0] ?? ' '
      const y = line[1] ?? ' '
      if (x === '?' && y === '?') {
        untracked += 1
        continue
      }
      if (x !== ' ') staged += 1
      if (y !== ' ') modified += 1
    }
    return { repo: true, path, branch, head, staged, modified, untracked, dirty: staged + modified + untracked }
  })
  def('cmsis_probe_detail', () => null)
  def('set_close_to_tray', () => null)
  def('extra_open', (args) => links.extraOpen(args.endpoint))
  def('extra_write', (args) =>
    links.extraWrite(args.id, args.payload, args.mode, args.lineEnding ?? args.line_ending, args.raw),
  )
  def('extra_close', (args) => links.extraClose(args.id))
  def('extra_list', () => links.extraList())
  def('plugin:autostart|is_enabled', () => false)
  defAll(['plugin:autostart|enable', 'plugin:autostart|disable'], () => null)
  def('net_interfaces', () => {
    const interfaces = networkInterfaces()
    return Object.entries(interfaces)
      .filter(([, addresses]) => Array.isArray(addresses))
      .map(([name, addresses]) => ({
        name,
        ips: (addresses ?? [])
          .filter((address) => address.family === 'IPv4' || address.family === 4)
          .map((address) => address.address),
        mac: (addresses ?? [])[0]?.mac ?? '',
      }))
      .filter((row) => row.ips.length > 0)
  })
  def('usb_diag', () => ({ ok: true, note: 'DSH 桥接：USB 诊断在 Windows PowerShell 之外运行' }))
  def('usb_diag_elevated', () => ({ ok: false, note: '不支持提权诊断' }))
  def('usbpcap_info', () => capture.usbpcapInfo())
  def('usbpcap_start', (args) => capture.startUsbpcap(args.device, args.devices))
  def('usbpcap_stop', () => capture.stopUsbpcap())
  def('tshark_info', () => capture.tsharkInfo())
  def('tshark_start', (args) => capture.startTshark(args.iface))
  def('tshark_stop', () => capture.stopTshark())
  def('netip_status', () => net.status())
  def('netip_settings', (args) =>
    net.settings({ retryCount: args.retryCount ?? args.retry_count, debounceMs: args.debounceMs ?? args.debounce_ms }),
  )
  def('netip_refresh', () => net.refresh())
  def('net_info', () => net.info())
  def('system_diagnose', () => sysinfo.diagnose())
  def('logic_devices', () => logic.devices())
  def('dsview_decoders', () => [])
  def('dsview_decode', () => {
    throw new Error('DSView 解码器未安装')
  })
  def('logic_capture', (args) => logic.capture(args))
  def('capture_list', () => [])
  def('capture_start', () => null)
  def('capture_stop', () => null)
  def('scope_open', (args) => scope.connect(args.host, args.port))
  def('scope_close', () => scope.close())
  def('scope_cmd', (args) => scope.raw(args.cmd))
  def('scope_info', () => (scope.state().connected ? scope.info() : { connected: false }))
  def('scope_measure', (args) => scope.measure(args.channel, args.items))
  def('scope_waveform', (args) => scope.wave(args.channel, args.points, args.mode))
  def('scope_wave', () => scope.wave(1, 1200, 'NORM'))
  def('scope_screenshot', (args) => scope.screenshot(args.path))
  def('scope_save_png', (args) => scope.savePng(args.path, args.dataUrl ?? args.data_url))
  def('scope_control', (args) => scope.control(args.args ?? args.payload ?? args))

  // ---------------------------------------------------------------- upgrade / flash / adb
  def('upgrade_state', () => ota.state())
  def('upgrade_delete_firmwares', () => null)
  def('fw_info_local', async (args) => {
    if (Array.isArray(args.data) && args.data.length > 0) {
      return parseFirmware(Buffer.from(args.data), String(args.name ?? 'firmware.fw'))
    }
    const path = String(args.path ?? '')
    if (!path) throw new Error('请选择 .fw 文件')
    return describeFirmware(path)
  })
  def('server_fw_list', () => [])
  def('fw_info_server', () => {
    throw new Error('固件服务器未配置')
  })
  def('start_upgrade', async (args) => {
    let data
    if (Array.isArray(args.data) && args.data.length > 0) data = Buffer.from(args.data)
    else if (args.path) data = await readFile(String(args.path))
    else throw new Error('没有固件内容：请选择 .fw 文件')
    const name = String(args.name ?? args.path ?? 'firmware.fw')
    parseFirmware(data, name)
    const result = await ota.start({ name, data, slot: Number(slotOf(args)) || 1 })
    emit('upgrade://cleanup', { name, ok: true })
    return result
  })
  def('upgrade_stop', () => ota.cancel())
  def('tftp_server_start', (args) =>
    tftp.startServer({
      root: String(args.root ?? dataDir),
      port: Number(args.port) || 69,
      allowWrite: args.allow_write ?? args.allowWrite,
    }),
  )
  def('tftp_server_stop', () => tftp.stopServer())
  def('tftp_server_state', () => tftp.state())

  // ---------------------------------------------------------------- network file sessions
  def('netfs_open', (args) => {
    const protocol = String(args.proto ?? 'ftp').toLowerCase()
    const host = String(args.host ?? '').trim()
    if (!host) throw new Error('要填服务器地址')
    if (protocol === 'tftp') {
      const port = Number(args.port) || 69
      const id = netfsSequence++
      const label = `TFTP ${host}:${port}`
      tftpSessions.set(id, { host, port, label })
      return { id, label, note: 'TFTP 没有目录列表：直接填路径取 / 送文件' }
    }
    return ftp.open({ ...args, protocol })
  })
  def('netfs_close', async (args) => {
    const id = Number(args.id)
    if (tftpSessions.delete(id)) return null
    return ftp.close(id)
  })
  def('netfs_sessions', () => [
    ...[...tftpSessions.entries()].map(([id, session]) => ({ id, label: session.label })),
    ...ftp.sessions(),
  ])
  def('netfs_list', (args) => {
    const id = Number(args.id)
    if (tftpSessions.has(id)) throw new Error('TFTP 没有目录列表；直接填路径取 / 送文件')
    return ftp.list(id, args.path)
  })
  def('netfs_stat', (args) => {
    const id = Number(args.id)
    if (tftpSessions.has(id)) return { size: null }
    return ftp.stat(id, args.path)
  })
  def('netfs_get', async (args) => {
    const id = Number(args.id)
    const saveTo = String(args.saveTo ?? args.save_to ?? '')
    if (!saveTo) throw new Error('下载路径不能为空')
    const tftpHost = args.tftpHost ?? args.tftp_host
    const tftpPort = args.tftpPort ?? args.tftp_port
    const explicit = tftpHost ? { host: String(tftpHost), port: Number(tftpPort) || 69 } : null
    const session = explicit ?? tftpSessions.get(id)
    if (session) {
      const data = await tftp.get(session.host, session.port, String(args.path))
      await mkdir(dirname(saveTo), { recursive: true })
      await writeFile(saveTo, data)
      emit('netfs://progress', { id, path: String(args.path), bytes: data.length })
      return { bytes: data.length, path: saveTo, crc32: crc32(data) }
    }
    const result = await ftp.get(id, String(args.path), saveTo)
    const saved = await readFile(saveTo)
    return { ...result, crc32: crc32(saved) }
  })
  def('netfs_put', async (args) => {
    const id = Number(args.id)
    const data = Array.isArray(args.data) ? Buffer.from(args.data) : Buffer.from(String(args.data ?? ''), 'utf8')
    const tftpHost = args.tftpHost ?? args.tftp_host
    const tftpPort = args.tftpPort ?? args.tftp_port
    const explicit = tftpHost ? { host: String(tftpHost), port: Number(tftpPort) || 69 } : null
    const session = explicit ?? tftpSessions.get(id)
    if (session) {
      const result = await tftp.put(session.host, session.port, String(args.path), data)
      emit('netfs://progress', { id, path: String(args.path), bytes: data.length })
      return { bytes: result.bytes, crc32: crc32(data) }
    }
    const result = await ftp.put(id, String(args.path), data)
    return { ...result, crc32: crc32(data) }
  })
  def('netfs_mkdir', (args) => {
    const id = Number(args.id)
    if (tftpSessions.has(id)) throw new Error('TFTP 不支持建目录')
    return ftp.mkdir(id, args.path)
  })
  def('netfs_delete', (args) => {
    const id = Number(args.id)
    if (tftpSessions.has(id)) throw new Error('TFTP 不支持删除')
    return ftp.remove(id, args.path, args.isDir ?? args.is_dir)
  })
  def('netfs_rename', (args) => {
    const id = Number(args.id)
    if (tftpSessions.has(id)) throw new Error('TFTP 不支持改名')
    return ftp.rename(id, args.from, args.to)
  })
  def('device_list', (args) => deviceFiles.list(args.path, slotOf(args)))
  def('device_pull', (args) => deviceFiles.pull(args.path, args.saveTo ?? args.save_to, slotOf(args)))
  def('device_upload', async (args) => {
    let data
    if (Array.isArray(args.data) && args.data.length > 0) data = Buffer.from(args.data)
    else if (args.local) data = await readFile(String(args.local))
    else throw new Error('本地文件是空的')
    return deviceFiles.upload(args.path, data, slotOf(args))
  })
  def('flash_tools', (args) => flash.tools(args.overrides))
  def('flash_scripts', (args) => flash.scripts(args.kind, args.scriptsDir ?? args.scripts_dir))
  def('flash_run', (args) => flash.run(args.exe, args.args))
  def('flash_stop', () => flash.stop())
  def('flash_jlink_devices', (args) => flash.jlinkDevices(args.path, args.exe))
  def('pyocd_targets', (args) => flash.pyocdTargets(args.exe))
  def('flash_cfg_text', async (args) => {
    const path = String(args.path ?? '')
    if (!/\.cfg$/i.test(path)) throw new Error('只接受 .cfg 文件')
    return readFile(path, 'utf8')
  })
  def('adb_status', () => adb.status())
  def('adb_devices', () => adb.devices())
  def('adb_mdns', () => adb.mdns())
  def('adb_connect', (args) => adb.connect(String(args.host ?? ''), Number(args.port) || undefined))
  def('adb_pair', (args) => adb.pair(String(args.host ?? ''), args.port, args.code))
  def('adb_disconnect', (args) => adb.disconnect(String(args.host ?? ''), Number(args.port) || undefined))
  def('adb_shell', (args) => adb.shell(args.serial, args.cmd, Number(args.timeoutMs ?? args.timeout_ms) || 20_000))
  def('adb_push', (args) => adb.push(args.serial, args.local, args.remote))
  def('adb_pull', (args) => adb.pull(args.serial, args.remote, args.saveTo ?? args.save_to))
  def('adb_install', (args) => adb.install(args.serial, args.apk, args.reinstall))
  def('adb_uninstall', (args) => adb.uninstall(args.serial, args.pkg))
  def('adb_packages', (args) => adb.packages(args.serial, args.filter))
  def('adb_screenshot', (args) => adb.screenshot(args.serial, args.saveTo ?? args.save_to))
  def('adb_mirror_start', (args) =>
    adb.mirrorStart(args.serial, args.fps, args.quality, args.scale),
  )
  def('adb_mirror_stop', () => adb.mirrorStop())
  def(
    'adb_input',
    (args) => adb.input(args.serial, args.kind, args.a, args.b, args.c, args.d, args.text, args.duration),
  )
  def('adb_scrcpy_run', (args) => adb.scrcpyRun(args.serial, args.args))
  def('adb_scrcpy_stop', () => adb.scrcpyStop())
  def('adb_scrcpy_state', () => adb.scrcpyState())

  // ---------------------------------------------------------------- env setup
  // env_scan / env_install are registered with the system probes above.

  // ---------------------------------------------------------------- browser / remote screen
  defAll(['kb_pages'], () => [])
  defAll(['kb_current_url', 'kb_url', 'kb_source', 'kb_read_dom', 'kb_snapshot', 'kb_network'], () => '')
  def('browser_open_external', async (args) => {
    const url = String(args.path ?? args.url ?? '').trim()
    if (!/^https?:\/\//i.test(url)) throw new Error('只接受 http(s) 地址')
    spawn(process.env.ComSpec || 'cmd.exe', ['/D', '/S', '/C', 'start', '', url], {
      windowsHide: true,
      detached: true,
      stdio: 'ignore',
    }).unref()
    return null
  })
  defAll(
    [
      'kb_show',
      'kb_bounds',
      'kb_hide',
      'kb_hide_all',
      'kb_reload',
      'kb_open',
      'kb_navigate',
      'kb_back',
      'kb_page_new',
      'kb_page_activate',
      'kb_page_close',
      'kb_click',
      'kb_fill',
      'kb_wait_for',
      'kb_assert',
    ],
    () => {
      throw new Error('内置浏览器页面在 DSH 版本中由 DSH 自身承载')
    },
  )
  def('rs_open', (args) => screen.open(args))
  def('rs_stop', (args) => screen.stop(args.id))
  def('rs_stop_all', () => screen.stopAll())
  def('rs_list', () => screen.list())
  def('rs_pointer', (args) => screen.pointer(args.id, args.x, args.y, args.mask))
  def('rs_key', (args) => screen.key(args.id, args.keysym, args.down))
  def('rs_snapshot', (args) => screen.snapshot(args.id, args.saveTo ?? args.save_to))
  def('rs_ffmpeg', () => screen.ffmpeg())
  def('debug_gdb_start', (args) => gdb.startGdb(args.path, args.args, args.cwd))
  def('debug_gdb_stop', () => gdb.stopGdb())
  def('debug_gdb_cmd', (args) => gdb.gdbCommand(args.line))
  def('debug_server_start', (args) => gdb.startServer(args.program, args.args, args.cwd))
  def('debug_server_stop', () => gdb.stopServer())
  def('debug_status', () => gdb.status())

  // ---------------------------------------------------------------- agent / mcp / skills
  def('agent_config_get', () => ({
    activeId: null,
    providers: [],
    secrets: [],
    secretScheme: 'plain',
    workspace: dataDir,
    dataDir,
    running: false,
    link: null,
  }))
  def('agent_running', () => ({ running: false, sessions: [], link: null, stopRequested: false }))
  def('agent_speed_get', () => ({ __algo: 3 }))
  def('agent_migrate_always_skills', () => ({ migrated: 0 }))
  def('agent_session_new', (args) => {
    const now = Date.now()
    return {
      id: `dsh-${now}`,
      title: String(args.title ?? ''),
      created: now,
      updated: now,
      provider_id: '',
      model: '',
      reasoning_effort: '',
      workspace: String(args.workspace ?? dataDir),
      turns: 0,
      ws: String(args.ws_id ?? ''),
      last_tokens: 0,
      total_prompt: 0,
      total_completion: 0,
      total_cache_hit: 0,
      total_cache_miss: 0,
    }
  })
  def('agent_session_load', (args) => {
    const now = Date.now()
    const id = String(args.id ?? `dsh-${now}`)
    return {
      meta: {
        id,
        title: '',
        created: now,
        updated: now,
        provider_id: '',
        model: '',
        reasoning_effort: '',
        workspace: dataDir,
        turns: 0,
        ws: '',
        last_tokens: 0,
        total_prompt: 0,
        total_completion: 0,
        total_cache_hit: 0,
        total_cache_miss: 0,
      },
      events: [],
    }
  })
  def('agent_context_breakdown', () => ({
    system: 0,
    systemBuiltin: 0,
    systemSkills: 0,
    systemGuidance: 0,
    tools: 0,
    summary: 0,
    user: 0,
    assistant: 0,
    tool: 0,
    mcpTool: 0,
    note: 0,
    dropped: 0,
    coveredEvents: 0,
    used: 0,
    estimated: 0,
    estimateScale: 1,
    calibrated: false,
    free: 1000000,
    contextWindow: 1000000,
    reserve: 0,
    budget: 1000000,
    lastPromptTokens: 0,
    model: '',
    kind: '',
    events: 0,
  }))
  def('agent_sessions', () => [
    {
      id: 'dsh-agent',
      title: 'DSH Agent',
      created: 0,
      updated: 0,
      provider_id: '',
      model: '',
      reasoning_effort: '',
      workspace: dataDir,
      turns: 0,
      ws: 'default',
      last_tokens: 0,
      total_prompt: 0,
      total_completion: 0,
      total_cache_hit: 0,
      total_cache_miss: 0,
    },
  ])
  defAll(
    [
      'agent_workspaces',
      'agent_skills',
      'agent_slash_list',
      'agent_slash_dir',
      'mcp_list',
      'agent_tools',
      'agent_tools_list',
      'agent_models',
      'agent_probe_models',
      'agent_schedule_list',
      'agent_pricing_calendar',
    ],
    () => [],
  )
  defAll(
    [
      'agent_session_rename',
      'agent_session_delete',
      'agent_session_set_provider',
      'agent_session_set_reasoning',
      'agent_session_set_sandbox',
      'agent_session_set_perm',
      'agent_session_set_goal',
      'agent_send',
      'agent_stop',
      'agent_compact',
      'agent_provider_save',
      'agent_provider_delete',
      'agent_provider_set_active',
      'agent_probe_chat',
      'agent_probe_reasoning',
      'agent_provider_balance',
      'agent_ping_provider',
      'agent_workspace_new',
      'agent_workspace_delete',
      'agent_workspace_read',
      'agent_workspace_write',
      'agent_workspace_write_bytes',
      'agent_workspace_rename',
      'agent_skill_read',
      'agent_skill_save',
      'agent_skill_delete',
      'agent_skill_import',
      'agent_skill_convert',
      'agent_skill_archive',
      'agent_skill_archive_restore',
      'agent_skill_archive_delete',
      'agent_skill_set_enabled',
      'agent_skills_dir',
      'agent_skills_workspace',
      'agent_slash_save',
      'agent_slash_delete',
      'agent_guidance_get',
      'agent_guidance_set',
      'agent_schedule_add',
      'agent_schedule_cancel',
      'agent_tool_set',
      'agent_tools_bulk_set',
      'agent_approval_result',
      'agent_host_result',
      'agent_secret_set',
      'agent_secret_delete',
      'agent_sandbox_info',
      'mcp_save',
      'mcp_delete',
      'mcp_test',
      'mcp_tools',
      'mcp_call',
      'mcp_path_hint',
    ],
    () => {
      throw new Error('KDock 自带的 Agent 服务在 DSH 插件中由 DSH Agent 取代，此入口未启用')
    },
  )

  // ---------------------------------------------------------------- updater
  def('app_update_check', () => ({
    currentVersion: APP_VERSION,
    currentBuild: 'dsh',
    latestVersion: APP_VERSION,
    latestBuild: 'dsh',
    available: false,
    installerUrl: '',
    sha256: '',
    releaseUrl: 'https://github.com/Kyin-code/KDock/releases',
    publishedAt: '',
    notes: '',
  }))
  def('app_update_state', () => ({
    active: false,
    downloadId: 0,
    url: '',
    sha256: '',
    phase: 'idle',
    pct: 0,
    received: 0,
    total: 0,
    downloaded: null,
    error: '',
  }))
  defAll(['app_update_download', 'app_update_launch'], () => {
    throw new Error('DSH 版本由插件管理器更新 KDock，不启用应用内自更新')
  })

  // ---------------------------------------------------------------- window chrome
  defAll(['win_ctl', 'win_move', 'win_resize', 'win_frame_info', 'ui_ready', 'splash_show', 'window_set_zoom'], () => null)
  def('main_slot_ui', () => null)

  return {
    async invoke(command, args) {
      const handler = table.get(command)
      if (!handler) throw new Error(`DSH 桥接尚未实现命令: ${command}`)
      const value = await handler(args ?? {})
      return value === undefined ? null : value
    },
    has(command) {
      return table.has(command)
    },
    commands() {
      return [...table.keys()].sort()
    },
  }
}

// ------------------------------------------------------------------ checksums

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function crc16Ccitt(bytes) {
  let crc = 0xffff
  for (const byte of bytes) {
    crc ^= byte << 8
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return crc & 0xffff
}

function crc16Modbus(bytes) {
  let crc = 0xffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1
  }
  return crc & 0xffff
}

async function digest(path, offset, length) {
  const info = await stat(path)
  if (info.isDirectory()) throw new Error('这是个目录，不是文件')
  const bytes = await readFile(path)
  const start = Math.min(Math.max(0, offset), bytes.length)
  const want = length === 0 ? bytes.length - start : Math.min(Math.max(0, length), bytes.length - start)
  const slice = bytes.subarray(start, start + want)
  const crc = crc32(slice)
  const hex = (algorithm) => createHash(algorithm).update(slice).digest('hex')
  return {
    path,
    size: bytes.length,
    offset: start,
    length: slice.length,
    crc32: crc.toString(16).toUpperCase().padStart(8, '0'),
    crc32Int: crc,
    crc16Ccitt: crc16Ccitt(slice).toString(16).toUpperCase().padStart(4, '0'),
    crc16Modbus: crc16Modbus(slice).toString(16).toUpperCase().padStart(4, '0'),
    md5: hex('md5'),
    sha1: hex('sha1'),
    sha256: hex('sha256'),
  }
}
