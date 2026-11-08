import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * Append-only startup trace (logs/startup.log). Writes are synchronous on purpose:
 * if the main process hangs or is killed, the last line shows the stage it reached.
 * Never throws — a broken log must not break startup.
 */
export function createStartupLog(file, { now = Date.now, maxBytes = 256 * 1024, header = '' } = {}) {
  const started = now()
  let enabled = Boolean(file)
  try {
    if (enabled) {
      mkdirSync(dirname(file), { recursive: true })
      let size = 0
      try { size = statSync(file).size } catch { /* first run */ }
      if (size > maxBytes) {
        // Keep the newest half, starting at a line boundary.
        const text = readFileSync(file, 'utf8')
        const tail = text.slice(-Math.floor(maxBytes / 2))
        writeFileSync(file, tail.slice(tail.indexOf('\n') + 1), 'utf8')
      }
      appendFileSync(file, `\n=== ${new Date(started).toISOString()} ${header}\n`, 'utf8')
    }
  } catch { enabled = false }
  return {
    file,
    write(message) {
      if (!enabled) return
      try {
        appendFileSync(file, `${new Date(now()).toISOString()} +${now() - started}ms ${String(message).replace(/\s+/gu, ' ').slice(0, 500)}\n`, 'utf8')
      } catch { enabled = false }
    },
  }
}
