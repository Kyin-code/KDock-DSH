/**
 * Integration test for the GDB / GDB Server debug bridge.
 *
 *   node scripts/test-debug.mjs http://127.0.0.1:43137
 */
const base = process.argv[2] || 'http://127.0.0.1:43137'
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
  const done = fetch(`${base}/kdock/api/events`, { signal: controller.signal }).then(async (response) => {
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { done: finished, value } = await reader.read()
      if (finished) break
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
  return { events, stop: () => controller.abort(), done }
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

  console.log('debug: gdb')
  await invoke('debug_gdb_start', { path: 'gdb', args: [] })
  const started = await waitFor(events, (frame) => frame.event === 'debug://gdb' && String(frame.payload).includes('已启动'))
  check('gdb start announced', started)
  await new Promise((resolve) => setTimeout(resolve, 500))
  await invoke('debug_gdb_cmd', { line: '-gdb-version' })
  const versionLine = await waitFor(
    events,
    (frame) => frame.event === 'debug://gdb' && /GNU gdb|gdb \(GDB\)/i.test(String(frame.payload)),
    15_000,
  )
  check('gdb version output streamed', versionLine, JSON.stringify(events.slice(-4)))
  const running = await invoke('debug_status')
  check('status gdb running', running.gdb === true, JSON.stringify(running))
  await invoke('debug_gdb_stop')
  await new Promise((resolve) => setTimeout(resolve, 700))
  const stopped = await invoke('debug_status')
  check('status gdb stopped', stopped.gdb === false, JSON.stringify(stopped))

  console.log('debug: gdb server')
  await invoke('debug_server_start', { program: 'openocd', args: ['--version'] })
  const serverLine = await waitFor(
    events,
    (frame) => frame.event === 'debug://server' && /Open On-Chip Debugger|openocd/i.test(String(frame.payload)),
    15_000,
  )
  check('server output streamed', serverLine, JSON.stringify(events.slice(-4)))
  await invoke('debug_server_stop')
  const stoppedServer = await invoke('debug_status')
  check('status shape', typeof stoppedServer.gdb === 'boolean' && typeof stoppedServer.server === 'boolean', JSON.stringify(stoppedServer))

  channel.stop()
  await channel.done.catch(() => {})
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed === 0 ? 0 : 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
