/**
 * End-to-end bridge tests against the KDock Host application.
 *
 *   node scripts/test-bridge.mjs http://127.0.0.1:43131
 */
import { createHash } from 'node:crypto'
import { createServer } from 'node:net'
import { createSocket } from 'node:dgram'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const base = process.argv[2] || 'http://127.0.0.1:43131'
let passed = 0
let failed = 0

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

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1
    console.log(`  ok   ${name}`)
  } else {
    failed += 1
    console.log(`  FAIL ${name} ${detail}`)
  }
}

async function main() {
  console.log('link: TCP client')
  const echo = createServer((socket) => {
    socket.on('data', (chunk) => socket.write(chunk))
  })
  await new Promise((resolve) => echo.listen(0, '127.0.0.1', resolve))
  const echoPort = echo.address().port

  const events = []
  const controller = new AbortController()
  const sse = fetch(`${base}/kdock/api/events`, { signal: controller.signal }).then(async (response) => {
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const parts = buffer.split('\n\n')
      buffer = parts.pop() ?? ''
      for (const part of parts) {
        const line = part.split('\n').find((row) => row.startsWith('data: '))
        if (!line) continue
        try {
          events.push(JSON.parse(line.slice(6)))
        } catch {
          /* comment frame */
        }
      }
    }
  })
  await new Promise((resolve) => setTimeout(resolve, 250))

  const opened = await invoke('open_transport', {
    endpoint: { mode: 'tcp_client', host: '127.0.0.1', port: echoPort },
    slot_id: 1,
  })
  check('open_transport returns a message', typeof opened === 'string' && opened.length > 0, opened)
  const ack = await invoke('write_data', { payload: 'hello kdock\r\n', mode: 'text', line_ending: 'CRLF', slot_id: 1 })
  check('write_data ack bytes', ack.bytes === 13, JSON.stringify(ack))
  check('write_data hex', ack.hex === '68 65 6C 6C 6F 20 6B 64 6F 63 6B 0D 0A', ack.hex)
  check('write_data ascii', ack.ascii === 'hello kdock..', ack.ascii)

  const deadline = Date.now() + 3000
  while (Date.now() < deadline && !events.some((frame) => frame.event === 'link://data')) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const dataEvent = events.find((frame) => frame.event === 'link://data')
  check('received link://data', !!dataEvent, 'no event')
  check('echo payload matches', dataEvent?.payload?.text === 'hello kdock\r\n', JSON.stringify(dataEvent?.payload))

  await new Promise((resolve) => setTimeout(resolve, 100))
  const stats = await invoke('get_stats', { slot_id: 1 })
  check('stats connected', stats.connected === true)
  check('stats rx bytes', stats.rx_bytes === 13, String(stats.rx_bytes))
  check('stats tx chars', stats.tx_chars === 13, String(stats.tx_chars))
  const log = await invoke('get_log', { slot_id: 1 })
  check('log has rx + tx', log.filter((line) => line.dir === 'RX').length === 1 && log.some((line) => line.dir === 'TX'))

  const digestPath = join(await mkdtemp(join(tmpdir(), 'kdock-test-')), 'digest.bin')
  await writeFile(digestPath, '123456789')
  const digest = await invoke('file_digest', { path: digestPath })
  check('crc32 123456789', digest.crc32 === 'CBF43926', digest.crc32)
  check('sha256 123456789', digest.sha256 === createHash('sha256').update('123456789').digest('hex'))
  check('crc16 ccitt', digest.crc16Ccitt === '29B1', digest.crc16Ccitt)
  check('crc16 modbus', digest.crc16Modbus === '4B37', digest.crc16Modbus)
  const text = await invoke('file_read_text', { path: digestPath })
  check('file_read_text utf8', text.text === '123456789' && text.utf8 === true && text.bytes === 9)
  await rm(digestPath, { force: true })

  const closed = await invoke('close_transport', { slot_id: 1 })
  check('close_transport', typeof closed === 'string')
  await new Promise((resolve) => echo.close(resolve))

  console.log('link: UDP')
  const udpEcho = createSocket('udp4')
  await new Promise((resolve) => udpEcho.bind(0, '127.0.0.1', resolve))
  const udpPort = udpEcho.address().port
  udpEcho.on('message', (message, rinfo) => udpEcho.send(message, rinfo.port, rinfo.address))
  await invoke('open_transport', {
    endpoint: { mode: 'udp', local_port: 0, remote_host: '127.0.0.1', remote_port: udpPort },
    slot_id: 2,
  })
  const udpAck = await invoke('write_data', { payload: 'a1 b2 c3', mode: 'hex', line_ending: 'NONE', slot_id: 2 })
  check('udp hex write', udpAck.bytes === 3, JSON.stringify(udpAck))
  const udpDeadline = Date.now() + 3000
  while (Date.now() < udpDeadline && !events.some((frame) => frame.event === 'link://data' && frame.payload.slot_id === 2)) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const udpEvent = events.find((frame) => frame.event === 'link://data' && frame.payload.slot_id === 2)
  check('udp echo received', udpEvent?.payload?.hex === 'A1 B2 C3', JSON.stringify(udpEvent?.payload))
  await invoke('close_transport', { slot_id: 2 })
  await new Promise((resolve) => udpEcho.close(resolve))

  console.log('link: error paths')
  let serialError = ''
  try {
    await invoke('open_transport', {
      endpoint: { mode: 'serial', port: 'COM99', config: { baud: 115200, data_bits: 'eight', stop_bits: 'one', parity: 'none', flow_control: 'none' } },
      slot_id: 3,
    })
  } catch (error) {
    serialError = error.message
  }
  check('serial failure is reported', serialError.length > 0, serialError)

  let sshError = ''
  try {
    await invoke('open_transport', {
      endpoint: { mode: 'ssh', host: '127.0.0.1', port: 1, user: 'nobody' },
      slot_id: 4,
    })
  } catch (error) {
    sshError = error.message
  }
  check('ssh failure is reported', sshError.length > 0, sshError)

  console.log('prefs / files')
  const prefs = await invoke('ui_prefs_get')
  check('prefs is object', prefs && typeof prefs === 'object')
  await invoke('ui_prefs_set', { prefs: { ...prefs, kdockTest: 'yes' } })
  const next = await invoke('ui_prefs_get')
  check('prefs roundtrip', next.kdockTest === 'yes')

  const ping = await invoke('dsh_ping')
  check('dsh_ping', ping.ok === true)

  controller.abort()
  await sse.catch(() => {})
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed === 0 ? 0 : 1
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

