import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { badgeBitmap, createUpdateNotices, resolveUpdateCandidate, updateNoticeLabel, updateSnoozeMs } from '../desktop/update-notice.mjs'

const versionsState = (patch = {}) => ({
  supported: true,
  phase: 'idle',
  target: null,
  progress: 0,
  notices: {},
  slots: {
    stable: { installedVersion: '0.8.4', availableVersion: null, updateAvailable: false, current: true },
    beta: { installedVersion: null, availableVersion: null, updateAvailable: false, current: false },
  },
  ...patch,
})
const withSlots = (stable, beta, extra = {}) => versionsState({
  ...extra,
  slots: {
    stable: { installedVersion: '0.8.4', availableVersion: stable, updateAvailable: !!stable, current: true },
    beta: { installedVersion: null, availableVersion: beta, updateAvailable: !!beta, current: false },
  },
})

test('electron-updater offer wins and only counts when newer than the running build', () => {
  const update = { phase: 'available', availableVersion: '0.9.0', progress: 0, releaseNotes: ['Новое'] }
  const candidate = resolveUpdateCandidate({ currentVersion: '0.8.4', update, versions: withSlots('0.8.5', null) })
  assert.equal(candidate.source, 'updater')
  assert.equal(candidate.version, '0.9.0')
  assert.deepEqual(candidate.releaseNotes, ['Новое'])
  assert.equal(resolveUpdateCandidate({ currentVersion: '0.9.0', update }), null)
  assert.equal(resolveUpdateCandidate({ currentVersion: '0.8.4', update: { ...update, phase: 'current' } }), null)
  const downloading = resolveUpdateCandidate({ currentVersion: '0.8.4', update: { ...update, phase: 'downloading', progress: 42 } })
  assert.equal(downloading.phase, 'downloading')
  assert.equal(downloading.progress, 42)
})

test('the same release uses the recoverable ZIP unless the installer download has already started', () => {
  const update = { phase: 'available', availableVersion: '0.9.0', releaseNotes: ['Новое'] }
  const versions = withSlots('0.9.0', null)
  const input = { currentVersion: '0.8.4', update, versions }
  const candidate = resolveUpdateCandidate(input)
  assert.equal(candidate.source, 'versions')
  assert.deepEqual(candidate.releaseNotes, ['Новое'])
  assert.equal(resolveUpdateCandidate({
    ...input, update: { ...update, phase: 'downloading', progress: 10 },
  }).source, 'updater')
  assert.equal(resolveUpdateCandidate({
    ...input,
    update: { ...update, availableVersion: '1.0.0' },
    versions: { ...versions, phase: 'unpacking', target: 'stable' },
  }).source, 'versions')
})

test('stable users are never offered a beta', () => {
  assert.equal(resolveUpdateCandidate({ currentVersion: '0.8.4', versions: withSlots(null, '0.9.0-beta.1') }), null)
  assert.equal(resolveUpdateCandidate({ currentVersion: '0.8.4', update: { phase: 'available', availableVersion: '0.9.0-beta.1' } }), null)
  const optedIn = resolveUpdateCandidate({ currentVersion: '0.8.4', preferredChannel: 'beta', versions: withSlots(null, '0.9.0-beta.1') })
  assert.deepEqual([optedIn.version, optedIn.channel, optedIn.source], ['0.9.0-beta.1', 'beta', 'versions'])
})

test('beta users move to a newer stable when the beta is stale (STALE_BETA)', () => {
  const stale = withSlots('0.8.5', null, { notices: { beta: 'Новой беты пока нет' } })
  const candidate = resolveUpdateCandidate({ currentVersion: '0.8.5-beta.2', preferredChannel: 'beta', versions: stale })
  assert.deepEqual([candidate.version, candidate.channel], ['0.8.5', 'stable'])
  // A stale beta descriptor is ignored even if a slot still remembers it.
  const remembered = withSlots('0.8.5', '0.8.5-beta.3', { notices: { beta: 'Новой беты пока нет' } })
  assert.equal(resolveUpdateCandidate({ currentVersion: '0.8.5-beta.2', versions: remembered }).version, '0.8.5')
  // A fresh beta newer than stable is preferred for beta users.
  const fresh = withSlots('0.8.5', '0.9.0-beta.1')
  assert.equal(resolveUpdateCandidate({ currentVersion: '0.8.5-beta.2', versions: fresh }).version, '0.9.0-beta.1')
})

