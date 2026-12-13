/**
 * Integration test for the serial .fw upgrade flow.
 *
 * A mock device speaks the KDock shell prompt and YMODEM over TCP; the test
 * opens a real KDock TCP link, sends a generated .fw package through
 * `start_upgrade`, and checks progress events and the bytes the device got.
 *
 *   node scripts/test-ota.mjs http://127.0.0.1:43134
 *
 * The Host must run with KDOCK_OTA_ALLOW_TCP=1 (test-only override: production
 * serial upgrades use the same YMODEM state machine over the serial relay).
 */
import * as net from 'node:net'
import { makeFirmware } from '../kdock/host/firmware.mjs'
import { crc16 } from '../kdock/host/ymodem.mjs'

const base = process.argv[2] || 'http://127.0.0.1:43134'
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

async function invoke(cmd, args = {}) {
  const response = await fetch(`${base}/kdock/api/invoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cmd, args }),
  })
  const body = await response.json()
  if (!body.ok) throw new Error(body.error)
  return body.value
}

/** Mock device: shell prompt + YMODEM receiver over one TCP socket. */
function startMockDevice() {
  let headerName = ''
  let headerSize = 0
  const payload = []
  let phase = 'shell'
  let text = ''
  let ymodem = Buffer.alloc(0)

  const server = net.createServer((socket) => {
    socket.write('cshell> ')
    socket.on('data', (chunk) => {
      if (phase === 'ymodem') {
        ymodem = Buffer.concat([ymodem, chunk])
        for (;;) {
          if (ymodem.length === 0) return
          if (ymodem[0] === 0x04) {
            ymodem = ymodem.subarray(1)
            socket.write(Buffer.from([0x06]))
            phase = 'uploaded'
            setTimeout(() => {
              socket.write('\r\nupload: ok\r\ncshell> ')
              phase = 'upgrade'
              text = ''
            }, 80)
            return
          }
          if (ymodem[0] !== 0x01 && ymodem[0] !== 0x02) {
            ymodem = ymodem.subarray(1)
            continue
          }
          const size = ymodem[0] === 0x01 ? 128 : 1024
          const total = 3 + size + 2
          if (ymodem.length < total) return
          const frame = ymodem.subarray(0, total)
          ymodem = ymodem.subarray(total)
          const sequence = frame[1]
          const complement = frame[2]
          if ((sequence ^ complement) !== 0xff) {
            socket.write(Buffer.from([0x15]))
            continue
          }
          const body = frame.subarray(3, 3 + size)
          const expected = (frame[3 + size] << 8) | frame[4 + size]
          if (crc16(body) !== expected) {
            socket.write(Buffer.from([0x15]))
            continue
          }
          if (sequence === 0) {
            const nul = body.indexOf(0)
            headerName = body.subarray(0, nul).toString('utf8')
            headerSize = Number(/(\d+)/.exec(body.subarray(nul + 1).toString('utf8'))?.[1] ?? 0)
            socket.write(Buffer.from([0x06]))
            setTimeout(() => socket.write('C'), 20)
          } else {
            payload.push(Buffer.from(body))
            socket.write(Buffer.from([0x06]))
          }
        }
      }
      text += chunk.toString('utf8')
      if (phase === 'shell' && text.includes('upload firmware')) {
        text = ''
        phase = 'ymodem'
        socket.write('\r\nupload -> waiting for YMODEM\r\n')
        setTimeout(() => socket.write('C'), 100)
        return
      }
      if (phase === 'upgrade' && text.includes('upgrade ')) {
        text = ''
        socket.write('\r\nupgrade: flashing ...\r\n')
        setTimeout(() => socket.write('upgrade: ok, rebooting\r\n'), 1500)
      }
    })
  })

  return {
    listen: () =>
      new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve(server.address().port))
      }),
    result: () => ({ name: headerName, size: headerSize, data: Buffer.concat(payload) }),
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function main() {
  const mock = startMockDevice()
  const port = await mock.listen()
  const payload = Buffer.alloc(4096)
  for (let index = 0; index < payload.length; index += 1) payload[index] = (index * 13) & 0xff
  const fw = makeFirmware(payload, { version: '2.1.0', board: 'PD_HW', note: 'ota test' })

  console.log('ota: open link')
  await invoke('open_transport', {
    endpoint: { mode: 'tcp_client', host: '127.0.0.1', port },
    slot_id: 1,
  })

  console.log('ota: start upgrade')
  const startedAt = Date.now()
  const result = await invoke('start_upgrade', { name: 'app.fw', data: [...fw], slot_id: 1 })
  const elapsed = Date.now() - startedAt
  console.log('  upgrade returned:', JSON.stringify(result), `${elapsed} ms`)
  const state = await invoke('upgrade_state')
  check('upgrade reached 100%', state.percent === 100, JSON.stringify(state))
  check('upgrade not running', state.running === false)
  const mockResult = mock.result()
  check('device got file name', /app\.fw$/.test(mockResult.name), mockResult.name)
  check('device got declared size', mockResult.size === fw.length, String(mockResult.size))
  check('device payload matches', mockResult.data.subarray(0, fw.length).equals(fw), `${mockResult.data.length} bytes`)
  await invoke('close_transport', { slot_id: 1 })
  await mock.close()
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed === 0 ? 0 : 1
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

