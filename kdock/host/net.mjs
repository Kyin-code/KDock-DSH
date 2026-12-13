/**
 * Host network helpers for the KDock panel.
 *
 * Two very different jobs:
 *  - local addressing (`net_info`): the "shell-like" answer to "what is my IP",
 *    built from `os.networkInterfaces()` plus the default route/DNS query;
 *  - public-IP geolocation (`netip_*`): the KDock header chip. We store only
 *    the country/city/region/org, never the public address itself, and keep the
 *    same daily-limit/settings shape the desktop app exposes.
 */
import { spawn } from 'node:child_process'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { networkInterfaces } from 'node:os'

const DAILY_LIMIT = 100
const MIN_DEBOUNCE_MS = 200
const MAX_DEBOUNCE_MS = 60_000
const DEFAULT_DEBOUNCE_MS = 2500
const DEFAULT_RETRIES = 2
const AUTO_REFRESH_MS = 10 * 60 * 1000
const REQUEST_TIMEOUT_MS = 6000

function todayKey() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function runPowerShell(script, timeout = 8000) {
  return new Promise((resolveRun) => {
    let child
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      resolveRun('')
      return
    }
    let out = ''
    child.stdout.setEncoding('utf8')
    child.stderr.resume()
    child.stdout.on('data', (chunk) => {
      out += chunk
    })
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      resolveRun(out)
    }, timeout)
    child.on('error', () => {
      clearTimeout(timer)
      resolveRun('')
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolveRun(out)
    })
  })
}

function asArray(value) {
  if (value == null || value === '') return []
  return Array.isArray(value) ? value : [value]
}

/** IPv4/IPv6 addresses, deliberately without MAC addresses or host name. */
export function localAddresses() {
  const ipv4 = []
  const ipv6 = []
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const entry of list ?? []) {
      if (entry.internal) continue
      if (entry.family === 'IPv4' || entry.family === 4) {
        ipv4.push({ interface: name, address: entry.address, netmask: entry.netmask, cidr: entry.cidr })
      } else if ((entry.family === 'IPv6' || entry.family === 6) && !/^fe80:/i.test(entry.address)) {
        ipv6.push({ interface: name, address: entry.address, cidr: entry.cidr })
      }
    }
  }
  ipv4.sort((a, b) => Number(/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(b.address)) - Number(/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)))
  return {
    primaryIpv4: ipv4[0]?.address ?? '',
    ipv4,
    ipv6,
    interfaceCount: new Set([...ipv4, ...ipv6].map((row) => row.interface)).size,
  }
}

async function defaultGateways() {
  const text = await runPowerShell(
    "Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object RouteMetric,InterfaceMetric | Select-Object -First 3 -ExpandProperty NextHop | ConvertTo-Json -Compress",
  )
  try {
    return [...new Set(asArray(JSON.parse(text)).map(String).filter((ip) => ip && ip !== '0.0.0.0'))]
  } catch {
    return []
  }
}

async function dnsServers() {
  const text = await runPowerShell(
    "Get-DnsClientServerAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.ServerAddresses } | ForEach-Object { $_.ServerAddresses } | Sort-Object -Unique | ConvertTo-Json -Compress",
  )
  try {
    return asArray(JSON.parse(text)).map(String).filter(Boolean)
  } catch {
    return []
  }
}

function parseLocation(payload) {
  if (!payload || typeof payload !== 'object') return null
  const country = String(payload.country_code ?? payload.country ?? '').toUpperCase()
  if (!country || country.length > 3) return null
  return {
    country,
    city: String(payload.city ?? '').trim().slice(0, 80),
    region: String(payload.region ?? payload.region_code ?? '').trim().slice(0, 80),
    org: String(payload.connection?.org ?? payload.org ?? payload.isp ?? '').trim().slice(0, 120),
    label: String(payload.country ?? '').trim().slice(0, 80),
  }
}

