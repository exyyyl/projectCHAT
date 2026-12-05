import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { compareVersions, validVersion, versionChannel } from './versions/source.mjs'

/** How long "Позже" hides a version before the banner and tray mark come back. */
export const updateSnoozeMs = 24 * 60 * 60 * 1000
const updaterPhases = new Set(['available', 'downloading', 'ready'])
const newer = (version, current) => validVersion(version) && validVersion(current) && compareVersions(version, current) > 0

/**
 * Picks the one version worth telling the user about.
 * The version manager can roll back a ZIP update. Use the installer for releases
 * without an equivalent ZIP, and keep an installer download once it has started.
 * Stable users are never offered a beta. Beta users may be offered a newer stable:
 * a beta is never older than stable, and the manager reports STALE_BETA via
 * `notices.beta` (with no beta descriptor) when stable has overtaken it.
 */
export function resolveUpdateCandidate({ currentVersion, preferredChannel = 'stable', update, versions } = {}) {
  if (!validVersion(currentVersion)) return null
  const allowBeta = preferredChannel === 'beta' || versionChannel(currentVersion) === 'beta'
  const allowed = version => allowBeta || versionChannel(version) === 'stable'
  const installer = update && updaterPhases.has(update.phase) && newer(update.availableVersion, currentVersion) && allowed(update.availableVersion)
    ? {
      version: update.availableVersion,
      channel: versionChannel(update.availableVersion),
      source: 'updater',
      phase: update.phase,
      progress: update.phase === 'downloading' ? Math.max(0, Math.min(100, Number(update.progress) || 0)) : update.phase === 'ready' ? 100 : 0,
      releaseNotes: Array.isArray(update.releaseNotes) ? update.releaseNotes.slice(0, 6) : [],
    }
    : null
  if (!versions?.supported || (installer && installer.phase !== 'available')) return installer
  let best = null
  for (const branch of allowBeta ? ['stable', 'beta'] : ['stable']) {
    if (branch === 'beta' && versions.notices?.beta) continue
    const version = versions.slots?.[branch]?.availableVersion
    if (!newer(version, currentVersion) || versionChannel(version) !== branch) continue
    if (!best || compareVersions(version, best.version) > 0) best = { version, channel: branch }
  }
  if (!best) return installer
  const busy = versions.target === best.channel && ['downloading', 'unpacking', 'restarting'].includes(versions.phase)
  if (!busy && installer && compareVersions(installer.version, best.version) > 0) return installer
  const installed = versions.slots[best.channel].installedVersion === best.version
  return {
    ...best,
    source: 'versions',
    phase: busy ? 'downloading' : installed ? 'ready' : 'available',
    progress: busy ? Math.max(0, Math.min(100, Number(versions.progress) || 0)) : installed ? 100 : 0,
    releaseNotes: installer?.version === best.version ? installer.releaseNotes : [],
  }
}

export function normalizeNoticeMemory(value) {
  const versions = list => Array.isArray(list) ? [...new Set(list.filter(validVersion))].slice(-20) : []
  const snoozed = value?.snoozed && validVersion(value.snoozed.version) && Number.isFinite(value.snoozed.until)
    ? { version: value.snoozed.version, until: value.snoozed.until }
    : null
  return { snoozed, dismissed: versions(value?.dismissed), notified: versions(value?.notified) }
}

/**
 * Remembers per-version decisions ("Позже", "Скрыть для этой версии", OS notification sent)
 * so periodic checks do not nag about a version the user already answered.
 */
