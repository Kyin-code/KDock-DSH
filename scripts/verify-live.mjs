/**
 * Live check of the installed KDock panel inside the running DSH host.
 * (The DSH shell itself needs the token printed by `dsh web`; the panel route
 * under /kdock is directly reachable, so this verifies the shipped UI + bridge.)
 *
 *   node scripts/verify-live.mjs [http://127.0.0.1:43129] [screenshot.png]
 */
import { chromium } from "playwright-core";
const base = process.argv[2] || "http://127.0.0.1:43129";
const shot = process.argv[3] || "docs/images/kdock-live-panel.png";
const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
await page.goto(base + "/kdock/?lang=zh", { waitUntil: "load" });
await page.waitForTimeout(2500);
const title = await page.title();
const body = await page.locator("body").innerText();
const info = await page.evaluate(async () => {
  const inv = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  const ping = await inv("dsh_ping");
  const env = await inv("env_scan", { force: true });
  const rt = await inv("runtime_analyzer_status");
  return { ping, envCount: env.items.length, rt };
});
const cancel = page.getByText("取消", { exact: true }).first();
if (await cancel.count()) await cancel.click().catch(() => {});
await page.waitForTimeout(400);
await page.screenshot({ path: shot, fullPage: false });
await browser.close();
console.log(JSON.stringify({ title, ping: info.ping, envCount: info.envCount, analyzer: info.rt?.installed, tabs: /传输/.test(body) && /固件升级/.test(body), errors }, null, 2));
process.exitCode = title === "KDock" && info.envCount > 0 && info.rt?.installed ? 0 : 1;
