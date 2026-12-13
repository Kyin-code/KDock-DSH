/**
 * Integration test for SVC1: device files over TCP and the network .fw upgrade.
 *
 *   node scripts/test-svc.mjs http://127.0.0.1:43139
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeFirmware, crc32 } from '../kdock/host/firmware.mjs'
import { startMockSvcDevice } from './mock-svc-device.mjs'

const base = process.argv[2] || 'http://127.0.0.1:43139'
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

async function main() {
  const readme = Buffer.from('service channel readme — KDock SVC1')
  const mock = startMockSvcDevice({ '/readme.bin': readme })
  const port = await mock.listen()
  await invoke('open_transport', { endpoint: { mode: 'tcp_client', host: '127.0.0.1', port }, slot_id: 1 })

  console.log('svc1: device files')
  const entries = await invoke('device_list', { path: '/', slot_id: 1 })
  check('list has readme.bin', entries.some((row) => row.name === 'readme.bin' && row.size === readme.length), JSON.stringify(entries))

  const local = await mkdtemp(join(tmpdir(), 'kdock-svc-'))
  const pulled = await invoke('device_pull', { path: '/readme.bin', save_to: join(local, 'readme.bin'), slot_id: 1 })
  check('pull bytes', pulled.bytes === readme.length, JSON.stringify(pulled))
  check('pull crc', pulled.crc32 === crc32(readme), String(pulled.crc32))
  check('pull content', (await readFile(join(local, 'readme.bin'))).equals(readme))

  const upload = Buffer.from('uploaded over SVC1 — 中文也行')
  const bytes = await invoke('device_upload', { path: '/upload.bin', data: [...upload], slot_id: 1 })
  check('upload bytes', bytes === upload.length, String(bytes))
  check('device stored upload', mock.files.get('/upload.bin')?.equals(upload) === true)

  console.log('svc1: network firmware upgrade')
  const payload = Buffer.alloc(3000)
  for (let index = 0; index < payload.length; index += 1) payload[index] = (index * 7) & 0xff
  const fw = makeFirmware(payload, { version: '3.0.1', board: 'PD_HW', note: 'svc ota' })
  const started = Date.now()
  const result = await invoke('start_upgrade', { name: 'app.fw', data: [...fw], slot_id: 1 })
  const elapsed = Date.now() - started
  console.log('  upgrade returned:', JSON.stringify(result), `${elapsed} ms`)
  const state = await invoke('upgrade_state')
  check('upgrade reached 100', state.percent === 100, JSON.stringify(state))
  check('upgrade reported svc1', result.transport === 'svc1', JSON.stringify(result))
  const stored = mock.files.get('/firmware/app.fw')
  check('device stored firmware', stored?.equals(fw) === true, `${stored?.length ?? 0} bytes`)
  for (const step of ['OTA_VERIFY', 'OTA_APPLY', 'REBOOT', 'PING']) {
    check(`device saw ${step}`, mock.events.includes(step), JSON.stringify(mock.events))
  }

  await invoke('close_transport', { slot_id: 1 })
  await rm(local, { recursive: true, force: true })
  await mock.close()
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed === 0 ? 0 : 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
