/**
 * Firmware runtime structure analyzer bridge.
 *
 * KDock ships a portable Python 3.13 + angr + pybingraph analyzer and talks to
 * it over a short-lived local HTTP server:
 *
 *   python run.py --root <firmware dir> server --port <free port>
 *   GET /api/runtime/json?filepath=<name>[&entry=...]   (scope runtime)
 *   GET /api/functions/json?filepath=<name>             (scope all)
 *
 * This module reuses an installed analyzer (bundled KDock copy, a DSH-managed
 * copy or DSH_KDOCK_BINGRAPH) instead of reimplementing angr. Startup/env/RTDB
 * handling mirrors the desktop implementation so ARM/ELF/BIN analysis behaves
 * the same.
 */
import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync } from 'node:fs'
import * as http from 'node:http'
import * as net from 'node:net'
import { join, resolve } from 'node:path'

function readVersion(path) {
  try {
    const info = JSON.parse(readFileSync(join(path, 'VERSION.json'), 'utf8'))
    return info.version ? `pybingraph ${info.version}` : ''
  } catch {
    return ''
  }
}

function candidateRoots(dataDir) {
  const roots = []
  const push = (path) => {
    if (path) roots.push(resolve(path))
  }
  push(process.env.DSH_KDOCK_BINGRAPH)
  push(join(dataDir, 'bingraph'))
  push(resolve(process.cwd(), '..', 'KDock', 'resources', 'bingraph'))
  push(resolve(process.cwd(), 'resources', 'bingraph'))
  for (const base of [process.env.ProgramFiles, process.env.LOCALAPPDATA]) {
    if (base) push(join(base, 'KDock', 'resources', 'bingraph'))
  }
  for (const drive of ['C:', 'D:', 'E:', 'F:']) {
    push(join(`${drive}/`, 'KDock', 'resources', 'bingraph'))
    push(join(`${drive}/`, 'KDock', 'KDock', 'resources', 'bingraph'))
  }
  return [...new Set(roots)]
}

function findAnalyzer(dataDir) {
  for (const root of candidateRoots(dataDir)) {
    const python = join(root, 'python', 'python.exe')
    if (existsSync(python) && existsSync(join(root, 'run.py'))) {
      return { root, python, version: readVersion(root) }
    }
  }
  return null
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolvePort(port))
    })
  })
}

function probePort(port, timeout = 700) {
  return new Promise((resolveProbe) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    const done = (value) => {
      try {
        socket.destroy()
      } catch {
        /* ignore */
      }
      resolveProbe(value)
    }
    socket.setTimeout(timeout, () => done(false))
    socket.once('error', () => done(false))
    socket.once('connect', () => {
      socket.write('GET /docs HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
      let data = ''
      socket.on('data', (chunk) => {
        data += chunk.toString('latin1')
        if (data.includes('HTTP/')) done(/HTTP\/1\.[01] 200/.test(data))
      })
    })
  })
}

function rtdbDir(dataDir) {
  const candidates = [
    process.env.PUBLIC ? join(process.env.PUBLIC, 'KDock', 'rtdb') : '',
    join(dataDir, 'rtdb'),
    join(process.env.TEMP ?? process.env.LOCALAPPDATA ?? '.', 'kdock-rtdb'),
  ]
  for (const candidate of candidates) {
    if (!candidate) continue
    if (!/^[\x20-\x7e]+$/.test(candidate)) continue
    try {
      mkdirSync(candidate, { recursive: true })
      return candidate
    } catch {
      /* try the next ASCII path */
    }
  }
  throw new Error('无法创建纯 ASCII 的 RTDB 缓存目录，请把 KDock 装到英文路径')
}

function getJson(port, path, timeoutMs = 180_000) {
  return new Promise((resolveJson, reject) => {
    const request = http.get(
      { host: '127.0.0.1', port, path, timeout: timeoutMs, headers: { accept: 'application/json' } },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8')
          if (response.statusCode !== 200) {
            let detail = body.slice(0, 800)
            try {
              const parsed = JSON.parse(body)
              detail = parsed.detail ?? parsed.error ?? parsed.message ?? detail
            } catch {
              /* plain text */
            }
            reject(new Error(`分析器返回 ${response.statusCode}：${detail}`))
            return
          }
          try {
            resolveJson(JSON.parse(body))
          } catch (error) {
            reject(new Error(`分析结果不是有效 JSON：${error.message}`))
          }
        })
      },
    )
    request.on('timeout', () => {
      request.destroy(new Error('分析超时'))
    })
    request.on('error', reject)
  })
}

