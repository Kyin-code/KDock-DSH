/**
 * Minimal RFB 3.8 server for testing the VNC bridge: no auth, one desktop,
 * RAW frames with four coloured quadrants, CopyRect and DesktopSize support.
 */
import * as net from 'node:net'

export function startMockVnc({ width = 64, height = 48 } = {}) {
  const state = {
    pointers: [],
    keys: [],
    requests: 0,
    updatesSent: 0,
    clientVersion: '',
    encodings: [],
    pixelFormat: null,
    name: 'mock-desktop',
  }

  function frameBuffer() {
    const data = Buffer.alloc(width * height * 4)
    const quadW = width / 2
    const quadH = height / 2
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4
        const left = x < quadW
        const top = y < quadH
        // BGRA order in the wire (we negotiate shifts R=16,G=8,B=0)
        const color = top ? (left ? [0, 0, 200] : [0, 180, 0]) : left ? [200, 0, 0] : [230, 230, 230]
        data[offset] = color[0]
        data[offset + 1] = color[1]
        data[offset + 2] = color[2]
        data[offset + 3] = 255
      }
    }
    return data
  }

  const server = net.createServer((socket) => {
    socket.on('error', () => {})
    let buffer = Buffer.alloc(0)
    let notify = null
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      if (notify) notify()
    })
    async function take(count, timeout = 5000) {
      const deadline = Date.now() + timeout
      while (buffer.length < count) {
        if (Date.now() > deadline) throw new Error('mock timeout')
        await new Promise((resolve) => {
          notify = () => {
            notify = null
            resolve()
          }
        })
      }
      const out = buffer.subarray(0, count)
      buffer = buffer.subarray(count)
      return out
    }

    ;(async () => {
      try {
        socket.write('RFB 003.008\n')
        state.clientVersion = (await take(12)).toString('ascii').trim()
        socket.write(Buffer.from([1, 1])) // one security type: None
        await take(1)
        const ok = Buffer.alloc(4)
        socket.write(ok)
        await take(1) // ClientInit
        const init = Buffer.alloc(24)
        init.writeUInt16BE(width, 0)
        init.writeUInt16BE(height, 2)
        init[4] = 32
        init[5] = 24
        init[6] = 0
        init[7] = 1
        init.writeUInt16BE(255, 8)
        init.writeUInt16BE(255, 10)
        init.writeUInt16BE(255, 12)
        init[14] = 16
        init[15] = 8
        init[16] = 0
        const name = Buffer.from(state.name, 'utf8')
        init.writeUInt32BE(name.length, 20)
        socket.write(Buffer.concat([init, name]))

        for (;;) {
          const type = (await take(1))[0]
          if (type === 0) {
            const message = await take(19)
            state.pixelFormat = [...message.subarray(3, 19)]
          } else if (type === 2) {
            const head = await take(3)
            const count = head.readUInt16BE(1)
            const body = await take(count * 4)
            const encodings = []
            for (let index = 0; index < count; index += 1) encodings.push(body.readInt32BE(index * 4))
            state.encodings = encodings
          } else if (type === 3) {
            await take(9)
            state.requests += 1
            if (state.updatesSent === 0) {
              const pixels = frameBuffer()
              const header = Buffer.alloc(16)
              header[0] = 0
              header.writeUInt16BE(1, 2)
              header.writeUInt16BE(0, 4)
              header.writeUInt16BE(0, 6)
              header.writeUInt16BE(width, 8)
              header.writeUInt16BE(height, 10)
              header.writeInt32BE(0, 12)
              socket.write(Buffer.concat([header, pixels]))
              state.updatesSent += 1
            } else if (state.updatesSent === 1) {
              const header = Buffer.alloc(16)
              header[0] = 0
              header.writeUInt16BE(1, 2)
              header.writeUInt16BE(0, 4)
              header.writeUInt16BE(0, 6)
              header.writeUInt16BE(8, 8)
              header.writeUInt16BE(8, 10)
              header.writeInt32BE(1, 12)
              const source = Buffer.alloc(4)
              source.writeUInt16BE(4, 0)
              source.writeUInt16BE(4, 2)
              socket.write(Buffer.concat([header, source]))
              state.updatesSent += 1
            } else {
              const empty = Buffer.alloc(4)
              empty[0] = 0
              empty.writeUInt16BE(0, 2)
              socket.write(empty)
            }
          } else if (type === 4) {
            const body = await take(7)
            state.keys.push({ down: body[0] === 1, keysym: body.readUInt32BE(3) })
          } else if (type === 5) {
            const body = await take(5)
            state.pointers.push({ mask: body[0], x: body.readUInt16BE(1), y: body.readUInt16BE(3) })
          } else if (type === 6) {
            const head = await take(7)
            const length = head.readUInt32BE(3)
            if (length) await take(length)
          } else {
            break
          }
        }
      } catch {
        /* client closed */
      }
    })()
  })

  return {
    state,
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))),
    close: () => new Promise((resolve) => server.close(resolve)),
    width,
    height,
  }
}

