import { makeFirmware, versionToU32 } from "../kdock/host/firmware.mjs";
import { writeFileSync } from "node:fs";
const payload = Buffer.alloc(2048, 0x5a);
const fw = makeFirmware(payload, { version: "1.3.1", board: "PD_HW", note: "KDock DSH test", target: 0x08020400 });
writeFileSync("F:/Kdock_DSH/.devdata/test-fw.fw", fw);
console.log("version u32", versionToU32("1.3.1").toString(16), "size", fw.length);

