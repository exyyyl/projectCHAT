import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { restoreBetaOnlyData } from '../desktop/profile-data.mjs'

test('a legacy beta-only profile is copied once and the original stays available', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'cue-stable-profile-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  assert.equal(await restoreBetaOnlyData(profile), false)
  const beta = join(profile, 'app-data-beta')
  const stable = join(profile, 'app-data')
  await mkdir(beta)
  await writeFile(join(beta, 'state.json'), 'beta settings')
  await writeFile(join(beta, 'chat.sqlite-wal'), 'archived messages')
  await writeFile(join(beta, 'chat.sqlite-shm'), 'transient')
  await writeFile(join(beta, 'twitch.json'), 'legacy credential')
  assert.equal(await restoreBetaOnlyData(profile), true)
  assert.deepEqual((await readdir(stable)).sort(), ['chat.sqlite-wal', 'state.json'])
  assert.equal(await readFile(join(stable, 'state.json'), 'utf8'), 'beta settings')
  assert.equal(await readFile(join(beta, 'state.json'), 'utf8'), 'beta settings')
  await writeFile(join(stable, 'state.json'), 'stable settings')
  assert.equal(await restoreBetaOnlyData(profile), false)
  assert.equal(await readFile(join(stable, 'state.json'), 'utf8'), 'stable settings')
  assert.equal(await readFile(join(beta, 'state.json'), 'utf8'), 'beta settings')
})
