/**
 * KDock application host: the HTTP surface under `/kdock` plus the native
 * session state behind the Tauri-compatible bridge.
 *
 * `createApp` is transport-agnostic (Fetch `Request` in, `Response` out) so the
 * same code runs inside DSH (`index.js`) and in the standalone development
 * server (`scripts/dev-server.mjs`).
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createStaticSite } from './static.mjs'
import { createPrefs } from './prefs.mjs'
import { createLinkManager } from './link.mjs'
import { createAdb } from './adb.mjs'
import { createTftp } from './tftp.mjs'
import { createFtpManager } from './ftp.mjs'
import { createOta } from './ota.mjs'
import { createDeviceFiles } from './device-files.mjs'
import { createScope } from './scope.mjs'
import { createFlash } from './flash.mjs'
import { createDebug } from './debug.mjs'
import { createRuntime } from './runtime.mjs'
import { createCapture } from './capture.mjs'
import { createLogic } from './logic.mjs'
import { createEnv } from './env.mjs'
import { createRemoteScreen } from './vnc.mjs'
import { createNet } from './net.mjs'
import { createSysinfo } from './sysinfo.mjs'
import { createCommands } from './commands.mjs'

export const DEFAULT_DATA_DIR =
  process.env.DSH_KDOCK_DATA?.trim() || join(process.env.DSH_HOME || homedir(), 'kdock')

export function createApp({ dataDir = DEFAULT_DATA_DIR } = {}) {
  /** @type {Set<ReadableStreamDefaultController<string>>} */
  const sse = new Set()

  /** @param {string} event @param {unknown} payload */
  function broadcast(event, payload) {
    if (sse.size === 0) return
    const frame = `data: ${JSON.stringify({ event, payload })}\n\n`
    for (const controller of sse) {
      try {
        controller.enqueue(frame)
      } catch {
        sse.delete(controller)
      }
    }
  }

  const prefs = createPrefs(join(dataDir, 'ui-prefs.json'))
  const links = createLinkManager({ emit: broadcast, dataDir })
  const adb = createAdb({ emit: broadcast, dataDir })
  const tftp = createTftp({ emit: broadcast })
  const ftp = createFtpManager({ emit: broadcast })
  const ota = createOta({ links, emit: broadcast })
  const deviceFiles = createDeviceFiles({ links })
  const scope = createScope()
  const flash = createFlash({ emit: broadcast })
  const gdb = createDebug({ emit: broadcast })
  const runtime = createRuntime({ dataDir, emit: broadcast })
  const capture = createCapture({ dataDir, emit: broadcast })
  const logic = createLogic({ dataDir, emit: broadcast })
  const env = createEnv({ dataDir, emit: broadcast })
  const screen = createRemoteScreen({ dataDir, emit: broadcast })
  const net = createNet({ dataDir, emit: broadcast })
  const sysinfo = createSysinfo({ links, env, net })
  const commands = createCommands({ links, prefs, adb, tftp, ftp, ota, deviceFiles, scope, flash, gdb, runtime, capture, logic, env, screen, net, sysinfo, emit: broadcast, dataDir })
  const site = createStaticSite()

  /**
   * One GET/HEAD request under `/kdock`.
   * @param {Request} request
   */
  async function handle(request) {
    let url
    try {
      url = new URL(request.url)
    } catch {
      return json({ ok: false, error: 'bad request' }, 400)
    }
    const path = url.pathname
    if (path === '/kdock' || path === '/kdock/') return site.index()
    if (path === '/kdock/api/ping') {
      return json({
        ok: true,
        app: 'kdock',
        version: '0.1.0',
        platform: process.platform,
        node: process.versions.node,
        dataDir,
        commands: commands.commands().length,
        features: ['links', 'serial', 'tcp', 'udp', 'ssh', 'files', 'dialogs', 'prefs', 'events'],
      })
    }
    if (path === '/kdock/api/events') return eventStream(request)
    if (path.startsWith('/kdock/api/')) {
      return json({ ok: false, error: `unknown KDock API path ${path}` }, 404)
    }
    return site.serve(request, path)
  }

  /** @param {Request} request */
  function eventStream(request) {
    /** @type {NodeJS.Timeout | undefined} */
    let keepAlive
    /** @type {ReadableStreamDefaultController<string> | undefined} */
    let streamController
    const cleanup = () => {
      if (keepAlive) {
        clearInterval(keepAlive)
        keepAlive = undefined
      }
      if (streamController) sse.delete(streamController)
    }
    const stream = new ReadableStream({
      start(controller) {
        streamController = controller
        sse.add(controller)
        controller.enqueue(': kdock bridge connected\n\n')
        keepAlive = setInterval(() => {
          try {
            controller.enqueue(': keep-alive\n\n')
          } catch {
            cleanup()
          }
        }, 25_000)
        const close = () => {
          cleanup()
          try {
            controller.close()
          } catch {
            /* already closed */
          }
        }
        request.signal?.addEventListener?.('abort', close, { once: true })
      },
      cancel() {
        cleanup()
      },
    })
    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      },
    })
  }

  /**
   * POST /kdock/api/invoke. Resource routes answer GET/HEAD only, so this is a
   * handler route that owns the request body itself.
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   */
  function invokeHandler(req, res) {
    const chunks = []
    let size = 0
    let aborted = false
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 64 * 1024 * 1024) {
        aborted = true
        res.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: 'request body too large' }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', async () => {
      if (aborted) return
      let payload
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      } catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: 'invalid JSON body' }))
        return
      }
      const { cmd, args } = payload ?? {}
      if (typeof cmd !== 'string' || cmd.length === 0) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: 'missing command' }))
        return
      }
      try {
        const value = await commands.invoke(cmd, args ?? {})
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: true, value: value === undefined ? null : value }))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.warn(`[kdock] bridge command failed: ${cmd}: ${message}`)
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: false, error: message }))
      }
    })
    req.on('error', () => {
      try {
        res.destroy()
      } catch {
        /* ignore */
      }
    })
  }

  return {
    handle,
    invokeHandler,
    invoke: (cmd, args) => commands.invoke(cmd, args),
    tools: () => buildTools({ links, adb, tftp, deviceFiles, flash, gdb, scope, runtime, screen, logic, net, sysinfo }),
    dispose() {
      try {
        links.dispose()
      } catch {
        /* ignore */
      }
      try {
        adb.dispose()
      } catch {
        /* ignore */
      }
      try {
        void tftp.stopServer()
      } catch {
        /* ignore */
      }
      try {
        ftp.dispose()
      } catch {
        /* ignore */
      }
      try {
        ota.dispose()
      } catch {
        /* ignore */
      }
      try {
        scope.close()
      } catch {
        /* ignore */
      }
      try {
        flash.dispose()
      } catch {
        /* ignore */
      }
      try {
        gdb.dispose()
      } catch {
        /* ignore */
      }
      try {
        runtime.dispose()
      } catch {
        /* ignore */
      }
      try {
        capture.dispose()
      } catch {
        /* ignore */
      }
      try {
        env.dispose()
      } catch {
        /* ignore */
      }
      try {
        screen.dispose()
      } catch {
        /* ignore */
      }
      try {
        net.dispose()
      } catch {
        /* ignore */
      }
      for (const controller of sse) {
        try {
          controller.close()
        } catch {
          /* ignore */
        }
      }
      sse.clear()
      void prefs.flush()
    },
  }
}

