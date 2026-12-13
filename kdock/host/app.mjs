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
  const commands = createCommands({ links, prefs, adb, tftp, ftp, ota, deviceFiles, scope, flash, gdb, emit: broadcast, dataDir })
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
    const stream = new ReadableStream({
      start(controller) {
        sse.add(controller)
        controller.enqueue(': kdock bridge connected\n\n')
        const keepAlive = setInterval(() => {
          try {
            controller.enqueue(': keep-alive\n\n')
          } catch {
            clearInterval(keepAlive)
            sse.delete(controller)
          }
        }, 25_000)
        const close = () => {
          clearInterval(keepAlive)
          sse.delete(controller)
          try {
            controller.close()
          } catch {
            /* already closed */
          }
        }
        request.signal?.addEventListener?.('abort', close, { once: true })
      },
      cancel(controller) {
        sse.delete(controller)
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
    tools: () => buildTools({ links, adb, tftp }),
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
function buildTools({ links, adb, tftp }) {
  const slotProperty = { type: 'number', description: 'Link slot id; omit for the active main link (#1 by default).' }
  const linkTool = {
    name: 'kdock_link',
    description:
      'Operate a KDock transport link from the KDock panel: list or enumerate serial ports, open a serial/TCP/UDP/SSH endpoint, write data, read the recent transfer log, read counters, or close the link. Use kdock_ports first to discover serial ports. Writes execute immediately on the device.',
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

  return [linkTool, adbTool, firmwareTool, tftpTool]
}
