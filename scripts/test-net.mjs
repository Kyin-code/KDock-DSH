/**
 * Network + privilege diagnostics test.
 *
 *   node scripts/test-net.mjs http://127.0.0.1:43135
 */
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
  const body = await response.json()
  if (!body.ok) throw new Error(body.error)
  return body.value
}

const isIpv4 = (value) => /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(String(value))

async function main() {
  console.log('net: local addressing')
  const info = await invoke('net_info')
  check('primary IPv4', isIpv4(info.primaryIpv4), JSON.stringify(info.primaryIpv4))
  check('IPv4 list', Array.isArray(info.ipv4) && info.ipv4.length >= 1, JSON.stringify(info.ipv4))
  check('IPv4 rows have interface', info.ipv4.every((row) => typeof row.interface === 'string' && isIpv4(row.address)))
  check('gateways', Array.isArray(info.gateways), JSON.stringify(info.gateways))
  check('dns', Array.isArray(info.dns), JSON.stringify(info.dns))
  check('no MAC leaked', !JSON.stringify(info).includes('mac'), JSON.stringify(info).slice(0, 200))
  check('no hostname leaked', !JSON.stringify(info).toLowerCase().includes('hostname'))

  console.log('net: public-IP geolocation shape')
  const status = await invoke('netip_status')
  for (const key of ['country', 'city', 'region', 'org', 'todayRequests', 'dailyLimit', 'remaining', 'blocked', 'retryCount', 'debounceMs', 'updatedAt', 'lastError', 'day']) {
    check(`status.${key}`, key in status, JSON.stringify(status))
  }
  check('status carries local IPv4', status.local?.primaryIpv4 === info.primaryIpv4, JSON.stringify(status.local))
  check('public address not stored', !isIpv4(status.country) && !('ip' in status))
  const refreshed = await invoke('netip_refresh')
  check('refresh keeps shape', 'country' in refreshed && 'lastError' in refreshed && 'local' in refreshed, JSON.stringify(refreshed).slice(0, 300))
  check('refresh has location or error', !!refreshed.country || !!refreshed.lastError, JSON.stringify(refreshed))
  check('daily limit respected', refreshed.todayRequests <= refreshed.dailyLimit, JSON.stringify(refreshed))

  console.log('net: privilege and driver diagnostics')
  const diag = await invoke('system_diagnose')
  check('elevated boolean', typeof diag.elevated === 'boolean', JSON.stringify(diag.elevated))
  check('network block', isIpv4(diag.network?.primaryIpv4), JSON.stringify(diag.network?.primaryIpv4))
  check('capabilities', Array.isArray(diag.capabilities) && diag.capabilities.length >= 8, String(diag.capabilities?.length))
  const ids = new Set(diag.capabilities.map((cap) => cap.id))
  for (const id of ['serial', 'tftp', 'adb', 'openocd', 'sigrok', 'usbpcap', 'screen']) {
    check(`capability ${id}`, ids.has(id), JSON.stringify([...ids]))
  }
  check('capability states', diag.capabilities.every((cap) => typeof cap.state === 'string' && typeof cap.detail === 'string'))
  check('services list', Array.isArray(diag.services), JSON.stringify(diag.services))
  check('admin requirements', Array.isArray(diag.adminRequired) && diag.adminRequired.length >= 2)
  const raw = JSON.stringify(diag)
  check('no host name', !raw.toLowerCase().includes('hostname'))
  check('no user name', !raw.toLowerCase().includes('username'))
  check('no MAC', !raw.includes('mac'))
  check('no device instance id', !raw.includes('InstanceId') && !raw.includes('instanceId'))
  check('no device serial field', !raw.toLowerCase().includes('serialnumber'))
  check('warnings array', Array.isArray(diag.warnings), JSON.stringify(diag.warnings))

  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed === 0 ? 0 : 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
