/**
 * Static site for the embedded KDock application.
 *
 * The upstream `dist/` is vendored under `web/`. Two build-specific rewrites
 * happen at serve time instead of editing the vendor files on disk:
 *  - Vite's absolute `/assets/...` URLs become document-relative so the app can
 *    live below `/kdock/`;
 *  - the Tauri bridge shim and a small host-only stylesheet are injected into
 *    the head, before any module script runs.
 */
import { readFile, stat } from 'node:fs/promises'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = resolve(HERE, '..', 'web')
const INDEX_PATH = join(WEB_ROOT, 'index.html')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
}

/**
 * Host-only presentation tweaks. The KDock desktop titlebar carries window
 * controls and the frameless window carries resize grips; neither belongs to
 * an embedded panel, so they are hidden here instead of editing vendor CSS.
 */
const DSH_CSS = `
.tb-win { display: none !important; }
.rsz { display: none !important; }
html, body { height: 100%; }
body { overflow: hidden; }
.kdock-dsh-badge {
  display: inline-flex; align-items: center; gap: 6px;
  font: 500 11px/1.4 var(--kd-font, system-ui);
  color: #7dd3c7; opacity: .85; padding: 0 6px;
}
`

export function createStaticSite() {
  /** @type {Promise<string> | undefined} */
  let indexPromise

  function loadIndex() {
    indexPromise ??= (async () => {
      let html = await readFile(INDEX_PATH, 'utf8')
      html = html.replaceAll('src="/assets/', 'src="/kdock/assets/').replaceAll('href="/assets/', 'href="/kdock/assets/')
      const head = /<head(\s[^>]*)?>/i.exec(html)
      const injection = [
        '<meta name="kdock-dsh" content="1">',
        '<script src="kdock-bridge.js"></script>',
        `<style>${DSH_CSS}</style>`,
      ].join('\n    ')
      if (head) {
        const at = head.index + head[0].length
        html = `${html.slice(0, at)}\n    ${injection}${html.slice(at)}`
      } else {
        html = `${injection}${html}`
      }
      return html
    })()
    return indexPromise
  }

  return {
    /** The application document (patched once). */
    async index() {
      const html = await loadIndex()
      return new Response(html, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        },
      })
    },

    /**
     * Serve one static file below `/kdock/`.
     * @param {Request} request
     * @param {string} pathname
     */
    async serve(request, pathname) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
      }
      let relative
      try {
        relative = decodeURIComponent(pathname.slice('/kdock/'.length))
      } catch {
        return new Response('bad path', { status: 400 })
      }
      if (relative.includes('\0')) return new Response('bad path', { status: 400 })
      const target = resolve(normalize(join(WEB_ROOT, relative)))
      if (target !== WEB_ROOT && !target.startsWith(WEB_ROOT + sep)) {
        return new Response('forbidden', { status: 403 })
      }
      if (target === INDEX_PATH) return this.index()
      let info
      try {
        info = await stat(target)
      } catch {
        return new Response('not found', { status: 404 })
      }
      if (!info.isFile()) return new Response('not found', { status: 404 })
      const type = MIME[extname(target).toLowerCase()] ?? 'application/octet-stream'
      const headers = {
        'content-type': type,
        'cache-control': relative.startsWith('assets/')
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
        'content-length': String(info.size),
      }
      if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
      const body = await readFile(target)
      return new Response(body, { status: 200, headers })
    },
  }
}