export function createUpdateNotices({ file, now = Date.now, emit = () => {}, notify = () => {}, load = readFile, save = atomicWrite } = {}) {
  let memory = normalizeNoticeMemory(null)
  let candidate = null
  let currentVersion = ''
  let lastSignature = ''
  const persist = async () => { if (file) await save(file, `${JSON.stringify(memory, null, 2)}\n`) }
  const hiddenReason = version => {
    if (memory.dismissed.includes(version)) return 'dismissed'
    if (memory.snoozed?.version === version && memory.snoozed.until > now()) return 'snoozed'
    return null
  }
  const snapshot = () => {
    if (!candidate) return null
    const hidden = hiddenReason(candidate.version)
    return { ...candidate, currentVersion, dismissed: hidden === 'dismissed', snoozed: hidden === 'snoozed', visible: !hidden || candidate.phase !== 'available' }
  }
  const publish = () => {
    const value = snapshot()
    const signature = JSON.stringify(value)
    if (signature !== lastSignature) { lastSignature = signature; emit(value) }
    return value
  }
  return {
    async initialize() {
      if (!file) return
      try { memory = normalizeNoticeMemory(JSON.parse(await load(file, 'utf8'))) } catch { /* first run or damaged file */ }
    },
    snapshot,
    /** Recomputes the notice; sends an OS notification once per version while the window is hidden. */
    async sync({ update, versions, preferredChannel, currentVersion: version, windowHidden = false }) {
      currentVersion = version
      candidate = resolveUpdateCandidate({ currentVersion: version, update, versions, preferredChannel })
      const value = publish()
      if (value && value.phase === 'available' && !value.dismissed && !value.snoozed && windowHidden && !memory.notified.includes(value.version)) {
        memory = normalizeNoticeMemory({ ...memory, notified: [...memory.notified, value.version] })
        await persist()
        notify(value)
      }
      return value
    },
    async snooze(version, ms = updateSnoozeMs) {
      if (!validVersion(version)) throw new Error('Некорректная версия.')
      memory = normalizeNoticeMemory({ ...memory, snoozed: { version, until: now() + ms } })
      await persist()
      return publish()
    },
    async dismiss(version) {
      if (!validVersion(version)) throw new Error('Некорректная версия.')
      memory = normalizeNoticeMemory({ ...memory, dismissed: [...memory.dismissed, version], snoozed: memory.snoozed?.version === version ? null : memory.snoozed })
      await persist()
      return publish()
    },
    /** Re-publishes after a snooze expires, without a fresh check. */
    refresh: publish,
  }
}

async function atomicWrite(path, text) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(`${path}.tmp`, text, 'utf8')
  await rename(`${path}.tmp`, path)
}

/** Text for the tray tooltip and the update menu item. */
export function updateNoticeLabel(notice) {
  if (!notice) return null
  if (notice.phase === 'ready') return `Перезапустить и обновить до ${notice.version}`
  if (notice.phase === 'downloading') return `Загрузка ${notice.version}… ${notice.progress}%`
  return `Обновить до ${notice.version}`
}

/**
 * Draws a filled dot in the top-right corner of a square BGRA/RGBA bitmap,
 * with a transparent ring around it so it reads on any menu-bar background.
 * Colour is given as [r, g, b]; the channel order is chosen by `order`.
 */
export function badgeBitmap(bitmap, { color = [255, 92, 56], order = 'bgra' } = {}) {
  const size = Math.round(Math.sqrt(bitmap.length / 4))
  if (size * size * 4 !== bitmap.length || size < 8) throw new Error('Ожидается квадратная иконка.')
  const output = Buffer.from(bitmap)
  const radius = size * 0.22
  const ring = Math.max(1, size / 18)
  const cx = size - radius - ring * 0.5
  const cy = radius + ring * 0.5
  const [r, g, b] = color
  const pixel = order === 'rgba' ? [r, g, b] : [b, g, r]
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const distance = Math.hypot(x + 0.5 - cx, y + 0.5 - cy)
    if (distance > radius + ring + 0.5) continue
    const at = (y * size + x) * 4
    const fill = Math.max(0, Math.min(1, radius + 0.5 - distance))
    if (fill > 0) {
      output[at] = pixel[0]; output[at + 1] = pixel[1]; output[at + 2] = pixel[2]
      output[at + 3] = Math.round(255 * fill)
    } else {
      const keep = Math.max(0, Math.min(1, distance - radius - ring))
      output[at + 3] = Math.round(output[at + 3] * keep)
    }
  }
  return output
}
