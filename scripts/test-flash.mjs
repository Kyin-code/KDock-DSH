/**
 * Integration test for the external flasher bridge using the installed OpenOCD.
 *
 *   node scripts/test-flash.mjs http://127.0.0.1:43136
 */
const base = process.argv[2] || 'http://127.0.0.1:43136'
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

function connectEvents() {
  const events = []
  const controller = new AbortController()
  const ready = fetch(`${base}/kdock/api/events`, { signal: controller.signal }).then(async (response) => {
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
          /* comment */
        }
      }
    }
  })
  return { events, stop: () => controller.abort(), done: ready }
}

async function waitFor(events, predicate, timeout = 20_000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (events.some(predicate)) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return false
}

async function main() {
  const channel = connectEvents()
  const events = channel.events
  await new Promise((resolve) => setTimeout(resolve, 200))

  console.log('flash: tool discovery')
  const tools = await invoke('flash_tools')
  check('openocd found', tools.openocd?.found === true, JSON.stringify(tools.openocd))
  check('openocd version', /openocd/i.test(tools.openocd?.version ?? ''), tools.openocd?.version)
  check('openocd scripts dir', typeof tools.openocd?.scripts === 'string' && tools.openocd.scripts.length > 0, tools.openocd?.scripts)
  check('other tools have shape', tools.pyocd && 'found' in tools.pyocd && tools.esptool && 'exe' in tools.esptool)

  console.log('flash: device library')
  const scripts = await invoke('flash_scripts', { kind: 'openocd', scripts_dir: tools.openocd.scripts })
  check('script list non-empty', scripts.length > 20, String(scripts.length))
  check('has target group', scripts.some((row) => row.group === 'target'), 'no target cfg')
  check('has stm32 target', scripts.some((row) => /stm32/i.test(row.name)), 'no stm32 cfg')
  check('rows have descriptions field', scripts.every((row) => 'name' in row && 'desc' in row && 'group' in row))

  console.log('flash: run and stream')
  const before = events.length
  await invoke('flash_run', { exe: tools.openocd.exe, args: ['--version'] })
  const finished = await waitFor(events, (frame) => frame.event === 'flash://done')
  check('done event received', finished)
  const done = events.slice(before).find((frame) => frame.event === 'flash://done')
  check('exit code 0', done?.payload === 0, JSON.stringify(done?.payload))
  const log = events
    .slice(before)
    .filter((frame) => frame.event === 'flash://log')
    .map((frame) => String(frame.payload))
    .join('')
  check('version output streamed', /openocd/i.test(log), log.slice(0, 120))

  console.log('flash: stop a long process')
  const beforeStop = events.length
  await invoke('flash_run', {
    exe: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 20000)'],
  })
  await new Promise((resolve) => setTimeout(resolve, 500))
  await invoke('flash_stop')
  const stopDeadline = Date.now() + 10_000
  while (Date.now() < stopDeadline && !events.slice(beforeStop).some((frame) => frame.event === 'flash://done')) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const stopDone = events.slice(beforeStop).find((frame) => frame.event === 'flash://done')
  check('stop emits done', !!stopDone)
  check('stop reports -1', stopDone?.payload === -1, JSON.stringify(stopDone?.payload))

  console.log('flash: optional helpers')
  const targets = await invoke('pyocd_targets')
  check('pyocd targets is an array', Array.isArray(targets), JSON.stringify(targets))
  const jlink = await invoke('flash_jlink_devices')
  check('jlink devices shape', jlink && 'count' in jlink && Array.isArray(jlink.devices), JSON.stringify(jlink))

  channel.stop()
  await channel.done.catch(() => {})
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed === 0 ? 0 : 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
