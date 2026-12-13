import { createServer } from "node:net";
const s = createServer((sock) => sock.on("data", (d) => sock.write(d)));
s.listen(45001, "127.0.0.1", () => console.log("echo on 45001"));
