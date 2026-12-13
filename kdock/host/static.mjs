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
 * Host-only presentation tweaks for running KDock inside a DSH sidebar panel:
 *  - hides desktop-only window chrome (min/max/close, resize grips, updater,
 *    public-IP chip, tray/autostart options);
 *  - hides KDock's built-in Agent navigation & settings (replaced by DSH Agent
 *    and its eleven `kdock_*` tools);
 *  - refines embedded bar spacing, scrollbars, toast placement, and adds styles
 *    for the live DSH bridge badge and quick theme toggle.
 */
const DSH_CSS = `
.tb-win,
.rsz,
#ip-location-chip,
#tb-update,
#set-check-update,
.navsec:has([data-tab="agent"]),
.navfoot,
.modalnav-group:has([data-set="model"]),
.modaltab[data-set="netip"],
.trow:has(#opt-tray),
.trow:has(#opt-autostart) {
  display: none !important;
}

html, body { height: 100%; }
body { overflow: hidden; }

.titlebar {
  -webkit-app-region: no-drag !important;
  height: 40px;
  padding: 0 12px;
  border-bottom: 1px solid var(--bar-line, var(--surface-line));
  backdrop-filter: blur(12px);
}
.tb-brand {
  gap: 7px;
  padding-right: 4px;
}
.tb-logo {
  border-radius: 7px;
  box-shadow: 0 2px 8px hsl(var(--primary) / 0.28);
}
.tb-page {
  font-weight: 600;
  letter-spacing: 0.01em;
}
.tb-right {
  gap: 6px;
}
.tb-menu-root[data-dsh-hidden="1"] {
  display: none !important;
}

.nav {
  padding-top: 8px;
}
.navitem {
  border-radius: 8px;
  transition: background-color 140ms ease, color 140ms ease, box-shadow 140ms ease;
}
.navitem.active {
  box-shadow: inset 2px 0 0 hsl(var(--primary));
}

.kdn-stack {
  top: 50px !important;
  right: 14px !important;
}

.kdock-dsh-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--surface-line);
  background: var(--toolbar-chip-bg);
  color: var(--bar-fg);
  font: 500 11.5px/1 var(--ui-font, var(--font-ui, system-ui));
  letter-spacing: 0.01em;
  user-select: none;
  white-space: nowrap;
  transition: border-color 160ms ease, background-color 160ms ease;
}
.kdock-dsh-dot {
  width: 6.5px;
  height: 6.5px;
  border-radius: 50%;
  background: #94a3b8;
  flex: none;
  transition: background-color 180ms ease, box-shadow 180ms ease;
}
.kdock-dsh-pill[data-state="online"] .kdock-dsh-dot {
  background: hsl(var(--success, 152 62% 52%));
  box-shadow: 0 0 0 3px hsl(var(--success, 152 62% 52%) / 0.2);
}
.kdock-dsh-pill[data-state="connecting"] .kdock-dsh-dot {
  background: hsl(var(--warning, 38 94% 62%));
  box-shadow: 0 0 0 3px hsl(var(--warning, 38 94% 62%) / 0.2);
}
.kdock-dsh-pill[data-state="unavailable"] .kdock-dsh-dot {
  background: hsl(var(--destructive, 0 82% 67%));
}

.kdock-dsh-theme-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--bar-fg);
  cursor: pointer;
  padding: 0;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}
.kdock-dsh-theme-btn:hover {
  background: var(--toolbar-chip-bg);
  border-color: var(--surface-line);
}
.kdock-dsh-theme-btn svg {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.kdock-dsh-agent-notice {
  margin: 18px auto;
  max-width: 520px;
  padding: 18px 20px;
  border-radius: 14px;
  border: 1px solid var(--surface-line);
  background: var(--surface-2);
  color: hsl(var(--foreground));
  font-size: 13px;
  line-height: 1.65;
}
.kdock-dsh-agent-notice strong {
  display: block;
  margin-bottom: 6px;
  font-size: 14px;
}
.kdock-dsh-agent-notice code {
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--surface-3);
}

::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}
::-webkit-scrollbar-track {
  background: transparent;
}
::-webkit-scrollbar-thumb {
  background: var(--surface-line);
  border-radius: 999px;
  border: 2px solid transparent;
  background-clip: content-box;
}
::-webkit-scrollbar-thumb:hover {
  background: hsl(var(--muted-foreground) / 0.55);
  background-clip: content-box;
}

:focus-visible {
  outline: 2px solid hsl(var(--primary) / 0.55);
  outline-offset: 1px;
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
