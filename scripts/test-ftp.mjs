/**
 * End-to-end test for the KDock Files page bridge: a tiny in-process FTP
 * server exercises netfs_open/list/get/put/mkdir/rename/delete, and the built-in
 * TFTP server exercises the TFTP branch of the same commands.
 *
 *   node scripts/test-ftp.mjs http://127.0.0.1:43129
 */
import * as net from 'node:net'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const base = process.argv[2] || 'http://127.0.0.1:43129'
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

/** Minimal MLSD-capable FTP server over a local directory. */
export async function startFtpServer(root) {
  const control = net.createServer()
  await new Promise((resolve) => control.listen(0, '127.0.0.1', resolve))
  const serverPort = control.address().port

  control.on('connection', (socket) => {
    let cwd = '/'
    let dataServer = null
    let dataReady = null
    let pending = []
    let renameFrom = null
    socket.setEncoding('utf8')
    socket.write('220 kdock test ftp\r\n')
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk
      let index
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        handle(line)
      }
    })
    const reply = (text) => socket.write(`${text}\r\n`)
    const pathOf = (value) => join(root, value.replace(/^\/+/, ''))
    async function handle(line) {
      const [verbRaw, ...rest] = line.split(' ')
      const verb = verbRaw.toUpperCase()
      const argument = rest.join(' ')
      if (process.env.FTP_TEST_DEBUG) console.log('  srv <', line)
      switch (verb) {
        case 'USER':
          return reply('331 password please')
        case 'PASS':
          return reply('230 logged in')
        case 'OPTS':
          return reply('200 ok')
        case 'FEAT':
          return reply('211-Features:\r\n MLSD\r\n SIZE\r\n211 End')
        case 'TYPE':
          return reply('200 binary')
        case 'SYST':
          return reply('215 UNIX')
        case 'PWD':
          return reply('257 "/"')
        case 'CWD':
          cwd = argument || '/'
          return reply('250 ok')
        case 'EPSV': {
          await openData()
          return reply(`229 Entering Extended Passive Mode (|||${dataServer.address().port}|)`)
        }
        case 'PASV': {
          await openData()
          const port = dataServer.address().port
          return reply(`227 Entering Passive Mode (127,0,0,1,${port >> 8},${port & 255})`)
        }
        case 'MLSD': {
          const target = argument && argument !== '/' ? pathOf(argument) : root
          const entries = await listEntries(target)
          reply('150 here comes the directory listing')
          await sendData(entries.join(''))
          return reply('226 done')
        }
        case 'LIST': {
          const target = argument && argument !== '/' ? pathOf(argument) : root
          const entries = await listEntries(target)
          const rows = entries.map((row) => {
            const name = row.split(';').pop().trim()
            const dir = row.includes('type=dir')
            const size = /size=(\d+)/.exec(row)?.[1] ?? '0'
            return `${dir ? 'd' : '-'}rw-r--r-- 1 owner group ${size} Jan 01 2024 ${name}\r\n`
          })
          reply('150 here comes the directory listing')
          await sendData(rows.join(''))
          return reply('226 done')
        }
        case 'SIZE': {
          try {
            const data = await readFile(pathOf(argument))
            return reply(`213 ${data.length}`)
          } catch {
            return reply('550 no such file')
          }
        }
        case 'RETR': {
          try {
            const data = await readFile(pathOf(argument))
            reply('150 opening data connection')
            await sendData(data)
            return reply('226 transfer complete')
          } catch {
            return reply('550 no such file')
          }
        }
        case 'STOR': {
          reply('150 ready')
          const data = await receiveData()
          await writeFile(pathOf(argument), data)
          return reply('226 stored')
        }
        case 'MKD': {
          const { mkdir } = await import('node:fs/promises')
          await mkdir(pathOf(argument), { recursive: true })
          return reply(`257 "${argument}" created`)
        }
        case 'RMD':
        case 'DELE': {
          const { rm } = await import('node:fs/promises')
          await rm(pathOf(argument), { force: true, recursive: verb === 'RMD' })
          return reply('250 removed')
        }
        case 'RNFR':
          renameFrom = pathOf(argument)
          return reply('350 ready for destination')
        case 'RNTO': {
          const { rename } = await import('node:fs/promises')
          await rename(renameFrom, pathOf(argument))
          return reply('250 renamed')
        }
        case 'QUIT':
          reply('221 bye')
          return socket.end()
        default:
          return reply('502 not implemented')
      }
    }
    async function openData() {
      dataServer = net.createServer()
      dataReady = new Promise((resolve) => {
        dataServer.once('connection', resolve)
      })
      await new Promise((resolve) => dataServer.listen(0, '127.0.0.1', resolve))
    }
    async function sendData(data) {
      const dataSocket = await dataReady
      await new Promise((resolve) => dataSocket.end(data, resolve))
      dataServer.close()
    }
    async function receiveData() {
      const dataSocket = await dataReady
      return new Promise((resolve) => {
        const chunks = []
        dataSocket.on('data', (chunk) => chunks.push(chunk))
        dataSocket.on('end', () => {
          dataServer.close()
          resolve(Buffer.concat(chunks))
        })
      })
    }
  })

  async function listEntries(dir) {
    const { readdir, stat } = await import('node:fs/promises')
    const rows = []
    for (const name of await readdir(dir)) {
      const info = await stat(join(dir, name))
      const stamp = info.mtime.toISOString().replace(/[-:T]/g, '').slice(0, 14)
      rows.push(`type=${info.isDirectory() ? 'dir' : 'file'};size=${info.size};modify=${stamp}; ${name}\r\n`)
    }
    return rows
  }

  return {
    port: serverPort,
    close: () => new Promise((resolve) => control.close(resolve)),
  }
}

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'kdock-ftp-'))
  await writeFile(join(root, 'readme.txt'), 'hello ftp from kdock')
  const local = await mkdtemp(join(tmpdir(), 'kdock-ftp-local-'))
  const server = await startFtpServer(root)
  console.log('ftp: session, listing, transfer')

  const opened = await invoke('netfs_open', {
    proto: 'ftp',
    host: '127.0.0.1',
    port: server.port,
    user: 'kdock',
    password: 'secret',
  })
  check('netfs_open returns id and label', typeof opened.id === 'number' && /FTP/.test(opened.label), JSON.stringify(opened))
  const id = opened.id

  const entries = await invoke('netfs_list', { id, path: '/' })
  check('netfs_list has readme.txt', entries.some((row) => row.name === 'readme.txt' && row.is_dir === false), JSON.stringify(entries))

  const stat = await invoke('netfs_stat', { id, path: '/readme.txt' })
  check('netfs_stat size', stat.size === 20, JSON.stringify(stat))

  const downloaded = await invoke('netfs_get', { id, path: '/readme.txt', save_to: join(local, 'readme.txt') })
  check('netfs_get bytes', downloaded.bytes === 20, JSON.stringify(downloaded))
  check('netfs_get content', (await readFile(join(local, 'readme.txt'), 'utf8')) === 'hello ftp from kdock')

  const upload = Buffer.from('uploaded from the KDock panel')
  const put = await invoke('netfs_put', { id, path: '/upload.bin', data: [...upload] })
  check('netfs_put bytes', put.bytes === upload.length, JSON.stringify(put))
  check('netfs_put content', (await readFile(join(root, 'upload.bin'))).equals(upload))

  await invoke('netfs_mkdir', { id, path: '/sub' })
  await invoke('netfs_rename', { id, from: '/upload.bin', to: '/sub/upload.bin' })
  check('netfs_rename moved file', (await readFile(join(root, 'sub/upload.bin'))).equals(upload))
  await invoke('netfs_delete', { id, path: '/sub/upload.bin', is_dir: false })
  await invoke('netfs_delete', { id, path: '/sub', is_dir: true })
  const sessions = await invoke('netfs_sessions')
  check('netfs_sessions lists session', sessions.some((row) => row.id === id))
  await invoke('netfs_close', { id })

  console.log('ftp: TFTP branch')
  await invoke('tftp_server_start', { root, port: 6971, allow_write: true })
  const tftpOpen = await invoke('netfs_open', { proto: 'tftp', host: '127.0.0.1', port: 6971 })
  check('tftp session id', typeof tftpOpen.id === 'number')
  const tftpGet = await invoke('netfs_get', { id: tftpOpen.id, path: 'readme.txt', save_to: join(local, 'tftp-readme.txt') })
  check('netfs TFTP get', (await readFile(join(local, 'tftp-readme.txt'), 'utf8')) === 'hello ftp from kdock', JSON.stringify(tftpGet))
  const tftpData = Buffer.from('tftp upload via netfs')
  await invoke('netfs_put', { id: tftpOpen.id, path: 'tftp-up.bin', data: [...tftpData] })
  check('netfs TFTP put', (await readFile(join(root, 'tftp-up.bin'))).equals(tftpData))
  await invoke('tftp_server_stop')

  await server.close()
  await rm(root, { recursive: true, force: true })
  await rm(local, { recursive: true, force: true })
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed === 0 ? 0 : 1
}

if (!process.env.KDOCK_FTP_NO_MAIN) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}



