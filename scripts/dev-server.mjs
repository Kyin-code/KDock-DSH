/**
 * Standalone development server for the KDock panel.
 *
 * Runs the exact Host application code (`host/app.mjs`) without DSH, so the
 * bridge, commands and UI can be exercised against a headless browser while the
 * installed plugin generation stays untouched.
 *
 *   node scripts/dev-server.mjs [port]
 */
import { createServer } from 'node:http'
import { createApp } from '../kdock/host/app.mjs'

const port = Number(process.argv[2]) || 43131
const app = createApp({ dataDir: new URL('../.devdata/', import.meta.url).pathname.replace(/^\//, '') })

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'POST' && (req.url === '/kdock/api/invoke' || req.url.startsWith('/kdock/api/invoke?'))) {
      app.invokeHandler(req, res)
      return
    }
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    const controller = new AbortController()
    req.on('close', () => controller.abort())
    const request = new Request(url, {
      method: req.method,
      headers: req.headers,
      signal: controller.signal,
    })
    const response = await app.handle(request)
    const headers = {}
    response.headers.forEach((value, key) => {
      headers[key] = value
    })
    res.writeHead(response.status, headers)
    if (req.method === 'HEAD' || !response.body) {
      res.end()
      return
    }
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      res.write(Buffer.from(value))
    }
    res.end()
  } catch (error) {
    console.error('[dev-server]', error)
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: String(error?.message ?? error) }))
    } else {
      res.destroy()
    }
  }
})

server.listen(port, '127.0.0.1', () => {
  console.log(`KDock dev server: http://127.0.0.1:${port}/kdock/`)
})