export function createRuntime({ dataDir, emit }) {
  let current = null

  function logPath() {
    const dir = join(dataDir, 'logs')
    try {
      mkdirSync(dir, { recursive: true })
    } catch {
      /* ignore */
    }
    return join(dir, 'kdock-bingraph.log')
  }

  function terminate(handle) {
    if (!handle) return
    try {
      handle.child.kill()
    } catch {
      /* ignore */
    }
    try {
      spawn('taskkill', ['/PID', String(handle.child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      })
    } catch {
      /* ignore */
    }
  }

  function stop() {
    if (!current) return null
    terminate(current)
    current = null
    emit('runtime://stopped', {})
    return null
  }

  function start(analyzer, root, blobSpec, vectorBase) {
    return new Promise((resolveStart, reject) => {
      freePort()
        .then((port) => {
          const logFile = logPath()
          const out = openSync(logFile, 'a')
          const args = [join(analyzer.root, 'run.py'), '--root', root, 'server', '--port', String(port)]
          let child
          try {
            child = spawn(analyzer.python, args, {
              windowsHide: true,
              cwd: analyzer.root,
              stdio: ['ignore', 'ignore', out],
              env: {
                ...process.env,
                BINGRAPH_NATIVE_BLOB_SPECS: blobSpec ?? '',
                BINGRAPH_NATIVE_VECTOR_BASE: vectorBase ?? '',
                RTDB_BASE: rtdbDir(dataDir),
                PYTHONIOENCODING: 'utf-8',
              },
            })
          } finally {
            try {
              closeSync(out)
            } catch {
              /* ignore */
            }
          }
          const handle = { child, port, root, blobSpec, vectorBase, analyzer }
          const deadline = Date.now() + 45_000
          const poll = async () => {
            if (child.exitCode !== null) {
              terminate(handle)
              reject(new Error(`分析器启动后退出（${child.exitCode}），日志：${logFile}`))
              return
            }
            if (await probePort(port)) {
              current = handle
              emit('runtime://ready', { port, root })
              resolveStart(handle)
              return
            }
            if (Date.now() >= deadline) {
              terminate(handle)
              reject(new Error(`分析器启动超时（45 秒），日志：${logFile}`))
              return
            }
            setTimeout(poll, 220)
          }
          child.on('error', (error) => reject(new Error(`启动分析器失败：${error.message}`)))
          poll()
        })
        .catch(reject)
    })
  }

  async function ensure(analyzer, root, blobSpec, vectorBase) {
    if (
      current &&
      current.root === root &&
      current.blobSpec === blobSpec &&
      current.vectorBase === vectorBase &&
      (await probePort(current.port))
    ) {
      return current
    }
    stop()
    return start(analyzer, root, blobSpec, vectorBase)
  }

  return {
    status() {
      const analyzer = findAnalyzer(dataDir)
      return {
        installed: !!analyzer,
        path: analyzer ? analyzer.root : '',
        running: !!current,
        port: current ? current.port : null,
        python: analyzer ? analyzer.python : '',
        version: analyzer ? analyzer.version : '',
      }
    },

    prepare() {
      const analyzer = findAnalyzer(dataDir)
      if (!analyzer) {
        throw new Error(
          '未找到便携固件分析器（python/python.exe + run.py）。把 KDock 的 resources/bingraph 放到 $DSH_HOME/kdock/bingraph，或设置 DSH_KDOCK_BINGRAPH 指向它。',
        )
      }
      return { installed: true, path: analyzer.root, message: '分析器已就绪' }
    },

    async analyze({ root, filepath, scope = 'runtime', blobBase = '', blobArch = '', blobEntry = '', vectorBase = '' }) {
      const analyzer = findAnalyzer(dataDir)
      if (!analyzer) throw new Error('未找到便携固件分析器；先设置 DSH_KDOCK_BINGRAPH 或准备 bingraph 目录')
      const absoluteRoot = resolve(String(root ?? ''))
      if (!absoluteRoot || absoluteRoot === '.' || !existsSync(absoluteRoot) || !statSync(absoluteRoot).isDirectory()) {
        throw new Error('固件目录不是文件夹')
      }
      const file = String(filepath ?? '')
      if (!file) throw new Error('没有选择固件文件')
      const base = String(blobBase ?? '').trim()
      const arch = String(blobArch ?? '').trim() || 'ARMCortexM'
      const entry = String(blobEntry ?? '').trim()
      const vector = String(vectorBase ?? '').trim()
      const blobSpec = base ? `${file.split(/[\\/]/).pop()}:${base}:${arch}${entry ? `:${entry}` : ''}` : ''
      const api = String(scope) === 'all' ? '/api/functions/json' : '/api/runtime/json'
      let path = `${api}?filepath=${encodeURIComponent(file)}`
      if (entry) path += `&entry=${encodeURIComponent(entry)}`

      let handle = await ensure(analyzer, absoluteRoot, blobSpec, vector)
      let value
      try {
        value = await getJson(handle.port, path)
      } catch (first) {
        stop()
        handle = await ensure(analyzer, absoluteRoot, blobSpec, vector)
        try {
          value = await getJson(handle.port, path)
        } catch (second) {
          throw new Error(`${first.message}\n已重启分析器重试一次，仍失败：${second.message}`)
        }
      }
      if (value && typeof value === 'object') {
        value.analyzerPort = handle.port
        value.root = absoluteRoot
        value.scope = String(scope)
      }
      emit('runtime://graph', { scope, root: absoluteRoot })
      return value
    },

    stop,

    dispose() {
      stop()
    },
  }
}
