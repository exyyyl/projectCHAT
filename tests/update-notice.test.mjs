import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { badgeBitmap, createUpdateNotices, resolveUpdateCandidate, updateNoticeLabel, updateSnoozeMs } from '../desktop/update-notice.mjs'

test('the notification uses the stable installer offer and shows download progress', () => {
  const update = { phase: 'available', availableVersion: '0.9.0', releaseNotes: ['Новое'] }
  const currentVersion = '0.8.4'
  assert.deepEqual(resolveUpdateCandidate({ currentVersion, update }), {
    version: '0.9.0', phase: 'available', progress: 0, releaseNotes: ['Новое'],
  })
  assert.equal(resolveUpdateCandidate({ currentVersion: '0.9.0', update }), null)
  assert.equal(resolveUpdateCandidate({ currentVersion, update: { ...update, phase: 'current' } }), null)
  assert.equal(resolveUpdateCandidate({ currentVersion, update: { ...update, phase: 'downloading', progress: 42 } }).progress, 42)
})

test('no update notice is shown for a prerelease or a cached ZIP', () => {
  const update = { phase: 'available', availableVersion: '0.9.0-beta.1' }
  assert.equal(resolveUpdateCandidate({ currentVersion: '0.8.4-beta.2', preferredChannel: 'beta', update }), null)
  assert.equal(resolveUpdateCandidate({ currentVersion: '0.8.4', versions: { supported: true, slots: { stable: { availableVersion: '0.9.0' } } } }), null)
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