export function createNet({ dataDir, emit }) {
  const statePath = join(dataDir, 'netip.json')
  let state = null
  let inFlight = null
  let infoCache = { at: 0, value: null }

  async function load() {
    if (state) return state
    try {
      const parsed = JSON.parse(await readFile(statePath, 'utf8'))
      state = parsed && typeof parsed === 'object' ? parsed : null
    } catch {
      state = null
    }
    if (!state) state = {}
    if (!state.day || state.day !== todayKey()) {
      state.day = todayKey()
      state.requests = 0
    }
    state.retryCount = Math.min(10, Math.max(0, Number(state.retryCount) || DEFAULT_RETRIES))
    state.debounceMs = Math.min(MAX_DEBOUNCE_MS, Math.max(MIN_DEBOUNCE_MS, Number(state.debounceMs) || DEFAULT_DEBOUNCE_MS))
    state.location = state.location && typeof state.location === 'object' ? state.location : null
    state.updatedAt = Number(state.updatedAt) || 0
    state.lastError = typeof state.lastError === 'string' ? state.lastError : ''
    return state
  }

  async function save() {
    try {
      await mkdir(dirname(statePath), { recursive: true })
      const tmp = `${statePath}.tmp`
      await writeFile(tmp, JSON.stringify(state, null, 2), 'utf8')
      await rename(tmp, statePath)
    } catch {
      /* best effort */
    }
  }

  function statusValue() {
    const location = state?.location ?? null
    const requests = Math.min(DAILY_LIMIT, Number(state?.requests) || 0)
    const remaining = DAILY_LIMIT - requests
    const local = localAddresses()
    return {
      country: location?.country ?? '',
      label: location?.label ?? '',
      city: location?.city ?? '',
      region: location?.region ?? '',
      org: location?.org ?? '',
      todayRequests: requests,
      dailyLimit: DAILY_LIMIT,
      remaining,
      blocked: remaining === 0,
      retryCount: state?.retryCount ?? DEFAULT_RETRIES,
      debounceMs: state?.debounceMs ?? DEFAULT_DEBOUNCE_MS,
      updatedAt: state?.updatedAt ?? 0,
      lastError: state?.lastError ?? '',
      day: state?.day ?? todayKey(),
      refreshing: !!inFlight,
      // Local addressing is an extra convenience for the embedded panel; the
      // upstream chip only consumes the location fields above.
      local: {
        primaryIpv4: local.primaryIpv4,
        ipv4: local.ipv4.map((row) => `${row.interface}: ${row.address}`),
        ipv6: local.ipv6.map((row) => `${row.interface}: ${row.address}`),
      },
    }
  }

  function emitStatus() {
    emit('netip://changed', statusValue())
  }

  async function fetchLocation() {
    const providers = [
      {
        url: 'https://ipwho.is/',
        pick: (data) =>
          data && data.success !== false
            ? {
                country_code: data.country_code,
                country: data.country,
                city: data.city,
                region: data.region,
                connection: data.connection,
              }
            : null,
      },
      { url: 'https://ipapi.co/json/', pick: (data) => data },
      { url: 'https://ipinfo.io/json', pick: (data) => data },
    ]
    let lastError = ''
    for (const provider of providers) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
      try {
        const response = await fetch(provider.url, {
          signal: controller.signal,
          headers: { accept: 'application/json', 'user-agent': 'kdock-dsh/<version>' },
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const location = parseLocation(provider.pick(await response.json()))
        if (location) return location
        lastError = '响应缺少归属地字段'
      } catch (error) {
        lastError = error?.name === 'AbortError' ? '请求超时' : String(error?.message ?? error)
      } finally {
        clearTimeout(timer)
      }
    }
    throw new Error(lastError || '公网 IP 归属地查询失败')
  }

  async function refreshNow() {
    await load()
    if (state.requests >= DAILY_LIMIT) {
      state.lastError = '今日额度已用完，明天自动恢复'
      await save()
      return statusValue()
    }
    inFlight = (async () => {
      state.lastError = ''
      let lastError = ''
      for (let attempt = 0; attempt <= state.retryCount; attempt += 1) {
        if (attempt > 0) await new Promise((resolveWait) => setTimeout(resolveWait, state.debounceMs))
        try {
          const location = await fetchLocation()
          state.location = location
          state.requests += 1
          state.updatedAt = Date.now()
          state.lastError = ''
          await save()
          return
        } catch (error) {
          lastError = String(error?.message ?? error)
        }
      }
      state.requests += 1
      state.lastError = lastError
      await save()
    })().finally(() => {
      inFlight = null
      emitStatus()
    })
    await inFlight
    return statusValue()
  }

  return {
    async status() {
      await load()
      const stale = !state.location || Date.now() - state.updatedAt > AUTO_REFRESH_MS
      if (stale && !inFlight && state.requests < DAILY_LIMIT) {
        // The panel calls status first; let the chip fill in shortly after.
        void refreshNow().catch(() => {})
      }
      return statusValue()
    },

    async refresh() {
      return refreshNow()
    },

    async settings({ retryCount, debounceMs } = {}) {
      await load()
      if (retryCount != null) state.retryCount = Math.min(10, Math.max(0, Number(retryCount) || 0))
      if (debounceMs != null) {
        state.debounceMs = Math.min(MAX_DEBOUNCE_MS, Math.max(MIN_DEBOUNCE_MS, Number(debounceMs) || DEFAULT_DEBOUNCE_MS))
      }
      await save()
      emitStatus()
      void refreshNow().catch(() => {})
      return statusValue()
    },

    async info() {
      if (infoCache.value && Date.now() - infoCache.at < 15_000) return infoCache.value
      const [gateways, dns] = await Promise.all([defaultGateways(), dnsServers()])
      const local = localAddresses()
      const value = {
        primaryIpv4: local.primaryIpv4,
        ipv4: local.ipv4,
        ipv6: local.ipv6,
        interfaceCount: local.interfaceCount,
        gateways,
        dns,
      }
      infoCache = { at: Date.now(), value }
      return value
    },

    dispose() {
      inFlight = null
    },
  }
}
