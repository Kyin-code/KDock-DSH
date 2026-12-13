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

.kdock-dsh-ip {
  cursor: pointer;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  display: inline-block;
}
.kdock-dsh-ip::before {
  content: "";
  width: 6.5px;
  height: 6.5px;
  margin-right: 6px;
  border-radius: 50%;
  display: inline-block;
  background: hsl(var(--success, 152 62% 52%));
  box-shadow: 0 0 0 3px hsl(var(--success, 152 62% 52%) / 0.18);
  vertical-align: baseline;
}
.kdock-dsh-ip:hover { border-color: hsl(var(--primary) / 0.5); }
.kdock-dsh-ip[data-copied="1"] { color: hsl(var(--success, 152 62% 52%)); }

.kdock-dsh-modal {
  position: fixed;
  inset: 0;
  z-index: 2147483600;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(2, 6, 23, 0.55);
  backdrop-filter: blur(3px);
}
.kdock-dsh-modal-card {
  width: min(720px, 94vw);
  max-height: min(86vh, 900px);
  overflow: auto;
  border-radius: 16px;
  border: 1px solid var(--surface-line, rgba(148, 163, 184, 0.28));
  background: var(--surface-1, #ffffff);
  color: hsl(var(--foreground, 222 47% 11%));
  box-shadow: 0 30px 80px -30px rgba(2, 6, 23, 0.55);
  padding: 18px 20px 16px;
  font: 13px/1.55 var(--ui-font, system-ui);
}
.kdock-dsh-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 6px;
}
.kdock-dsh-modal-head strong { font-size: 15px; font-weight: 650; }
.kdock-dsh-modal-close {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 22px;
  line-height: 1;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  cursor: pointer;
}
.kdock-dsh-modal-close:hover { background: var(--surface-3, rgba(148, 163, 184, 0.16)); }
.kdock-dsh-modal-section { margin-top: 14px; }
.kdock-dsh-modal-section h4 {
  margin: 0 0 7px;
  font-size: 12px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: hsl(var(--muted-foreground, 215 20% 45%));
}
.kdock-dsh-modal-row {
  display: flex;
  gap: 12px;
  padding: 5px 0;
  border-bottom: 1px dashed var(--surface-line, rgba(148, 163, 184, 0.22));
}
.kdock-dsh-modal-row:last-child { border-bottom: 0; }
.kdock-dsh-modal-key { flex: 0 0 138px; color: hsl(var(--muted-foreground, 215 20% 45%)); }
.kdock-dsh-modal-val { flex: 1 1 auto; word-break: break-word; }
.kdock-dsh-cap {
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--surface-line, rgba(148, 163, 184, 0.22));
  margin-bottom: 6px;
  background: var(--surface-2, rgba(148, 163, 184, 0.06));
}
.kdock-dsh-cap[data-state="ready"] { border-color: hsl(var(--success, 152 62% 42%) / 0.45); }
.kdock-dsh-cap[data-state="missing-tool"],
.kdock-dsh-cap[data-state="needs-driver"],
.kdock-dsh-cap[data-state="blocked"],
.kdock-dsh-cap[data-state="may-block"] { border-color: hsl(var(--warning, 38 94% 52%) / 0.5); }
.kdock-dsh-cap-name {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-weight: 600;
}
.kdock-dsh-cap-badge {
  font-size: 11px;
  font-weight: 500;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--surface-3, rgba(148, 163, 184, 0.16));
  color: inherit;
  white-space: nowrap;
}
.kdock-dsh-cap[data-state="ready"] .kdock-dsh-cap-badge {
  background: hsl(var(--success, 152 62% 42%) / 0.16);
  color: hsl(var(--success, 152 62% 38%));
}
.kdock-dsh-cap[data-state="missing-tool"] .kdock-dsh-cap-badge,
.kdock-dsh-cap[data-state="needs-driver"] .kdock-dsh-cap-badge,
.kdock-dsh-cap[data-state="blocked"] .kdock-dsh-cap-badge,
.kdock-dsh-cap[data-state="may-block"] .kdock-dsh-cap-badge {
  background: hsl(var(--warning, 38 94% 52%) / 0.18);
  color: hsl(30 90% 35%);
}
.kdock-dsh-cap-detail {
  margin-top: 3px;
  font-size: 12px;
  color: hsl(var(--muted-foreground, 215 20% 45%));
}
.kdock-dsh-modal-list {
  margin: 4px 0 0;
  padding-left: 18px;
  font-size: 12px;
  color: hsl(var(--muted-foreground, 215 20% 45%));
}
.kdock-dsh-modal-list li { margin: 3px 0; }
.kdock-dsh-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}
.kdock-dsh-btn {
  border: 1px solid var(--surface-line, rgba(148, 163, 184, 0.28));
  background: var(--surface-2, rgba(148, 163, 184, 0.08));
  color: inherit;
  border-radius: 8px;
  padding: 6px 13px;
  font: inherit;
  cursor: pointer;
}
.kdock-dsh-btn:hover { border-color: hsl(var(--primary) / 0.5); }
.kdock-dsh-btn.primary {
  background: hsl(var(--primary));
  border-color: transparent;
  color: hsl(var(--primary-foreground, 0 0% 100%));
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
