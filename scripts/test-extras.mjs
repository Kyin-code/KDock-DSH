import * as net from "node:net";
const base = process.argv[2] || "http://127.0.0.1:43142";
let passed = 0, failed = 0;
const check = (n, ok, d = "") => { if (ok) { passed++; console.log("  ok   " + n); } else { failed++; console.log("  FAIL " + n + " " + d); } };
const invoke = async (cmd, args = {}) => {
  const res = await fetch(base + "/kdock/api/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cmd, args }) });
  const body = await res.json();
  if (!body.ok) throw new Error(body.error);
  return body.value;
};
const events = [];
const controller = new AbortController();
fetch(base + "/kdock/api/events", { signal: controller.signal }).then(async (r) => {
  const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = "";
  for (;;) { const {done, value} = await reader.read(); if (done) break; buf += dec.decode(value, {stream:true});
    const parts = buf.split("\n\n"); buf = parts.pop();
    for (const p of parts) { const l = p.split("\n").find(x=>x.startsWith("data: ")); if (l) try { events.push(JSON.parse(l.slice(6))); } catch {} }
  }
}).catch(() => {});
await new Promise((r) => setTimeout(r, 200));
const echo = net.createServer((sock) => sock.on("data", (d) => sock.write(d)));
await new Promise((r) => echo.listen(0, "127.0.0.1", r));
const port = echo.address().port;
const opened = await invoke("extra_open", { endpoint: { mode: "tcp_client", host: "127.0.0.1", port } });
check("extra_open id", typeof opened.id === "number" && opened.id >= 1000, JSON.stringify(opened));
check("extra_open label", /TCP/.test(opened.label), opened.label);
const list = await invoke("extra_list");
check("extra_list", list.some((row) => row.id === opened.id), JSON.stringify(list));
const written = await invoke("extra_write", { id: opened.id, payload: "ping-active", mode: "text", line_ending: "NONE", raw: false });
check("extra_write length", written === 11, String(written));
const deadline = Date.now() + 3000;
while (Date.now() < deadline && !events.some((f) => f.event === "seq://data" && f.payload.id === opened.id)) await new Promise((r) => setTimeout(r, 50));
const data = events.find((f) => f.event === "seq://data" && f.payload.id === opened.id);
check("seq://data", data?.payload?.text === "ping-active", JSON.stringify(data?.payload));
await invoke("extra_close", { id: opened.id });
const closed = await new Promise(async (resolve) => {
  const until = Date.now() + 2000;
  while (Date.now() < until) {
    if (events.some((f) => f.event === "seq://closed" && f.payload === opened.id)) return resolve(true);
    await new Promise((r) => setTimeout(r, 50));
  }
  resolve(false);
});
check("seq://closed", closed);
check("extra_list empty", (await invoke("extra_list")).length === 0);
await new Promise((r) => echo.close(r));
controller.abort();
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
