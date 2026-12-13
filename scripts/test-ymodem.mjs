/**
 * Unit test for the YMODEM sender against an in-memory receiver.
 *
 *   node scripts/test-ymodem.mjs
 */
import { crc16, sendYmodem } from '../kdock/host/ymodem.mjs'

const ACK = 0x06
const NAK = 0x15
const EOT = 0x04
const C = 0x43
const SOH = 0x01
const STX = 0x02

let passed = 0
let failed = 0
function check(name, condition, detail = '') {
  if (condition) {
    passed += 1
    console.log(`  ok   ${name}`)
  } else {
    failed += 1
    console.log(`  FAIL ${name} ${detail}`)
  }
}

/** In-memory YMODEM receiver. */
function createReceiver({ dropFirst = 0 } = {}) {
  const received = []
  const pending = []
  let waiting = null
  let parser = Buffer.alloc(0)
  let expectedSeq = 1
  let headerName = ''
  let headerSize = 0
  let dropsLeft = dropFirst

  function pushByte(byte) {
    if (waiting) {
      const handler = waiting
      waiting = null
      handler(byte)
      return
    }
    pending.push(byte)
  }

  const io = {
    waitFor(bytes, timeout) {
      return new Promise((resolve) => {
        while (pending.length > 0) {
          const byte = pending.shift()
          if (bytes.includes(byte)) {
            resolve(byte)
            return
          }
        }
        const timer = setTimeout(() => {
          if (waiting === handler) waiting = null
          resolve(null)
        }, timeout)
        function handler(byte) {
          if (!bytes.includes(byte)) {
            pending.push(byte)
            return
          }
          clearTimeout(timer)
          resolve(byte)
        }
        waiting = handler
      })
    },
    write(bytes) {
      if (bytes.length === 1 && bytes[0] === EOT) {
        pushByte(ACK)
        return
      }
      parser = Buffer.concat([parser, bytes])
      for (;;) {
        const consumed = handleFrame(parser)
        if (!consumed) break
        parser = parser.subarray(consumed)
      }
    },
  }

  function handleFrame(buffer) {
    if (buffer.length < 5) return false
    const start = buffer[0]
    if (start !== SOH && start !== STX) return false
    const size = start === SOH ? 128 : 1024
    const total = 3 + size + 2
    if (buffer.length < total) return false
    const sequence = buffer[1]
    const complement = buffer[2]
    if ((sequence ^ complement) !== 0xff) {
      pushByte(NAK)
      return total
    }
    const payload = buffer.subarray(3, 3 + size)
    const expectedCrc = (buffer[3 + size] << 8) | buffer[4 + size]
    if (crc16(payload) !== expectedCrc) {
      pushByte(NAK)
      return total
    }
    if (sequence === 0) {
      const nul = payload.indexOf(0)
      headerName = payload.subarray(0, nul).toString('utf8')
      const rest = payload.subarray(nul + 1).toString('utf8')
      headerSize = Number(/(\d+)/.exec(rest)?.[1] ?? 0)
      pushByte(ACK)
      pushByte(C)
    } else if (dropsLeft > 0) {
      dropsLeft -= 1
      pushByte(NAK)
    } else if (sequence === expectedSeq) {
      received.push(Buffer.from(payload))
      expectedSeq = (expectedSeq + 1) & 0xff
      pushByte(ACK)
    } else {
      pushByte(NAK)
    }
    return total
  }

  setImmediate(() => pushByte(C))

  return {
    io,
    result() {
      return { name: headerName, size: headerSize, data: Buffer.concat(received) }
    },
  }
}

async function runCase(name, data, dropFirst = 0) {
  console.log(`ymodem: ${name}`)
  const receiver = createReceiver({ dropFirst })
  const progress = []
  await sendYmodem({
    name: 'app.fw',
    data,
    io: receiver.io,
    onProgress: (value) => progress.push(value),
    blockDelay: 0,
  })
  const result = receiver.result()
  check('file name', result.name === 'app.fw', result.name)
  check('declared size', result.size === data.length, `${result.size} vs ${data.length}`)
  check('payload identical', result.data.subarray(0, data.length).equals(data), `${result.data.length} bytes`)
  check('progress reached 1', progress.at(-1) === 1, JSON.stringify(progress.at(-1)))
}

const small = Buffer.from('KDock firmware payload — 中文也在里面')
const exact = Buffer.alloc(2048)
for (let index = 0; index < exact.length; index += 1) exact[index] = index & 0xff
const large = Buffer.alloc(5000)
for (let index = 0; index < large.length; index += 1) large[index] = (index * 7) & 0xff

await runCase('small file', small)
await runCase('exact 2 KiB (needs empty tail)', exact)
await runCase('5 KiB with one NAK', large, 1)

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
