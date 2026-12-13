import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
const base = process.argv[2] || "http://127.0.0.1:43170";
const browser = await chromium.launch({ channel: "msedge", headless: true });
async function check(theme, shot) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
  await page.goto(`${base}/kdock/?lang=zh&theme=${theme}`, { waitUntil: "load" });
  await page.waitForTimeout(2200);
  const info = await page.evaluate(() => {
    const root = document.documentElement;
    const bg = getComputedStyle(document.body).backgroundColor;
    return {
      theme: root.dataset.theme,
      dshTheme: root.dataset.dshTheme,
      preset: root.dataset.preset,
      bg,
      pill: !!document.getElementById("kdock-dsh-pill"),
      themebtn: !!document.getElementById("kdock-dsh-theme-btn"),
      windowMenuHidden: [...document.querySelectorAll("#tb-menu .tb-menu-root")].filter((n) => n.getAttribute("data-dsh-hidden") === "1").length,
      agentNotice: !!document.getElementById("kdock-dsh-agent-notice"),
      title: document.title,
    };
  });
  console.log(theme.toUpperCase(), JSON.stringify(info), "errors=", JSON.stringify(errors.slice(0, 3)));
  await page.screenshot({ path: shot, fullPage: false });
  await ctx.close();
  return info;
}
const light = await check("light", ".shots/kdock-panel-light.png");
const dark = await check("dark", ".shots/kdock-panel-dark-check.png");
// Toggle from dark to light and confirm both the attribute and localStorage move.
const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
const page = await ctx.newPage();
await page.goto(`${base}/kdock/?lang=zh&theme=dark`, { waitUntil: "load" });
await page.waitForTimeout(1800);
await page.click("#kdock-dsh-theme-btn");
await page.waitForTimeout(400);
const toggled = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, pinned: localStorage.getItem("kdock_dsh_theme_pinned"), studio: (JSON.parse(localStorage.getItem("kdock_theme_studio") || "{}").mode) }));
console.log("TOGGLED", JSON.stringify(toggled));
await ctx.close();
await browser.close();
const ok = light.theme === "light" && dark.theme === "dark" && light.theme !== dark.theme && light.themebtn && dark.themebtn && toggled.theme === "light" && toggled.pinned === "1";
console.log(ok ? "UI THEME OK" : "UI THEME CHECK FAILED");
process.exitCode = ok ? 0 : 1;
