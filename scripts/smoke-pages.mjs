import { chromium } from 'playwright-core'
import fs from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const base = process.argv[2] || 'http://127.0.0.1:43131'
const outDir = process.argv[3] || resolve(REPO_ROOT, '.shots', 'pages')
fs.mkdirSync(outDir, { recursive: true })

const browser = await chromium.launch({ channel: 'msedge', headless: true })
const context = await browser.newContext({ viewport: { width: 1500, height: 940 } })
const page = await context.newPage()
const log = []
const failures = new Map()

page.on('pageerror', (error) => log.push(`[pageerror] ${error.message}`))
page.on('response', async (response) => {
  const url = response.url()
  if (response.status() >= 400) log.push(`[http ${response.status()}] ${url}`)
  if (!url.endsWith('/kdock/api/invoke')) return
  try {
    const body = await response.json()
    if (!body.ok) {
      const message = String(body.error)
      failures.set(message, (failures.get(message) || 0) + 1)
    }
  } catch {
    /* body already consumed */
  }
})

await page.goto(`${base}/kdock/?lang=zh`, { waitUntil: 'load', timeout: 60000 })
await page.waitForTimeout(4000)

const tabs = await page.evaluate(() =>
  Array.from(document.querySelectorAll('[data-tab]')).map((node) => ({
    tab: node.getAttribute('data-tab'),
    label: node.textContent?.trim().replace(/\s+/g, ' ') ?? '',
  })),
)
console.log('tabs:', JSON.stringify(tabs))

const wanted = tabs.filter((row, index) => tabs.findIndex((other) => other.tab === row.tab) === index)
for (const row of wanted) {
  try {
    const clicked = await page.evaluate((tab) => {
      const node = document.querySelector(`[data-tab="${tab}"]`)
      if (!node) return false
      node.click()
      return true
    }, row.tab)
    if (!clicked) continue
    await page.waitForTimeout(1200)
    const shot = `${outDir}/${row.tab}.png`
    await page.screenshot({ path: shot })
    const heading = await page.evaluate(() => document.querySelector('.tb-page')?.textContent?.trim() ?? '')
    console.log(`tab ${row.tab} (${row.label}) → ${heading}`)
  } catch (error) {
    console.log(`tab ${row.tab} failed: ${error.message}`)
  }
}

console.log('--- bridge failures ---')
for (const [message, count] of [...failures.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`${count}x ${message}`)
}
console.log('--- page log ---')
console.log(log.join('\n'))
fs.writeFileSync(`${outDir}/log.txt`, log.join('\n') + '\n\n' + [...failures.entries()].map(([m, c]) => `${c}x ${m}`).join('\n'))
await browser.close()
