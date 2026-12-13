/**
 * Mock device speaking KDock's SVC1/SVR1 service channel.
 *
 * Used by the network upgrade and TCP device-file tests. Implements PING,
 * LIST, OPEN/READ/WRITE/CLOSE, CRC, DELETE, OTA_VERIFY, OTA_APPLY and REBOOT
 * over a shared in-memory file table.
 */
import * as net from 'node:net'
import { crc8 } from '../kdock/host/svc1.mjs'
import { crc32, parseFirmware } from '../kdock/host/firmware.mjs'

export function startMockSvcDevice(initialFiles = {}) {
  const files = new Map(Object.entries(initialFiles))
  const handles = new Map()
  let nextHandle = 1
  const events = []

  function respondFrame(seq, status, data) {
    const body = Buffer.alloc(9 + data.length)
    body.writeUInt16BE(0, 0)
    body.writeUInt16BE(2 + data.length, 2)
    body.writeUInt16BE(seq & 0xffff, 4)
    body.writeInt16BE(status, 6)
    data.copy(body, 8)
    body[body.length - 1] = crc8(body.subarray(0, body.length - 1))
    const out = Buffer.alloc(6 + body.length)
    out.write('SVR1', 0, 'ascii')
    out.writeUInt16BE(body.length, 4)
    body.copy(out, 6)
    return out
  }

  function handleCommand(socket, command, payload, seq) {
    const reply = (status, data) => socket.write(respondFrame(seq, status, data ?? Buffer.alloc(0)))
    try {
      switch (command) {
        case 0x01:
          events.push('PING')
          return reply(0)
        case 0x02: {
          events.push('LIST')
          const lines = []
          for (const [name, data] of files) lines.push(`F ${data.length} ${name.replace(/^\//, '')}`)
          return reply(0, Buffer.from(lines.join('\n'), 'utf8'))
        }
        case 0x04: {
          events.push('OPEN')
          const mode = payload[0]
          const path = payload.subarray(1).toString('utf8')
          if (mode === 0 && !files.has(path)) return reply(2)
          const handle = nextHandle++
          handles.set(handle, { path, buffer: mode === 0 ? Buffer.from(files.get(path)) : Buffer.alloc(0) })
          const data = Buffer.alloc(2)
          data.writeUInt16BE(handle, 0)
          return reply(0, data)
        }
        case 0x05: {
          events.push('WRITE')
          const handle = payload.readUInt16BE(0)
          const offset = payload.readUInt32BE(2)
          const chunk = payload.subarray(6)
          const entry = handles.get(handle)
          if (!entry) return reply(2)
          const end = offset + chunk.length
          if (end > entry.buffer.length) {
            const grown = Buffer.alloc(end)
            entry.buffer.copy(grown, 0)
            entry.buffer = grown
          }
          chunk.copy(entry.buffer, offset)
          const data = Buffer.alloc(4)
          data.writeUInt32BE(chunk.length, 0)
          return reply(0, data)
        }
        case 0x06: {
          events.push('READ')
          const handle = payload.readUInt16BE(0)
          const offset = payload.readUInt32BE(2)
          const length = payload.readUInt16BE(6)
          const entry = handles.get(handle)
          if (!entry) return reply(2)
          return reply(0, entry.buffer.subarray(offset, offset + length))
        }
        case 0x07: {
          events.push('CLOSE')
          const handle = payload.readUInt16BE(0)
          const entry = handles.get(handle)
          if (entry) files.set(entry.path, entry.buffer)
          handles.delete(handle)
          return reply(0)
        }
        case 0x08: {
          events.push('CRC')
          const path = payload.toString('utf8')
          const data = files.get(path)
          if (!data) return reply(2)
          const out = Buffer.alloc(8)
          out.writeUInt32BE(crc32(data), 0)
          out.writeUInt32BE(data.length, 4)
          return reply(0, out)
        }
        case 0x09: {
          events.push('DELETE')
          files.delete(payload.toString('utf8'))
          return reply(0)
        }
        case 0x0c: {
          events.push('OTA_VERIFY')
          const path = payload.toString('utf8')
          const data = files.get(path)
          if (!data) return reply(2)
          try {
            const info = parseFirmware(data, path)
            const out = Buffer.alloc(10)
            out.writeUInt16BE(1, 0)
            out.writeUInt32BE(info.payload_crc32 >>> 0, 2)
            out.writeUInt32BE(info.payload_size >>> 0, 6)
            return reply(0, out)
          } catch (error) {
            return reply(-3)
          }
        }
        case 0x0d:
          events.push('OTA_APPLY')
          return reply(0)
        case 0x0e:
          events.push('REBOOT')
          return reply(0)
        default:
          return reply(1)
      }
    } catch (error) {
      return reply(1)
    }
  }

  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        if (buffer.length < 6) return
        if (buffer.subarray(0, 4).toString('ascii') !== 'SVC1') {
          const index = buffer.indexOf('SVC1')
          if (index < 0) {
            buffer = buffer.subarray(-3)
            return
          }
          buffer = buffer.subarray(index)
          continue
        }
        const length = buffer.readUInt16BE(4)
        if (buffer.length < 6 + length) return
        const frame = buffer.subarray(6, 6 + length)
        buffer = buffer.subarray(6 + length)
        const payloadLength = frame.readUInt16BE(2)
        const seq = frame.readUInt16BE(4)
        if (payloadLength + 7 !== length) continue
        if (crc8(frame.subarray(0, length - 1)) !== frame[length - 1]) continue
        handleCommand(socket, frame[1], frame.subarray(6, 6 + payloadLength), seq)
      }
    })
  })

  return {
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))),
    files,
    events,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}