/** @param {unknown} value @param {number} [status] */
function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

// ---------------------------------------------------------------- DSH tools

function hexToText(hex) {
  try {
    const bytes = String(hex)
      .split(/\s+/)
      .filter(Boolean)
      .map((pair) => Number.parseInt(pair, 16))
    return Buffer.from(bytes).toString('utf8')
  } catch {
    return ''
  }
}

function toolOutput(schema) {
  return {
    schema,
    render(_args, value) {
      return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
    },
  }
}

/**
 * Model-facing tools mirroring the KDock capabilities the panel exposes, so the
 * DSH Agent can drive the same live session the user sees.
 */
export function buildTools({ links, adb, tftp, deviceFiles, flash, gdb, scope, runtime, screen, logic, net, sysinfo }) {
  const slotProperty = { type: 'number', description: 'Link slot id; omit for the active main link (#1 by default).' }
  const linkTool = {
    name: 'kdock_link',
    description:
      'Operate a KDock transport link from the KDock panel: list or enumerate serial ports, open a serial/TCP/UDP/SSH endpoint, write data, read the recent transfer log, read counters, or close the link. Use action "ports" first to discover serial ports. Writes execute immediately on the device.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['ports', 'list', 'open', 'write', 'read', 'stats', 'close'],
          description: 'Operation to perform.',
        },
        slot: slotProperty,
        endpoint: {
          type: 'object',
          description:
            'For open: a KDock endpoint. serial: {mode:"serial",port:"COM7",config:{baud:115200,data_bits:"eight",stop_bits:"one",parity:"none",flow_control:"none"}}; tcp_client: {mode:"tcp_client",host,port}; tcp_server: {mode:"tcp_server",host,port}; udp: {mode:"udp",local_port,remote_host,remote_port}; ssh: {mode:"ssh",host,port,user,password,extra}.',
        },
        payload: { type: 'string', description: 'For write: text or hex payload.' },
        dataMode: { type: 'string', enum: ['text', 'hex'], description: 'For write: payload encoding (default text).' },
        lineEnding: { type: 'string', enum: ['none', 'cr', 'lf', 'crlf'], description: 'For write: text line ending (default none).' },
        limit: { type: 'number', description: 'For read: number of recent log lines (default 50, max 500).' },
      },
      required: ['action'],
    },
    output: toolOutput({
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        message: { type: 'string' },
      },
      additionalProperties: true,
    }),
    presentCall(args) {
      return { card: 'generic', title: `KDock ${args.action}${args.slot ? ` · main #${args.slot}` : ''}`, kind: 'execute', rawInput: args }
    },
    async execute(args) {
      const slot = args?.slot
      switch (args?.action) {
        case 'ports':
          return { ok: true, ports: await links.listPorts() }
        case 'list':
          return { ok: true, slots: links.list() }
        case 'open':
          return { ok: true, message: await links.open(slot, args.endpoint), stats: links.stats(slot) }
        case 'write': {
          const ack = await links.write(slot, args.payload, args.dataMode, args.lineEnding, false)
          return { ok: true, ack }
        }
        case 'read': {
          const limit = Math.max(1, Math.min(500, Number(args.limit) || 50))
          const lines = links.log(slot).slice(-limit).map((line) => ({
            time: new Date(line.ts_ms).toISOString(),
            dir: line.dir,
            hex: line.data,
            text: hexToText(line.data),
          }))
          return { ok: true, stats: links.stats(slot), lines }
        }
        case 'stats':
          return { ok: true, stats: links.stats(slot) }
        case 'close':
          return { ok: true, message: await links.close(slot) }
        default:
          throw new Error(`unknown kdock_link action: ${args?.action}`)
      }
    },
  }

  const adbTool = {
    name: 'kdock_adb',
    description:
      'Android device control through the user\'s adb.exe, matching the KDock "Android ADB" page: list devices, run shell commands, push/pull files, install/uninstall APKs, list packages, capture a screenshot, connect or pair wireless debugging.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'devices', 'shell', 'push', 'pull', 'install', 'uninstall', 'packages', 'screenshot', 'connect', 'pair', 'disconnect'],
        },
        serial: { type: 'string', description: 'Device serial (from devices).' },
        command: { type: 'string', description: 'For shell: command line.' },
        local: { type: 'string', description: 'For push: local path.' },
        remote: { type: 'string', description: 'For pull: device path; for push: device destination.' },
        saveTo: { type: 'string', description: 'For pull/screenshot: local destination path.' },
        apk: { type: 'string', description: 'For install: APK path.' },
        pkg: { type: 'string', description: 'For uninstall: package name.' },
        host: { type: 'string', description: 'For connect/pair: device host.' },
        port: { type: 'number', description: 'For connect/pair: port.' },
        code: { type: 'string', description: 'For pair: 6-digit pairing code.' },
      },
      required: ['action'],
    },
    output: toolOutput({ type: 'object', additionalProperties: true }),
    presentCall(args) {
      return { card: 'generic', title: `KDock adb ${args.action}`, kind: 'execute', rawInput: args }
    },
    async execute(args) {
      switch (args?.action) {
        case 'status':
          return adb.status()
        case 'devices':
          return adb.devices()
        case 'shell':
          return adb.shell(args.serial, args.command)
        case 'push':
          return adb.push(args.serial, args.local, args.remote)
        case 'pull':
          return adb.pull(args.serial, args.remote, args.saveTo)
        case 'install':
          return adb.install(args.serial, args.apk, true)
        case 'uninstall':
          return adb.uninstall(args.serial, args.pkg)
        case 'packages':
          return adb.packages(args.serial)
        case 'screenshot':
          return adb.screenshot(args.serial, args.saveTo)
        case 'connect':
          return adb.connect(args.host, args.port)
        case 'pair':
          return adb.pair(args.host, args.port, args.code)
        case 'disconnect':
          return adb.disconnect(args.host, args.port)
        default:
          throw new Error(`unknown kdock_adb action: ${args?.action}`)
      }
    },
  }

  const firmwareTool = {
    name: 'kdock_firmware_info',
    description:
      'Validate and describe a KDock .fw firmware package (header CRC, payload CRC, version, board, sizes) before flashing.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Absolute path to the .fw file.' } },
      required: ['path'],
    },
    output: toolOutput({ type: 'object', additionalProperties: true }),
    presentCall(args) {
      return { card: 'generic', title: 'KDock firmware package', kind: 'read', rawInput: args, locations: [{ path: args?.path }] }
    },
    async execute(args) {
      const { describeFirmware } = await import('./firmware.mjs')
      return describeFirmware(args.path)
    },
  }

  const tftpTool = {
    name: 'kdock_tftp_server',
    description: 'Start, stop or inspect the built-in TFTP server used to hand firmware and files to a device bootloader.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'stop', 'state'] },
        root: { type: 'string', description: 'For start: directory served as the TFTP root.' },
        port: { type: 'number', description: 'For start: UDP port (default 69).' },
        allowWrite: { type: 'boolean', description: 'For start: allow device uploads.' },
      },
      required: ['action'],
    },
    output: toolOutput({ type: 'object', additionalProperties: true }),
    presentCall(args) {
      return { card: 'generic', title: `KDock TFTP ${args.action}`, kind: 'execute', rawInput: args }
    },
    async execute(args) {
      if (args?.action === 'start') {
        return tftp.startServer({ root: args.root, port: args.port, allowWrite: args.allowWrite })
      }
      if (args?.action === 'stop') return tftp.stopServer()
      return tftp.state()
    },
  }

  const flashTool = {
    name: 'kdock_flash',
    description:
      'Discover and run external flashers for the KDock "Flash" page: list installed tools (OpenOCD, J-Link, STM32CubeProgrammer, pyOCD, esptool…), list OpenOCD interface/target/board .cfg files, run a flasher command with live output, or stop the running one.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['tools', 'scripts', 'run', 'stop'] },
        exe: { type: 'string', description: 'For run: absolute executable path.' },
        args: { type: 'array', items: { type: 'string' }, description: 'For run: argument list.' },
        kind: { type: 'string', description: 'For scripts: openocd (default).' },
        scriptsDir: { type: 'string', description: 'For scripts: explicit scripts directory.' },
      },
      required: ['action'],
    },
    output: toolOutput({ type: 'object', additionalProperties: true }),
    presentCall(args) {
      return { card: 'generic', title: `KDock flash ${args.action}`, kind: 'execute', rawInput: args }
    },
    async execute(args) {
      if (args?.action === 'tools') return flash.tools()
      if (args?.action === 'scripts') return flash.scripts(args.kind, args.scriptsDir)
      if (args?.action === 'run') return flash.run(args.exe, args.args)
      if (args?.action === 'stop') return flash.stop()
      throw new Error(`unknown kdock_flash action: ${args?.action}`)
    },
  }

  const gdbTool = {
    name: 'kdock_gdb',
    description:
      'Drive the KDock debug page: start/stop gdb in MI mode, send a console command, start/stop a GDB Server (OpenOCD, JLinkGDBServer…), and read the running status. Output arrives on the panel console.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['gdb-start', 'gdb-stop', 'gdb-cmd', 'server-start', 'server-stop', 'status'] },
        path: { type: 'string', description: 'For gdb-start: gdb executable (default gdb).' },
        program: { type: 'string', description: 'For server-start: server executable.' },
        args: { type: 'array', items: { type: 'string' }, description: 'Extra arguments.' },
        cwd: { type: 'string', description: 'Working directory.' },
        line: { type: 'string', description: 'For gdb-cmd: console command (plain or -MI).' },
      },
      required: ['action'],
    },
    output: toolOutput({ type: 'object', additionalProperties: true }),
    presentCall(args) {
      return { card: 'generic', title: `KDock gdb ${args.action}`, kind: 'execute', rawInput: args }
    },
    async execute(args) {
      switch (args?.action) {
        case 'gdb-start':
          return gdb.startGdb(args.path, args.args, args.cwd)
        case 'gdb-stop':
          return gdb.stopGdb()
        case 'gdb-cmd':
          return gdb.gdbCommand(args.line)
        case 'server-start':
          return gdb.startServer(args.program, args.args, args.cwd)
        case 'server-stop':
          return gdb.stopServer()
        case 'status':
          return gdb.status()
        default:
          throw new Error(`unknown kdock_gdb action: ${args?.action}`)
      }
    },
  }

  const scopeTool = {
    name: 'kdock_scope',
    description:
      'Control a RIGOL DS1000Z-family oscilloscope over SCPI/TCP from the KDock scope page: connect, read identity/channels/trigger, capture a scaled waveform, run automatic measurements, change channel/timebase settings, take a PNG screenshot, or disconnect.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['open', 'info', 'waveform', 'measure', 'control', 'screenshot', 'close'] },
        host: { type: 'string', description: 'For open: scope IP.' },
        port: { type: 'number', description: 'For open: SCPI port (default 5555).' },
        channel: { type: 'number', description: 'Channel 1-4.' },
        points: { type: 'number', description: 'Requested waveform points.' },
        mode: { type: 'string', enum: ['NORM', 'RAW'], description: 'Waveform mode.' },
        items: { type: 'array', items: { type: 'string' }, description: 'Measurement items (VPP, FREQ, VMAX, VMIN…).' },
        control: { type: 'object', description: 'For control: {display,scale,offset,coupling,probe,timebase,trigger_source,trigger_level,run,autoset}.' },
      },
      required: ['action'],
    },
    output: toolOutput({ type: 'object', additionalProperties: true }),
    presentCall(args) {
      return { card: 'generic', title: `KDock scope ${args.action}`, kind: 'read', rawInput: args }
    },
    async execute(args) {
      switch (args?.action) {
        case 'open':
          return { idn: await scope.connect(args.host, args.port) }
        case 'info':
          return scope.info()
        case 'waveform':
          return scope.wave(args.channel, args.points, args.mode)
        case 'measure':
          return scope.measure(args.channel, args.items)
        case 'control':
          return scope.control(args.control ?? {})
        case 'screenshot':
          return scope.screenshot()
        case 'close':
          return scope.close()
        default:
          throw new Error(`unknown kdock_scope action: ${args?.action}`)
      }
    },
  }

  const deviceFilesTool = {
    name: 'kdock_device_files',
    description:
      'Browse and transfer files on the connected device from the KDock Files page: list a directory, pull a device file to a local path, or upload a local file / base64 payload to the device. Works over the active serial link (cshell) or TCP Client (SVC1 service channel).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'pull', 'upload'] },
        slot: { type: 'number', description: 'Link slot id (default 1).' },
        path: { type: 'string', description: 'Device path.' },
        saveTo: { type: 'string', description: 'For pull: local destination path.' },
        local: { type: 'string', description: 'For upload: local source path.' },
        base64: { type: 'string', description: 'For upload: base64 payload instead of local.' },
      },
      required: ['action', 'path'],
    },
    output: toolOutput({ type: 'object', additionalProperties: true }),
    presentCall(args) {
      return { card: 'generic', title: `KDock device files ${args.action}`, kind: 'execute', rawInput: args }
    },
    async execute(args) {
      if (args.action === 'list') return { entries: await deviceFiles.list(args.path, args.slot) }
      if (args.action === 'pull') return deviceFiles.pull(args.path, args.saveTo, args.slot)
      if (args.action === 'upload') {
        let data
        if (args.base64) data = Buffer.from(String(args.base64), 'base64')
        else if (args.local) {
          const { readFile } = await import('node:fs/promises')
          data = await readFile(String(args.local))
        } else throw new Error('upload needs local or base64')
        return { bytes: await deviceFiles.upload(args.path, data, args.slot) }
      }
      throw new Error(`unknown kdock_device_files action: ${args.action}`)
    },
  }

  const runtimeTool = {
    name: 'kdock_runtime_analyze',
    description:
      'Analyze a firmware image with the same pybingraph/angr analyzer the KDock runtime page uses: report whether the portable analyzer is installed, analyze an ELF/BIN (function graph, call edges, roots, interrupts) and summarize it, or stop the analyzer process.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'analyze', 'stop'] },
        root: { type: 'string', description: 'For analyze: firmware directory.' },
        filepath: { type: 'string', description: 'For analyze: firmware file name inside root.' },
        scope: { type: 'string', enum: ['runtime', 'all'], description: 'runtime (entry reachable) or all functions.' },
        blobBase: { type: 'string', description: 'For raw .bin: load base, e.g. 0x08000000.' },
        blobArch: { type: 'string', description: 'For raw .bin: arch, default ARMCortexM.' },
        blobEntry: { type: 'string', description: 'For raw .bin: entry address.' },
        vectorBase: { type: 'string', description: 'For raw .bin: vector table base.' },
      },
      required: ['action'],
    },
    output: toolOutput({ type: 'object', additionalProperties: true }),
    presentCall(args) {
      return { card: 'generic', title: `KDock runtime ${args.action}`, kind: 'read', rawInput: args }
    },
    async execute(args) {
      if (args?.action === 'status') return runtime.status()
      if (args?.action === 'stop') return runtime.stop()
      if (args?.action !== 'analyze') throw new Error(`unknown kdock_runtime_analyze action: ${args?.action}`)
      const graph = await runtime.analyze({
        root: args.root,
        filepath: args.filepath,
        scope: args.scope,
        blobBase: args.blobBase,
        blobArch: args.blobArch,
        blobEntry: args.blobEntry,
        vectorBase: args.vectorBase,
      })
      const nodes = Array.isArray(graph.nodes) ? graph.nodes : []
      return {
        filepath: graph.filepath,
        entry: graph.entry,
        entryName: graph.entryName,
        scope: graph.scope,
        totalFunctions: graph.totalFunctions,
        totalCalls: graph.totalCalls,
        roots: graph.roots,
        interrupts: graph.interrupts,
        nodes: nodes.slice(0, 80).map((node) => ({
          addr: node.addr,
          name: node.name,
          size: node.size,
          blocks: Array.isArray(node.block_nodes) ? node.block_nodes.length : node.blocks,
          calls: Array.isArray(node.calls) ? node.calls.length : 0,
        })),
        truncated: nodes.length > 80,
      }
    },
  }

  const screenTool = {
    name: 'kdock_screen',
    description:
      'Remote screen sharing from the KDock "Screen" page: open a VNC session (or an RTSP/RTMP/H.264 stream decoded by ffmpeg), grab a PNG snapshot with a coarse ASCII preview so a text model can inspect it, send pointer/key events, list sessions, or stop one.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['open', 'snapshot', 'stop', 'list', 'pointer', 'key'] },
        kind: { type: 'string', enum: ['vnc', 'rtsp', 'rtmp', 'h264', 'ffmpeg'], description: 'For open: source kind (default vnc).' },
        host: { type: 'string', description: 'For VNC: host.' },
        port: { type: 'number', description: 'For VNC: port (default 5900).' },
        password: { type: 'string', description: 'For VNC: password (VNC auth).' },
        url: { type: 'string', description: 'For streams: rtsp:// / rtmp:// / local file.' },
        sizeW: { type: 'number', description: 'For streams: decoded width (default 1280).' },
        sizeH: { type: 'number', description: 'For streams: decoded height (default 720).' },
        id: { type: 'number', description: 'Session id for snapshot/stop/pointer/key.' },
        saveTo: { type: 'string', description: 'For snapshot: PNG path (defaults to the data dir).' },
        x: { type: 'number', description: 'For pointer: x.' },
        y: { type: 'number', description: 'For pointer: y.' },
        mask: { type: 'number', description: 'For pointer: button mask.' },
        keysym: { type: 'number', description: 'For key: X11 keysym.' },
        down: { type: 'boolean', description: 'For key: press (true) or release.' },
      },
      required: ['action'],
    },
    output: toolOutput({ type: 'object', additionalProperties: true }),
    presentCall(args) {
      return { card: 'generic', title: `KDock screen ${args.action}`, kind: 'execute', rawInput: args }
    },
    async execute(args) {
      switch (args?.action) {
        case 'open':
          return screen.open({
            kind: args.kind,
            host: args.host,
            port: args.port,
            password: args.password,
            url: args.url,
            size_w: args.sizeW,
            size_h: args.sizeH,
          })
        case 'snapshot': {
          const shot = await screen.snapshot(args.id, args.saveTo)
          return {
            path: shot.path,
            bytes: shot.bytes,
            w: shot.w,
            h: shot.h,
            age_ms: shot.age_ms,
            preview: shot.preview,
            hint: shot.hint,
          }
        }
        case 'stop':
          return screen.stop(args.id)
        case 'list':
          return screen.list()
        case 'pointer':
          return screen.pointer(args.id, args.x, args.y, args.mask)
        case 'key':
          return screen.key(args.id, args.keysym, args.down)
        default:
          throw new Error(`unknown kdock_screen action: ${args?.action}`)
      }
    },
  }

  const logicTool = {
    name: 'kdock_logic',
    description:
      'Logic analyzer from the KDock "Logic" page: list sigrok-cli devices with channels and samplerates, or capture raw samples (returned summarized; the panel gets the full base64 buffer).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['devices', 'capture'] },
        device: { type: 'string', description: 'For capture: sigrok device id.' },
        rate: { type: 'number', description: 'For capture: samplerate in Hz.' },
        samples: { type: 'number', description: 'For capture: number of samples.' },
        channels: { type: 'array', items: { type: 'string' }, description: 'For capture: channel names.' },
      },
      required: ['action'],
    },
    output: toolOutput({ type: 'object', additionalProperties: true }),
    presentCall(args) {
      return { card: 'generic', title: `KDock logic ${args.action}`, kind: 'execute', rawInput: args }
    },
    async execute(args) {
      if (args?.action === 'devices') return logic.devices()
      if (args?.action !== 'capture') throw new Error(`unknown kdock_logic action: ${args?.action}`)
      const result = await logic.capture({
        device: args.device,
        rate: args.rate,
        samples: args.samples,
        channels: args.channels,
      })
      return {
        rate: result.rate,
        n: result.n,
        bps: result.bps,
        requested: result.requested,
        channels: result.channels,
        warning: result.warning,
        log: result.log,
      }
    },
  }

  const netTool = {
    name: 'kdock_net',
    description:
      'Report host networking for the KDock panel without running a shell: local IPv4/IPv6 addresses with their interfaces, default gateways and DNS servers, or the cached public-IP geolocation (country/city/region/org only; the public address itself is never stored).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['info', 'public', 'refresh'] },
      },
      required: ['action'],
    },
    output: toolOutput({ type: 'object', additionalProperties: true }),
    presentCall(args) {
      return { card: 'generic', title: `KDock net ${args.action}`, kind: 'read', rawInput: args }
    },
    async execute(args) {
      if (args?.action === 'info') return net.info()
      if (args?.action === 'public' || args?.action === 'refresh') {
        const status = args.action === 'refresh' ? await net.refresh() : await net.status()
        return {
          country: status.country,
          city: status.city,
          region: status.region,
          org: status.org,
          updatedAt: status.updatedAt,
          lastError: status.lastError,
          local: status.local,
        }
      }
      throw new Error(`unknown kdock_net action: ${args?.action}`)
    },
  }

  const systemTool = {
    name: 'kdock_system',
    description:
      'Audit whether KDock features can actually run in this DSH process: administrator token, driver/service state (USBPcap, WinUSB, libusbK…), attached debug probes, serial ports, firewall, TFTP port binding, installed toolchain, and a per-feature capability matrix. Omits host name, user name, MAC addresses and device serial numbers.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['diagnose'] },
      },
      required: ['action'],
    },
    output: toolOutput({ type: 'object', additionalProperties: true }),
    presentCall(args) {
      return { card: 'generic', title: 'KDock system diagnose', kind: 'read', rawInput: args }
    },
    async execute(args) {
      if (args?.action !== 'diagnose') throw new Error(`unknown kdock_system action: ${args?.action}`)
      return sysinfo.diagnose()
    },
  }

  return [
    linkTool,
    adbTool,
    firmwareTool,
    tftpTool,
    flashTool,
    gdbTool,
    scopeTool,
    deviceFilesTool,
    runtimeTool,
    screenTool,
    logicTool,
    netTool,
    systemTool,
  ]
}
