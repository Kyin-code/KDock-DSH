/**
 * Monitor capture bridge test: tshark detection, USBPcap state, and the pcap
 * parser used when the capture path can run (no driver/admin required here).
 *
 *   node scripts/test-capture.mjs http://127.0.0.1:43135
 */
import { UsbPcapParser } from '../kdock/host/capture.mjs'

const base = process.argv[2] || 'http://127.0.0.1:43135'
let passed = 0
let failed = 0

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1
    console.log(`  ok   ${name}`)
  } else {
    failed += 1
    console.log(`  FAIL ${name} ${detail}`)
  }
}

async function invoke(cmd, args = {}) {
  const response = await fetch(`${base}/kdock/api/invoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cmd, args }),
  })
  return response.json()
}

function makePcap() {
  const global = Buffer.alloc(24)
  global.writeUInt32LE(0xa1b2c3d4, 0)
  global.writeUInt16LE(2, 4)
  global.writeUInt16LE(4, 6)
  global.writeUInt32LE(0, 8)
  global.writeUInt32LE(0, 12)
  global.writeUInt32LE(65535, 16)
  global.writeUInt32LE(249, 20)
  const payload = Buffer.from('abc')
  const usb = Buffer.alloc(27)
  usb.writeUInt16LE(27, 0)
  // irp id u64 (8) + status u32 at 10 + function u16 at 14 + info at 16
  usb[16] = 1 // IN
  usb.writeUInt16LE(1, 17) // bus
  usb.writeUInt16LE(2, 19) // device
  usb[21] = 0x81 // endpoint
  usb[22] = 3 // bulk
  usb.writeUInt32LE(payload.length, 23)
  const packet = Buffer.concat([usb, payload])
  const header = Buffer.alloc(16)
  header.writeUInt32LE(123, 0)
  header.writeUInt32LE(456, 4)
  header.writeUInt32LE(packet.length, 8)
  header.writeUInt32LE(packet.length, 12)
  return Buffer.concat([global, header, packet])
}

async function main() {
  console.log('capture: tshark')
  const net = await invoke('tshark_info')
  check('tshark_info shape', net.ok && typeof net.value.installed === 'boolean' && Array.isArray(net.value.interfaces), JSON.stringify(net).slice(0, 200))
  const netStart = await invoke('tshark_start', { iface: '\\Device\\NPF_{x}' })
  check('tshark_start explains missing tool', netStart.ok === false && /Wireshark|tshark/.test(netStart.error), JSON.stringify(netStart).slice(0, 200))

  console.log('capture: USBPcap state')
  const usb = await invoke('usbpcap_info')
  check('usbpcap_info shape', usb.ok && typeof usb.value.installed === 'boolean' && typeof usb.value.commandInstalled === 'boolean', JSON.stringify(usb.value))
  check('usbpcap devices/states', Array.isArray(usb.value.devices) && typeof usb.value.states === 'object', JSON.stringify(usb.value))
  check('usbpcap reports elevation', typeof usb.value.elevated === 'boolean', JSON.stringify(usb.value.elevated))
  const usbStart = await invoke('usbpcap_start', { device: '\\\\.\\USBPcap1' })
  check(
    'usbpcap_start names the blocker',
    usbStart.ok === false && /USBPcap|管理员/.test(usbStart.error),
    JSON.stringify(usbStart).slice(0, 240),
  )

  console.log('capture: pcap parser')
  const parser = new UsbPcapParser()
  const pcap = makePcap()
  const first = parser.feed(pcap.subarray(0, 20))
  check('parser waits for header', first.length === 0, JSON.stringify(first))
  const records = parser.feed(pcap.subarray(20))
  check('one USB record', records.length === 1, JSON.stringify(records))
  const record = records[0]
  check('record bus/device', record?.bus === 1 && record?.dev === 2, JSON.stringify(record))
  check('record endpoint/direction', record?.ep === '0x81' && record?.dir === 'IN', JSON.stringify(record))
  check('record transfer kind', record?.xfer === 'bulk', JSON.stringify(record?.xfer))
  check('record timestamp', record?.t === 123 * 1_000_000 + 456, String(record?.t))
  check('record payload', Buffer.from(record?.data || '', 'base64').equals(Buffer.from('abc')), JSON.stringify(record?.data))

  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed === 0 ? 0 : 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
