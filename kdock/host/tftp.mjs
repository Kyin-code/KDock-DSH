/**
 * Minimal TFTP (RFC 1350) client and server for the KDock panel.
 *
 * The device-side flow in KDock uses TFTP for network file exchange and for
 * serving firmware to a bootloader. This implementation speaks plain octet
 * mode with 512-byte blocks, per-packet retries and path confinement under the
 * configured root for the server half.
 */
import { createSocket } from 'node:dgram'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, normalize, resolve, sep } from 'node:path'

const RRQ = 1
const WRQ = 2
const DATA = 3
const ACK = 4
const ERROR = 5
const BLOCK = 512
const TIMEOUT = 2500
const RETRIES = 4

/** @param {number} opcode @param {number} block @param {Buffer} [data] */
function packet(opcode, block, data) {
  const header = Buffer.alloc(4)
  header.writeUInt16BE(opcode, 0)
  header.writeUInt16BE(block, 2)
  return data ? Buffer.concat([header, data]) : header
}

/** Send without letting a socket that stopped between ticks crash the Host. */
function safeSend(socket, message, port, address, callback) {
  try {
    socket.send(message, port, address, callback ?? (() => {}))
    return true
  } catch {
    return false
  }
}

function errorPacket(code, message) {
  const header = Buffer.alloc(4)
  header.writeUInt16BE(ERROR, 0)
  header.writeUInt16BE(code, 2)
  return Buffer.concat([header, Buffer.from(`${message}\0`, 'utf8')])
}

function requestPacket(opcode, filename, mode = 'octet') {
  const header = Buffer.alloc(2)
  header.writeUInt16BE(opcode, 0)
  return Buffer.concat([header, Buffer.from(`${filename}\0${mode}\0`, 'utf8')])
}

/**
 * Ask one remote endpoint and resolve the first reply, retrying on timeout.
 * @returns {Promise<{rinfo: import('node:dgram').RemoteInfo, message: Buffer}>}
 */
function exchange(socket, message, port, host) {
  return new Promise((resolvePromise, rejectPromise) => {
    let attempt = 0
    let timer
    const done = (rinfo, data) => {
      cleanup()
      resolvePromise({ rinfo, message: data })
    }
    const fail = (error) => {
      cleanup()
      rejectPromise(error)
    }
    const onMessage = (data, rinfo) => done(rinfo, data)
    const onError = (error) => fail(error)
    function cleanup() {
      if (timer) clearTimeout(timer)
      socket.off('message', onMessage)
      socket.off('error', onError)
    }
    function send() {
      attempt += 1
      const ok = safeSend(socket, message, port, host, (error) => {
        if (error) return fail(error)
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          if (attempt >= RETRIES) fail(new Error(`TFTP 等待 ${host}:${port} 超时`))
          else send()
        }, TIMEOUT)
      })
      if (!ok) fail(new Error('TFTP 套接字已关闭'))
    }
    socket.on('message', onMessage)
    socket.on('error', onError)
    send()
  })
}

