/**
 * KDock for DeepSeek Harness — Host half.
 *
 * This file is a stable loader: it registers the `/kdock` HTTP surface and
 * delegates it to `host/app.mjs`. The implementation is imported through a
 * file URL carrying the newest source mtime, so disabling and re-enabling the
 * plugin row (or a fresh DSH launch) always picks up the current bridge code,
 * even though the Host module cache keeps this shell itself.
 *
 * @module @local/kdock
 */
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** Stable Cordis plugin name. */
export const name = 'kdock'

/** The bridge needs the browser carrier. */
export const inject = ['webServer']

const ROOT = dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DSH_KDOCK_DATA?.trim() || join(process.env.DSH_HOME || homedir(), 'kdock')
const IMPL_FILES = [
  'app.mjs',
  'link.mjs',
  'commands.mjs',
  'static.mjs',
  'prefs.mjs',
  'adb.mjs',
  'tftp.mjs',
  'ftp.mjs',
  'ota.mjs',
  'ymodem.mjs',
  'device-files.mjs',
  'svc1.mjs',
  'scope.mjs',
  'flash.mjs',
  'debug.mjs',
  'runtime.mjs',
  'capture.mjs',
  'logic.mjs',
  'env.mjs',
  'vnc.mjs',
  'net.mjs',
  'sysinfo.mjs',
  'firmware.mjs',
].map((file) => join(ROOT, 'host', file))

async function implementationStamp() {
  let newest = 0
  for (const file of IMPL_FILES) {
    try {
      const info = await stat(file)
      if (info.mtimeMs > newest) newest = info.mtimeMs
    } catch {
      /* a missing optional module keeps its zero stamp */
    }
  }
  return Math.round(newest)
}

/**
 * Mount the KDock surface.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export async function apply(ctx) {
  const stamp = await implementationStamp()
  const url = `${pathToFileURL(join(ROOT, 'host', 'app.mjs')).href}?v=${stamp}`
  const { createApp } = await import(url)
  const app = createApp({ dataDir: DATA_DIR })

  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: '/kdock', resource: (request) => app.handle(request) }),
    'kdock: http surface',
  )
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/kdock/api/invoke',
        handler: (req, res) => app.invokeHandler(req, res),
      }),
    'kdock: bridge invoke',
  )
  ctx.effect(() => () => app.dispose(), 'kdock: session state')

  ctx.inject(['tools'], (toolsCtx) => {
    toolsCtx.effect(() => {
      const disposers = app.tools().map((definition) => toolsCtx.tools.register(definition))
      return () => {
        for (const dispose of disposers) {
          try {
            dispose()
          } catch {
            /* ignore */
          }
        }
      }
    }, 'kdock: agent tools')
  })
}
