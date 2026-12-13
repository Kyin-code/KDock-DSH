import { createServer } from "node:http";
import { createApp } from "../kdock/host/app.mjs";
const app = createApp({ dataDir: "F:/Kdock_DSH/.devdata2/" });
const port = 43132;
createServer(async (req, res) => {
  if (req.method === "POST" && req.url.startsWith("/kdock/api/invoke")) { console.log("INVOKE", req.url); app.invokeHandler(req,res); return; }
  const response = await app.handle(new Request(new URL(req.url, `http://127.0.0.1:${port}`), { method: req.method, headers: req.headers }));
  const headers = {}; response.headers.forEach((v,k)=>headers[k]=v); res.writeHead(response.status, headers);
  if (!response.body) return res.end();
  const reader = response.body.getReader();
  for(;;){const {done,value}=await reader.read(); if(done)break; res.write(Buffer.from(value));}
  res.end();
}).listen(port, "127.0.0.1", () => console.log("READY", port));