export function createTftp({ emit }) {
  let server = null

  async function put(host, port, remote, data) {
    const socket = createSocket('udp4')
    try {
      await new Promise((resolvePromise) => socket.bind(0, resolvePromise))
      const first = await exchange(socket, requestPacket(WRQ, remote), port, host)
      if (first.message.readUInt16BE(0) === ERROR) {
        throw new Error(first.message.subarray(4).toString('utf8').replace(/\0+$/, ''))
      }
      if (first.message.readUInt16BE(0) !== ACK || first.message.readUInt16BE(2) !== 0) {
        throw new Error('TFTP 服务器没有接受写入请求')
      }
      const peer = first.rinfo
      let block = 1
      for (let offset = 0; offset < data.length || block === 1; offset += BLOCK) {
        const chunk = data.subarray(offset, offset + BLOCK)
        await new Promise((resolvePromise, rejectPromise) => {
          const payload = packet(DATA, block & 0xffff, chunk)
          let attempt = 0
          const timer = setInterval(() => {
            attempt += 1
            if (attempt >= RETRIES) {
              clearInterval(timer)
              socket.off('message', onMessage)
              rejectPromise(new Error(`TFTP 写入第 ${block} 块超时`))
              return
            }
            if (!safeSend(socket, payload, peer.port, peer.address)) {
              clearInterval(timer)
              socket.off('message', onMessage)
              rejectPromise(new Error('TFTP 套接字已关闭'))
            }
          }, TIMEOUT)
          const onMessage = (message) => {
            if (message.readUInt16BE(0) !== ACK) return
            if (message.readUInt16BE(2) !== (block & 0xffff)) return
            clearInterval(timer)
            socket.off('message', onMessage)
            resolvePromise(message)
          }
          socket.on('message', onMessage)
          if (!safeSend(socket, payload, peer.port, peer.address)) {
            clearInterval(timer)
            socket.off('message', onMessage)
            rejectPromise(new Error('TFTP 套接字已关闭'))
          }
        })
        if (chunk.length < BLOCK) break
        block += 1
      }
      return { bytes: data.length }
    } finally {
      try {
        socket.close()
      } catch {
        /* ignore */
      }
    }
  }

  async function get(host, port, remote) {
    const socket = createSocket('udp4')
    try {
      await new Promise((resolvePromise) => socket.bind(0, resolvePromise))
      const first = await exchange(socket, requestPacket(RRQ, remote), port, host)
      if (first.message.readUInt16BE(0) === ERROR) {
        throw new Error(first.message.subarray(4).toString('utf8').replace(/\0+$/, ''))
      }
      const peer = first.rinfo
      const chunks = []
      let expected = 1
      let message = first.message
      for (;;) {
        if (message.readUInt16BE(0) !== DATA) break
        const block = message.readUInt16BE(2)
        if (block === expected) {
          chunks.push(message.subarray(4))
          safeSend(socket, packet(ACK, block), peer.port, peer.address)
          expected = (expected + 1) & 0xffff
          if (message.length - 4 < BLOCK) break
        }
        const next = await new Promise((resolvePromise, rejectPromise) => {
          let attempt = 0
          const timer = setInterval(() => {
            attempt += 1
            if (attempt >= RETRIES) {
              clearInterval(timer)
              socket.off('message', onMessage)
              rejectPromise(new Error('TFTP 读取超时'))
              return
            }
            if (!safeSend(socket, packet(ACK, expected - 1), peer.port, peer.address)) {
              clearInterval(timer)
              socket.off('message', onMessage)
              rejectPromise(new Error('TFTP 套接字已关闭'))
            }
          }, TIMEOUT)
          const onMessage = (incoming) => {
            if (incoming.readUInt16BE(0) !== DATA) return
            clearInterval(timer)
            socket.off('message', onMessage)
            resolvePromise(incoming)
          }
          socket.on('message', onMessage)
        })
        message = next
      }
      return Buffer.concat(chunks)
    } finally {
      try {
        socket.close()
      } catch {
        /* ignore */
      }
    }
  }

  async function startServer({ root, port = 69, allowWrite = false }) {
    await stopServer()
    const absoluteRoot = resolve(String(root))
    const socket = createSocket('udp4')
    await new Promise((resolvePromise, rejectPromise) => {
      socket.once('error', rejectPromise)
      socket.bind(Number(port), () => resolvePromise(undefined))
    })
    const state = { running: true, root: absoluteRoot, port: Number(port), allowWrite: !!allowWrite }
    server = { socket, state }
    emit('tftp://state', state)
    emit('tftp://log', { text: `TFTP 服务已启动 ${absoluteRoot} :${port}`, level: 'info' })

    socket.on('message', (message, rinfo) => {
      if (!server || server.socket !== socket) return
      const opcode = message.readUInt16BE(0)
      if (opcode !== RRQ && opcode !== WRQ) return
      const parts = message.subarray(2).toString('utf8').split('\0')
      const filename = parts[0] ?? ''
      const target = resolve(normalize(join(absoluteRoot, filename)))
      emit('tftp://log', { text: `请求 ${opcode === RRQ ? 'RRQ' : 'WRQ'} ${filename} → ${target}`, level: 'info' })
      if (target !== absoluteRoot && !target.startsWith(absoluteRoot + sep)) {
        safeSend(socket, errorPacket(2, '禁止访问该路径'), rinfo.port, rinfo.address)
        return
      }
      if (opcode === RRQ) {
        readFile(target)
          .then((data) => sendFile(socket, rinfo, data))
          .catch((error) => {
            emit('tftp://log', { text: `发送失败 ${filename}: ${error.message}`, level: 'error' })
            safeSend(
              socket,
              errorPacket(1, error.code === 'ENOENT' ? '文件不存在' : error.message),
              rinfo.port,
              rinfo.address,
            )
          })
      } else if (opcode === WRQ) {
        if (!allowWrite) {
          safeSend(socket, errorPacket(2, '服务端不允许写入'), rinfo.port, rinfo.address)
          return
        }
        receiveFile(socket, rinfo, target).catch((error) => {
          emit('tftp://log', { text: `写入失败 ${filename}: ${error.message}`, level: 'error' })
        })
      }
    })
    return state
  }

  async function sendFile(socket, rinfo, data) {
    let block = 1
    let offset = 0
    for (;;) {
      const chunk = data.subarray(offset, offset + BLOCK)
      const payload = packet(DATA, block & 0xffff, chunk)
      await new Promise((resolvePromise, rejectPromise) => {
        let attempt = 0
        const timer = setInterval(() => {
          attempt += 1
          if (attempt >= RETRIES) {
            clearInterval(timer)
            socket.off('message', onMessage)
            rejectPromise(new Error('客户端没有确认'))
            return
          }
          if (!safeSend(socket, payload, rinfo.port, rinfo.address)) {
            clearInterval(timer)
            socket.off('message', onMessage)
            rejectPromise(new Error('TFTP 服务已停止'))
          }
        }, TIMEOUT)
        const onMessage = (message) => {
          if (message.readUInt16BE(0) !== ACK) return
          if (message.readUInt16BE(2) !== (block & 0xffff)) return
          clearInterval(timer)
          socket.off('message', onMessage)
          resolvePromise(undefined)
        }
        socket.on('message', onMessage)
        if (!safeSend(socket, payload, rinfo.port, rinfo.address)) {
          clearInterval(timer)
          socket.off('message', onMessage)
          rejectPromise(new Error('TFTP 服务已停止'))
        }
      })
      offset += BLOCK
      block += 1
      if (chunk.length < BLOCK) {
        emit('tftp://log', { text: `已发送 ${offset - BLOCK + chunk.length} 字节`, level: 'info' })
        break
      }
    }
  }

  async function receiveFile(socket, rinfo, target) {
    await mkdir(dirname(target), { recursive: true })
    const chunks = []
    let expected = 1
    for (;;) {
      safeSend(socket, packet(ACK, expected - 1), rinfo.port, rinfo.address)
      const message = await new Promise((resolvePromise, rejectPromise) => {
        let attempt = 0
        const timer = setInterval(() => {
          attempt += 1
          if (attempt >= RETRIES) {
            clearInterval(timer)
            socket.off('message', onMessage)
            rejectPromise(new Error('等待数据超时'))
            return
          }
          if (!safeSend(socket, packet(ACK, expected - 1), rinfo.port, rinfo.address)) {
            clearInterval(timer)
            socket.off('message', onMessage)
            rejectPromise(new Error('TFTP 服务已停止'))
          }
        }, TIMEOUT)
        const onMessage = (incoming) => {
          if (incoming.readUInt16BE(0) !== DATA) return
          if (incoming.readUInt16BE(2) !== (expected & 0xffff)) return
          clearInterval(timer)
          socket.off('message', onMessage)
          resolvePromise(incoming)
        }
        socket.on('message', onMessage)
      })
      chunks.push(message.subarray(4))
      expected += 1
      if (message.length - 4 < BLOCK) break
    }
    const data = Buffer.concat(chunks)
    await writeFile(target, data)
    safeSend(socket, packet(ACK, (expected - 1) & 0xffff), rinfo.port, rinfo.address)
    emit('tftp://log', { text: `已接收 ${data.length} 字节 → ${target}`, level: 'info' })
  }

  async function stopServer() {
    if (!server) return null
    const current = server
    server = null
    try {
      await new Promise((resolvePromise) => current.socket.close(resolvePromise))
    } catch {
      /* already closed */
    }
    const state = {
      running: false,
      root: current.state.root,
      port: current.state.port,
      allowWrite: current.state.allowWrite,
    }
    emit('tftp://state', state)
    return state
  }

  return {
    put,
    get,
    startServer,
    stopServer,
    state() {
      return server ? { ...server.state } : { running: false, root: null, port: null, allowWrite: false }
    },
    async fileSize(path) {
      return (await stat(String(path))).size
    },
  }
}
