import { chromium } from 'playwright-core'
import fs from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const url = process.argv[2] || 'http://127.0.0.1:43129/kdock/'
const outDir = process.argv[3] || resolve(REPO_ROOT, '.shots')
fs.mkdirSync(outDir, { recursive: true })

const browser = await chromium.launch({ channel: 'msedge', headless: true })
const context = await browser.newContext({ viewport: { width: 1500, height: 940 }, deviceScaleFactor: 1 })
const page = await context.newPage()
const logs = []
page.on('console', (message) => logs.push(`[console:${message.type()}] ${message.text()}`))
page.on('pageerror', (error) => logs.push(`[pageerror] ${error.message}`))
page.on('requestfailed', (request) => logs.push(`[requestfailed] ${request.url()} ${request.failure()?.errorText}`))
page.on('response', (response) => {
  if (response.status() >= 400) logs.push(`[http ${response.status()}] ${response.url()}`)
})
await page.goto(url, { waitUntil: 'load', timeout: 60000 }).catch((error) => logs.push(`[goto] ${error.message}`))
await page.waitForTimeout(6000)
const info = await page.evaluate(() => ({
  title: document.title,
  bodyChildren: document.body ? document.body.children.length : 0,
  bridge: !!(window.__TAURI_INTERNALS__ && window.__KDOCK_DSH__),
  bridgeState: window.__KDOCK_DSH__ ? window.__KDOCK_DSH__.state() : null,
  navItems: Array.from(document.querySelectorAll('.navitem')).map((node) => node.textContent?.trim()).filter(Boolean),
  activePage: document.querySelector('.tb-page')?.textContent?.trim() ?? null,
  visibleText: (document.body?.innerText || '').slice(0, 400),
}))
console.log(JSON.stringify(info, null, 2))
await page.screenshot({ path: `${outDir}/kdock-boot.png`, fullPage: false })
const html = await page.content()
fs.writeFileSync(`${outDir}/kdock-boot.html`, html)
fs.writeFileSync(`${outDir}/kdock-boot.log`, logs.join('\n'))
console.log('--- logs (' + logs.length + ') ---')
console.log(logs.slice(0, 120).join('\n'))
await browser.close()
