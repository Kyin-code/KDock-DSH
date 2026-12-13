import { createApp } from "../kdock/host/app.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
let passed = 0, failed = 0;
const check = (name, ok, detail = "") => { if (ok) { passed++; console.log("  ok   " + name); } else { failed++; console.log("  FAIL " + name + " " + detail); } };
const app = createApp({ dataDir: join(tmpdir(), "kdock-tools-" + Date.now()) });
const tools = app.tools();
const names = tools.map((t) => t.name);
console.log("tools:", names.join(", "));
check("nine tools registered", tools.length === 9, JSON.stringify(names));
for (const tool of tools) {
  check(tool.name + " has schema", tool.parameters && tool.parameters.type === "object", JSON.stringify(tool.parameters));
  check(tool.name + " has execute", typeof tool.execute === "function");
  check(tool.name + " has render", typeof tool.output?.render === "function");
}
const flash = tools.find((t) => t.name === "kdock_flash");
const result = await flash.execute({ action: "tools" });
check("flash tools execute finds openocd", result.openocd?.found === true, JSON.stringify(result.openocd));
const card = flash.presentCall({ action: "tools" });
check("presentCall card", card.card === "generic" && /flash/i.test(card.title), JSON.stringify(card));
const runtime = tools.find((t) => t.name === "kdock_runtime_analyze");
check("runtime tool schema", runtime?.parameters?.properties?.action?.enum?.includes("analyze") === true);
const status = await runtime.execute({ action: "status" });
check("runtime analyzer installed", status.installed === true, JSON.stringify(status));
const scope = tools.find((t) => t.name === "kdock_scope");
check("scope schema actions", scope.parameters.properties.action.enum.includes("waveform"));
app.dispose();
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
