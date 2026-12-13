/**
 * Smoke-test the *installed* @local/kdock bundle without DSH: mount its
 * Cordis plugin against a fake ctx/webServer, then serve /kdock through a real
 * HTTP server and call ping + invoke.
 *
 *   node scripts/test-packaged.mjs
 */
import { existsSync } from 'node:fs'
import * as http from 'node:http'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_PKG = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'kdock')
const PROFILES_DIR = join(
  process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
  'dsh-desktop',
  'harness',
  'profiles',
)
const INSTALLED_PKG = [
  join(PROFILES_DIR, process.env.DSH_PROFILE || 'desktop', 'node_modules', '@local', 'kdock'),
  join(PROFILES_DIR, 'web', 'node_modules', '@local', 'kdock'),
].find((candidate) => existsSync(join(candidate, 'index.js'))) || join(PROFILES_DIR, 'web', 'node_modules', '@local', 'kdock')
const PKG_DIR = process.argv[2] || (existsSync(join(INSTALLED_PKG, 'index.js')) ? INSTALLED_PKG : REPO_PKG)
let passed = 0
let failed = 0

function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`  ok   ${name}`)
  } else {
    failed += 1
    console.log(`  FAIL ${name} ${detail}`)
  }
}

const routes = []
const disposers = []
const fakeCtx = {
  effect(factory) {
    const dispose = factory()
    if (typeof dispose === 'function') disposers.push(dispose)
  },
  webServer: {
    register(entry) {
      routes.push(entry)
      return () => {}
    },
  },
  inject(_deps, callback) {
    const cleanups = []
    callback({
      effect(factory) {
        const dispose = factory()
        if (typeof dispose === 'function') cleanups.push(dispose)
      },
      tools: { register: () => () => {} },
    })
    disposers.push(...cleanups)
  },
}

const { apply } = await import(pathToFileURL(`${PKG_DIR}/index.js`).href)
await apply(fakeCtx)
check('registers /kdock prefix', routes.some((row) => row.kind === 'prefix' && row.path === '/kdock'))
check('registers invoke handler', routes.some((row) => row.kind === 'exact' && row.path === '/kdock/api/invoke'))
const resource = routes.find((row) => row.kind === 'prefix').resource
const invokeHandler = routes.find((row) => row.kind === 'exact').handler

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (url.pathname === '/kdock/api/invoke') {
    invokeHandler(req, res)
    return
  }
  const request = new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers })
  resource(request)
    .then(async (response) => {
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(Buffer.from(await response.arrayBuffer()))
    })
    .catch((error) => {
      res.writeHead(500)
      res.end(String(error))
    })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`

const ping = await (await fetch(`${base}/kdock/api/ping`)).json()
check('ping ok', ping.ok === true, JSON.stringify(ping))
check('ping command count', Number(ping.commands) > 300, JSON.stringify(ping.commands))
check('ping features', Array.isArray(ping.features) && ping.features.length >= 5, JSON.stringify(ping.features))
const page = await fetch(`${base}/kdock/?lang=zh`)
const html = await page.text()
check('panel html served', page.status === 200 && html.includes('kdock-bridge.js'), `${page.status} ${html.slice(0, 60)}`)
const answer = await (
  await fetch(`${base}/kdock/api/invoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cmd: 'runtime_analyzer_status', args: {} }),
  })
).json()
check('invoke works', answer.ok === true, JSON.stringify(answer))
check('runtime analyzer detected', answer.value?.installed === true, JSON.stringify(answer.value))

for (const dispose of disposers.reverse()) {
  try {
    dispose()
  } catch {
    /* ignore */
  }
}
await new Promise((resolve) => server.close(resolve))
console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
