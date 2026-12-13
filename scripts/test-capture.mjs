const base = process.argv[2] || "http://127.0.0.1:43143";
let passed = 0, failed = 0;
const check = (n, ok, d = "") => { if (ok) { passed++; console.log("  ok   " + n); } else { failed++; console.log("  FAIL " + n + " " + d); } };
const invoke = async (cmd, args = {}) => {
  const res = await fetch(base + "/kdock/api/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cmd, args }) });
  return res.json();
};
const net = await invoke("tshark_info");
check("tshark_info returns shape", net.ok && typeof net.value.installed === "boolean" && Array.isArray(net.value.interfaces), JSON.stringify(net));
const netStart = await invoke("tshark_start", { iface: "\\Device\\NPF_{x}" });
check("tshark_start explains missing tool", netStart.ok === false && /Wireshark|tshark/.test(netStart.error), JSON.stringify(netStart));
const usb = await invoke("usbpcap_info");
check("usbpcap_info returns shape", usb.ok && typeof usb.value.installed === "boolean" && typeof usb.value.commandInstalled === "boolean", JSON.stringify(usb));
const usbStart = await invoke("usbpcap_start", { device: "\\\\.\\USBPcap1" });
check("usbpcap_start explains missing driver", usbStart.ok === false && /USBPcap/.test(usbStart.error), JSON.stringify(usbStart));
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
