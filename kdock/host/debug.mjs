/**
 * GDB (MI mode) and GDB Server process bridge for the KDock "Debug" page.
 *
 * The page owns all MI parsing; this half only starts processes, forwards each
 * output line on `debug://gdb` / `debug://server`, and writes commands to GDB's
 * stdin (plain commands wrapped as `-interpreter-exec console "…"`).
 */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

export function createDebug({ emit }) {
  let gdb = null
  let server = null

  function streamLines(stream, event) {
    const reader = createInterface({ input: stream })
    reader.on('line', (line) => emit(event, line))
  }

  function alive(handle) {
    return !!handle && handle.exitCode === null && !handle.killed
  }

  return {
    startGdb(path, args, cwd) {
      this.stopGdb()
      const exe = String(path ?? '').trim() || 'gdb'
      const commandArgs = ['-q', '--interpreter=mi2', '-ex', 'set pagination off', '-ex', 'set confirm off']
      if (Array.isArray(args)) commandArgs.push(...args.map(String))
      const child = spawn(exe, commandArgs, {
        windowsHide: true,
        cwd: cwd && String(cwd).trim() ? String(cwd) : undefined,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      gdb = child
      streamLines(child.stdout, 'debug://gdb')
      streamLines(child.stderr, 'debug://gdb')
      child.on('error', (error) => emit('debug://gdb', `[kdock] 启动 gdb 失败: ${error.message}`))
      child.on('close', () => {
        if (gdb === child) {
          gdb = null
          emit('debug://gdb', '\n[kdock] gdb 输出流结束（进程可能已退出）')
        }
      })
      emit('debug://gdb', `[kdock] 已启动 ${exe}（MI 模式）`)
      return null
    },

    stopGdb() {
      if (!gdb) return null
      const child = gdb
      gdb = null
      try {
        child.stdin.write('-gdb-exit\n')
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
      }, 800)
      emit('debug://gdb', '[kdock] gdb 已关闭')
      return null
    },

    gdbCommand(line) {
      const text = String(line ?? '').trim()
      if (!text) return null
      if (!alive(gdb)) throw new Error('gdb 还没起来（先点「启动 gdb」）')
      const mi = text.startsWith('-')
        ? text
        : `-interpreter-exec console "${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
      emit('debug://gdb', `(gdb) ${text}`)
      gdb.stdin.write(`${mi}\n`)
      return null
    },

    startServer(program, args, cwd) {
      this.stopServer()
      const exe = String(program ?? '').trim()
      if (!exe) throw new Error('先填 GDB Server 的可执行文件')
      const child = spawn(exe, Array.isArray(args) ? args.map(String) : [], {
        windowsHide: true,
        cwd: cwd && String(cwd).trim() ? String(cwd) : undefined,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      server = child
      streamLines(child.stdout, 'debug://server')
      streamLines(child.stderr, 'debug://server')
      child.on('error', (error) => emit('debug://server', `[kdock] 启动 ${exe} 失败: ${error.message}`))
      child.on('close', () => {
        if (server === child) {
          server = null
          emit('debug://server', '\n[kdock] GDB Server 输出流结束（进程可能已退出）')
        }
      })
      emit('debug://server', `[kdock] 已启动 ${exe}`)
      return null
    },

    stopServer() {
      if (!server) return null
      const child = server
      server = null
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      emit('debug://server', '\n[kdock] GDB Server 已关闭')
      return null
    },

    status() {
      const gdbAlive = alive(gdb)
      const serverAlive = alive(server)
      if (!gdbAlive) gdb = null
      if (!serverAlive) server = null
      return { gdb: gdbAlive, server: serverAlive }
    },

    dispose() {
      this.stopGdb()
      this.stopServer()
    },
  }
}
