/**
 * Integration test for the RIGOL SCPI oscilloscope bridge.
 *
 *   node scripts/test-scope.mjs http://127.0.0.1:43135
 */
import * as net from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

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

function startMockScope() {
  const wave = Buffer.alloc(1200)
  for (let index = 0; index < wave.length; index += 1) wave[index] = 100 + (index % 50)
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk
      let index
      while ((index = buffer.indexOf('\n')) >= 0) {
        const command = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        handle(command)
      }
    })
    function respond(text) {
      socket.write(`${text}\n`)
    }
    function tmc(bytes) {
      socket.write(`#${String(bytes.length).length}${bytes.length}`)
      socket.write(bytes)
    }
    function handle(command) {
      const upper = command.toUpperCase()
      if (upper === '*IDN?') return respond('RIGOL TECHNOLOGIES,DS1104Z,SN123,00.04')
      if (upper === ':WAV:PRE?') return respond('0,0,1200,1,0.000001,0,0,0.01,0,0')
      if (upper === ':WAV:DATA?') return tmc(wave)
      if (upper === ':DISP:DATA? ON,OFF,PNG') return tmc(png)
      if (upper === ':MEAS:VPP? CHAN1') return respond('3.3')
      if (upper === ':MEAS:FREQ? CHAN1') return respond('1000')
      if (upper === ':MEAS:VMAX? CHAN1') return respond('3.4')
      if (upper === ':MEAS:VMIN? CHAN1') return respond('-0.1')
      if (/^:CHAN\d:DISP\?$/.test(upper)) return respond(upper.startsWith(':CHAN1') || upper.startsWith(':CHAN2') ? '1' : '0')
      if (/^:CHAN\d:SCAL\?$/.test(upper)) return respond('1.0')
      if (/^:CHAN\d:OFFS\?$/.test(upper)) return respond('0')
      if (/^:CHAN\d:COUP\?$/.test(upper)) return respond('DC')
      if (/^:CHAN\d:PROB\?$/.test(upper)) return respond('10')
      if (upper === ':TIM:SCAL?') return respond('0.001')
      if (upper === ':TIM:OFFS?') return respond('0')
      if (upper === ':ACQ:SRAT?') return respond('1000000')
      if (upper === ':ACQ:MDEP?') return respond('12000')
      if (upper === ':TRIG:EDGE:SOUR?') return respond('CHAN1')
      if (upper === ':TRIG:EDGE:LEV?') return respond('1.5')
      if (upper === ':TRIG:SWE?') return respond('AUTO')
      if (upper === ':TRIG:STAT?') return respond('TD')
      // Set commands are silent.
    }
  })
  return {
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))),
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function main() {
  const mock = startMockScope()
  const port = await mock.listen()
  const idn = await invoke('scope_open', { host: '127.0.0.1', port })
  check('scope_open returns IDN', String(idn).includes('DS1104Z'), String(idn))

  const info = await invoke('scope_info')
  check('info model', info.model === 'DS1104Z', info.model)
  check('info channels', Array.isArray(info.channels) && info.channels.length === 4, String(info.channels?.length))
  check('info channel 1 visible', info.channels[0].display === true)
  check('info timebase', info.timebase === 0.001, String(info.timebase))
  check('info trigger status', info.trigger.status === 'TD', info.trigger.status)

  const wave = await invoke('scope_waveform', { channel: 1, points: 100, mode: 'NORM' })
  check('wave points downsampled', wave.points === 100, String(wave.points))
  check('wave acquired', wave.acquired === 1200, String(wave.acquired))
  check('wave stride', wave.stride === 12, String(wave.stride))
  check('wave x length', wave.x.length === 100)
  check('wave y scaled', Math.abs(wave.y[0] - 1.0) < 1e-9, JSON.stringify(wave.y[0]))
  check('wave x increment', Math.abs(wave.xinc - 0.000012) < 1e-12, String(wave.xinc))

  const measure = await invoke('scope_measure', { channel: 1, items: ['VPP', 'FREQ', 'VMAX', 'VMIN'] })
  check('measure vpp', measure.items.VPP === 3.3, JSON.stringify(measure.items))
  check('measure vmin', measure.items.VMIN === -0.1, JSON.stringify(measure.items))

  const shot = await invoke('scope_screenshot')
  check('screenshot png', shot.bytes >= 8 && String(shot.dataUrl).startsWith('data:image/png;base64,'), JSON.stringify(shot))
  const saved = await invoke('scope_save_png', { path: resolve(REPO_ROOT, '.devdata', 'scope-test.png'), dataUrl: shot.dataUrl })
  check('save png', saved.bytes === shot.bytes, JSON.stringify(saved))

  const control = await invoke('scope_control', { args: { channel: 1, scale: 0.5, offset: 0, display: true, timebase: 0.002 } })
  check('control applied', control.applied.length >= 4, JSON.stringify(control.applied))

  await invoke('scope_close')
  await mock.close()
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed === 0 ? 0 : 1
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

