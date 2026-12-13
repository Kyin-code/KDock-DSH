import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import jpeg from "../kdock/node_modules/jpeg-js/index.js";
const base = process.argv[2] || "http://127.0.0.1:43158";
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
    for (const p of parts) { const l = p.split("\n").find(x => x.startsWith("data: ")); if (l) try { events.push(JSON.parse(l.slice(6))); } catch {} }
  }
}).catch(() => {});
await new Promise((r) => setTimeout(r, 200));
const info = await invoke("rs_ffmpeg");
check("ffmpeg detected", /ffmpeg/i.test(info.path ?? ""), JSON.stringify(info));
const opened = await invoke("rs_open", { kind: "rtsp", url: "rtsp://mock/stream", size_w: 64, size_h: 96, fps: 10 });
check("session id", typeof opened.id === "number", JSON.stringify(opened));
check("label", /RTSP/.test(opened.label), opened.label);
check("ffmpeg path on session", /ffmpeg/i.test(opened.ffmpeg ?? ""), JSON.stringify(opened));
const waitFor = async (pred, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const hit = events.find(pred); if (hit) return hit; await new Promise(r => setTimeout(r, 50)); } return null; };
const frame = await waitFor((e) => e.event === "rs://frame" && e.payload.session === opened.id);
check("frame event", !!frame, JSON.stringify(events.slice(-3)));
if (frame) {
  const bytes = Buffer.from(frame.payload.data, "base64");
  check("jpeg magic", bytes[0] === 0xff && bytes[1] === 0xd8, bytes.subarray(0, 4).toString("hex"));
  check("frame size", frame.payload.w === 64 && frame.payload.h === 96, JSON.stringify({ w: frame.payload.w, h: frame.payload.h }));
  const decoded = jpeg.decode(bytes, { useTArray: true });
  const px = (x, y) => [...decoded.data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 3)];
  console.log("  top-left", px(5, 5), "bottom-left", px(5, 91));
  check("red quadrant", px(5, 5)[0] > 150 && px(5, 5)[1] < 80, JSON.stringify(px(5, 5)));
  check("blue quadrant", px(5, 91)[2] > 150 && px(5, 91)[0] < 80, JSON.stringify(px(5, 91)));
}
const shotPath = join(tmpdir(), `kdock-ffmpeg-${Date.now()}.png`);
const shot = await invoke("rs_snapshot", { id: opened.id, save_to: shotPath });
check("snapshot path", shot.path === shotPath, JSON.stringify(shot));
const png = await readFile(shotPath);
check("png dimensions", png.readUInt32BE(16) === 64 && png.readUInt32BE(20) === 96, JSON.stringify({ w: png.readUInt32BE(16), h: png.readUInt32BE(20) }));
await invoke("rs_stop", { id: opened.id });
const stopped = await waitFor((e) => e.event === "rs://stopped" && e.payload.session === opened.id, 3000);
check("stopped event", !!stopped);
const missing = await (await fetch(base + "/kdock/api/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cmd: "rs_open", args: { kind: "rtsp" } }) })).json();
check("missing url error", missing.ok === false && /流地址/.test(missing.error), JSON.stringify(missing));
await rm(shotPath, { force: true });
controller.abort();
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