test('version-manager candidate reflects download progress and installed slots', () => {
  const busy = withSlots('0.9.0', null, { phase: 'downloading', target: 'stable', progress: 37 })
  assert.deepEqual(
    (({ phase, progress }) => ({ phase, progress }))(resolveUpdateCandidate({ currentVersion: '0.8.4', versions: busy })),
    { phase: 'downloading', progress: 37 },
  )
  const installed = withSlots('0.9.0', null)
  installed.slots.stable.installedVersion = '0.9.0'
  assert.equal(resolveUpdateCandidate({ currentVersion: '0.8.4', versions: installed }).phase, 'ready')
  assert.equal(resolveUpdateCandidate({ currentVersion: '0.8.4', versions: { ...installed, supported: false } }), null)
})

test('snoozed and dismissed versions stay quiet across checks; a newer version speaks again', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cue-update-notice-'))
  const file = join(dir, 'update-notices.json')
  let clock = 1_000_000
  const emitted = [], notified = []
  const notices = createUpdateNotices({ file, now: () => clock, emit: value => emitted.push(value), notify: value => notified.push(value.version) })
  await notices.initialize()
  const input = version => ({ currentVersion: '0.8.4', update: { phase: 'available', availableVersion: version }, windowHidden: true })

  let notice = await notices.sync(input('0.9.0'))
  assert.equal(notice.visible, true)
  assert.deepEqual(notified, ['0.9.0'])
  await notices.sync(input('0.9.0'))
  await notices.sync(input('0.9.0'))
  assert.deepEqual(notified, ['0.9.0'], 'OS notification is sent once per version')
  assert.equal(emitted.length, 1, 'unchanged notice is not re-emitted on every check')

  notice = await notices.snooze('0.9.0')
  assert.deepEqual([notice.visible, notice.snoozed], [false, true])
  clock += updateSnoozeMs - 1
  assert.equal((await notices.sync(input('0.9.0'))).visible, false)
  clock += 2
  assert.equal((await notices.sync(input('0.9.0'))).visible, true, 'snooze expires')

  notice = await notices.dismiss('0.9.0')
  assert.deepEqual([notice.visible, notice.dismissed], [false, true])
  clock += updateSnoozeMs * 10
  assert.equal((await notices.sync(input('0.9.0'))).visible, false)

  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(saved.dismissed, ['0.9.0'])
  const restored = createUpdateNotices({ file, now: () => clock })
  await restored.initialize()
  assert.equal((await restored.sync(input('0.9.0'))).dismissed, true, 'decisions survive a restart')

  notice = await notices.sync(input('0.9.1'))
  assert.equal(notice.visible, true)
  assert.deepEqual(notified, ['0.9.0', '0.9.1'])
  await assert.rejects(notices.snooze('../etc'), /Некорректная версия/u)
})

test('OS notification waits until the window is hidden to the tray', async () => {
  const notified = []
  const notices = createUpdateNotices({ notify: value => notified.push(value.version) })
  const input = { currentVersion: '0.8.4', update: { phase: 'available', availableVersion: '0.9.0' } }
  await notices.sync({ ...input, windowHidden: false })
  assert.deepEqual(notified, [])
  await notices.sync({ ...input, windowHidden: true })
  assert.deepEqual(notified, ['0.9.0'])
})

test('a started download stays visible even after dismissing the offer', async () => {
  const notices = createUpdateNotices()
  await notices.sync({ currentVersion: '0.8.4', update: { phase: 'available', availableVersion: '0.9.0' } })
  await notices.dismiss('0.9.0')
  const ready = await notices.sync({ currentVersion: '0.8.4', update: { phase: 'ready', availableVersion: '0.9.0' } })
  assert.equal(ready.visible, true)
  assert.equal(updateNoticeLabel(ready), 'Перезапустить и обновить до 0.9.0')
  assert.equal(updateNoticeLabel({ version: '1.0.0', phase: 'available' }), 'Обновить до 1.0.0')
  assert.equal(updateNoticeLabel(null), null)
})

test('tray badge paints a dot in the top-right corner and keeps the rest of the icon', () => {
  const size = 20
  const icon = Buffer.alloc(size * size * 4, 0)
  for (let i = 0; i < icon.length; i += 4) icon.fill(200, i, i + 4)
  const badged = badgeBitmap(icon, { color: [255, 0, 0], order: 'rgba' })
  const at = (x, y) => [...badged.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)]
  assert.deepEqual(at(size - 5, 4), [255, 0, 0, 255])
  assert.deepEqual(at(2, size - 3), [200, 200, 200, 200])
  assert.deepEqual(at(size - 5, 4 + 6)[3] < 200, true, 'transparent ring separates the dot')
  assert.throws(() => badgeBitmap(Buffer.alloc(12)), /квадратная/u)
  assert.deepEqual([...badgeBitmap(icon).subarray(((4) * size + size - 5) * 4, ((4) * size + size - 5) * 4 + 3)], [56, 92, 255], 'BGRA by default')
})
