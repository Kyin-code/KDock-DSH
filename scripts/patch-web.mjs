/**
 * One-time vendoring patch for the KDock `dist/` copied into `web/`.
 *
 * Vite built the app for "/" as the document root. We serve it below
 * `/kdock/`, so:
 *  - `__vite__mapDeps` entries stay **root-relative without a leading slash**
 *    (`"kdock/assets/..."`), because Vite's preload helper re-adds the leading
 *    "/" itself (`e => "/" + e`);
 *  - CSS `url(/assets/...)` becomes `url(/kdock/assets/...)`.
 *
 * index.html is patched at serve time (see host/static.mjs), because it is the
 * one document we always rewrite. Re-running this script is idempotent.
 */
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const WEB = new URL('../kdock/web/assets/', import.meta.url)
let changed = 0

for (const file of await readdir(WEB)) {
  if (!/\.(js|css)$/.test(file)) continue
  const path = join(WEB.pathname.replace(/^\//, ''), file)
  const before = await readFile(path, 'utf8')
  let after = before
  if (file.endsWith('.js')) {
    after = after.replaceAll('"/kdock/assets/', '"assets/').replaceAll('"assets/', '"kdock/assets/')
  }
  if (file.endsWith('.css')) {
    after = after.replaceAll('/kdock/assets/', '/assets/').replaceAll('/assets/', '/kdock/assets/')
  }
  if (after !== before) {
    await writeFile(path, after, 'utf8')
    changed += 1
    console.log(`patched ${file}`)
  }
}
console.log(`done: ${changed} file(s) patched`)
