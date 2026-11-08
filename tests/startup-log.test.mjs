import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStartupLog } from '../desktop/startup-log.mjs'
import { splashHtml } from '../desktop/splash.mjs'

test('startup log appends stages synchronously with elapsed time', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cue-startup-log-'))
  const file = join(dir, 'logs', 'startup.log')
  let clock = 1_000
  const log = createStartupLog(file, { now: () => clock, header: 'Cue 0.8.4 win32-x64' })
  log.write('checking local versions')
  clock += 250
  log.write('server: opening   chat\narchive')
  const text = await readFile(file, 'utf8')
  assert.match(text, /=== .* Cue 0\.8\.4 win32-x64\n/u)
  assert.match(text, /\+0ms checking local versions\n/u)
  assert.match(text, /\+250ms server: opening chat archive\n/u, 'one line per stage')
  createStartupLog(file, { now: () => clock }).write('second run')
  assert.equal((await readFile(file, 'utf8')).match(/^===/gmu).length, 2, 'runs are appended')
})

test('startup log trims old runs and never throws', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cue-startup-log-'))
  const file = join(dir, 'startup.log')
  await writeFile(file, Array.from({ length: 400 }, (_, i) => `old line ${i}`).join('\n'))
  createStartupLog(file, { maxBytes: 2000 }).write('fresh')
  const text = await readFile(file, 'utf8')
  assert.ok(text.length < 2000)
  assert.match(text, /fresh\n$/u)
  assert.doesNotMatch(text, /old line 0\n/u)
  const broken = createStartupLog(join(file, 'not-a-directory', 'startup.log'))
  assert.doesNotThrow(() => broken.write('ignored'))
  assert.doesNotThrow(() => createStartupLog('').write('ignored'))
})

test('splash page is self-contained and escapes the log path', () => {
  const html = splashHtml({ logPath: 'C:\\Users\\<script>\\startup.log', slowAfterMs: 5000 })
  assert.match(html, /Cue запускается…/u)
  assert.match(html, /C:\\Users\\&lt;script&gt;\\startup\.log/u)
  assert.doesNotMatch(html, /<script>\\/u)
  assert.match(html, /default-src 'none'/u)
  assert.match(html, /,5000\)/u)
  assert.doesNotMatch(html, /https?:\/\//u, 'no network access')
})
