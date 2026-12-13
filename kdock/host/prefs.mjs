/**
 * UI preference store for the KDock panel, mirroring the desktop app's
 * `ui-prefs.json`: a plain JSON object the front end reads and replaces.
 * Writes are debounced and atomic (temp file + rename); the last pending write
 * is flushed when the plugin unloads.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export function createPrefs(file) {
  /** @type {Record<string, unknown>} */
  let value = {}
  let dirty = false
  /** @type {NodeJS.Timeout | undefined} */
  let timer

  const ready = (async () => {
    try {
      const text = await readFile(file, 'utf8')
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) value = parsed
    } catch {
      value = {}
    }
  })()

  async function persist() {
    if (!dirty) return
    dirty = false
    try {
      await mkdir(dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
      await rename(tmp, file)
    } catch {
      /* preferences are best-effort; a failed write must not break the panel */
    }
  }

  return {
    async get() {
      await ready
      return value
    },
    async set(next) {
      await ready
      if (next && typeof next === 'object' && !Array.isArray(next)) {
        value = { ...next }
        dirty = true
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          timer = undefined
          void persist()
        }, 120)
      }
      return null
    },
    flush() {
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      return persist()
    },
  }
}
