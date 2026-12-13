import { chromium } from 'playwright-core'
import fs from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const base = process.argv[2] || 'http://127.0.0.1:43129'
const token = process.argv[3] || ''
const outDir = process.argv[4] || resolve(REPO_ROOT, '.shots', 'dsh')
fs.mkdirSync(outDir, { recursive: true })

const browser = await chromium.launch({ channel: 'msedge', headless: true })
const context = await browser.newContext({ viewport: { width: 1600, height: 980 } })
const page = await context.newPage()
const log = []
page.on('console', (message) => {
  if (message.type() === 'error' || message.type() === 'warning') log.push(`[${message.type()}] ${message.text()}`)
})
page.on('pageerror', (error) => log.push(`[pageerror] ${error.message}`))
page.on('response', (response) => {
  if (response.status() >= 400) log.push(`[http ${response.status()}] ${response.url()}`)
})

const url = `${base}/?token=${encodeURIComponent(token)}`
await page.goto(url, { waitUntil: 'load', timeout: 90000 }).catch((error) => log.push(`[goto] ${error.message}`))
await page.waitForTimeout(9000)
await page.screenshot({ path: `${outDir}/dsh-shell.png` })

const panels = await page.evaluate(() =>
  Array.from(document.querySelectorAll('button')).map((button) => ({
    title: button.getAttribute('title') || button.getAttribute('aria-label') || '',
    text: (button.textContent || '').trim().slice(0, 40),
  })).filter((row) => row.title || row.text),
)
console.log('panellist candidates:', JSON.stringify(panels.filter((row) => /KDock|kdock/i.test(row.title + row.text))))
console.log('panel count:', panels.length)

const icon = page.locator('button[title*="KDock"], button[aria-label*="KDock"]').first()
if (await icon.count()) {
  await icon.click()
  await page.waitForTimeout(9000)
  await page.screenshot({ path: `${outDir}/dsh-kdock-panel.png` })
  const frames = page.frames().map((frame) => frame.url())
  console.log('frames:', JSON.stringify(frames))
  const frame = page.frames().find((item) => item.url().includes('/kdock/'))
  if (frame) {
    const info = await frame.evaluate(() => ({
      title: document.title,
      bridge: !!window.__KDOCK_DSH__,
      state: window.__KDOCK_DSH__ ? window.__KDOCK_DSH__.state() : null,
      page: document.querySelector('.tb-page')?.textContent?.trim() ?? null,
      nav: Array.from(document.querySelectorAll('.navitem')).slice(0, 5).map((node) => node.textContent?.trim()),
    }))
    console.log('frame info:', JSON.stringify(info))
  }
} else {
  console.log('KDock sidebar icon not found')
}
console.log('--- log ---')
console.log(log.slice(0, 60).join('\n'))
fs.writeFileSync(`${outDir}/log.txt`, log.join('\n'))
await browser.close()
