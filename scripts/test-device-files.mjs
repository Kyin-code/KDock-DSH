/**
 * Integration test for KDock device file transfer over a link.
 *
 * A mock device speaks KDock's cshell `ls` / `get ... -t base64` /
 * `put ... -t base64` protocol over TCP. The Host must run with
 * KDOCK_DEVICE_FILES_ALLOW_TCP=1 (test-only override; production device files
 * use the serial link).
 *
 *   node scripts/test-device-files.mjs http://127.0.0.1:43135
 */
import * as net from 'node:net'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from '../kdock/host/firmware.mjs'

const base = process.argv[2] || 'http://127.0.0.1:43135'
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

const FILES = {
  'app.bin': Buffer.from('mock device firmware image 鈥?KDock files test'),
  'readme.txt': Buffer.from('hello from the mock device shell'),
}

function startMockDevice() {
  const uploaded = new Map()
  const server = net.createServer((socket) => {
    let text = ''
    let putMode = null
    let putBuffer = ''
    socket.write('cshell> ')
    socket.on('data', (chunk) => {
      const incoming = chunk.toString('utf8')
      if (putMode) {
        putBuffer += incoming
        const end = putBuffer.indexOf('\r\nend\r\n')
        if (end < 0) {
          const looseEnd = putBuffer.indexOf('end\r\n')
          if (looseEnd < 0) return
          const encoded = putBuffer.slice(0, looseEnd)
          uploaded.set(putMode, Buffer.from(encoded.replace(/\s+/g, ''), 'base64'))
          putBuffer = ''
          putMode = null
          socket.write('put: ok\r\ncshell> ')
          return
        }
        uploaded.set(putMode, Buffer.from(putBuffer.slice(0, end).replace(/\s+/g, ''), 'base64'))
        putBuffer = ''
        putMode = null
        socket.write('put: ok\r\ncshell> ')
        return
      }
      text += incoming
      for (;;) {
        const newline = text.search(/\r\n|\r|\n/)
        if (newline < 0) return
        const line = text.slice(0, newline).trim()
        text = text.slice(newline).replace(/^(\r\n|\r|\n)/, '')
        if (!line) continue
        handle(line)
      }
    })
    function handle(line) {
      if (line.startsWith('ls')) {
        socket.write('DIR 0 firmware\r\n')
        for (const [name, bytes] of Object.entries(FILES)) socket.write(`FILE ${bytes.length} ${name}\r\n`)
        socket.write('cshell> ')
        return
      }
      const get = /^get (\S+) -t base64$/.exec(line)
      if (get) {
        const name = get[1].replace(/^\//, '')
        const data = FILES[name]
        if (!data) {
          socket.write('get: cannot open\r\ncshell> ')
          return
        }
        socket.write(`get: /${name} (${data.length} bytes)\r\n`)
        const encoded = data.toString('base64')
        for (let offset = 0; offset < encoded.length; offset += 76) socket.write(`${encoded.slice(offset, offset + 76)}\r\n`)
        socket.write('end\r\n')
        socket.write(`get: region crc32=${crc32(data).toString(16).toUpperCase().padStart(8, '0')}\r\ncshell> `)
        return
      }
      const put = /^put (\S+) -t base64 -s (\d+)$/.exec(line)
      if (put) {
        putMode = put[1].replace(/^\//, '')
        putBuffer = ''
        socket.write('paste base64\r\n')
        return
      }
      socket.write(`unknown command: ${line}\r\ncshell> `)
    }
  })
  return {
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))),
    uploaded,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function main() {
  const mock = startMockDevice()
  const port = await mock.listen()
  await invoke('open_transport', {
    endpoint: { mode: 'tcp_client', host: '127.0.0.1', port },
    slot_id: 1,
  })

  console.log('device files: list')
  const entries = await invoke('device_list', { path: '/', slot_id: 1 })
  check('list has firmware dir', entries.some((row) => row.name === 'firmware' && row.is_dir === true), JSON.stringify(entries))
  check('list has app.bin', entries.some((row) => row.name === 'app.bin' && row.size === FILES['app.bin'].length), JSON.stringify(entries))

  console.log('device files: pull')
  const local = await mkdtemp(join(tmpdir(), 'kdock-device-'))
  const pulled = await invoke('device_pull', { path: '/app.bin', save_to: join(local, 'app.bin'), slot_id: 1 })
  check('pull bytes', pulled.bytes === FILES['app.bin'].length, JSON.stringify(pulled))
  check('pull crc32', pulled.crc32 === crc32(FILES['app.bin']), `${pulled.crc32}`)
  check('pull content', (await readFile(join(local, 'app.bin'))).equals(FILES['app.bin']))

  console.log('device files: upload')
  const payload = Buffer.from('uploaded through the mock cshell 鈥?涓枃鍐呭')
  const uploadedBytes = await invoke('device_upload', { path: '/upload.bin', data: [...payload], slot_id: 1 })
  check('upload returns size', uploadedBytes === payload.length, String(uploadedBytes))
  check('device received upload', mock.uploaded.get('upload.bin')?.equals(payload) === true)

  await invoke('close_transport', { slot_id: 1 })
  await rm(local, { recursive: true, force: true })
  await mock.close()
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed === 0 ? 0 : 1
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

