import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/app.mjs'
import { buildTrayMenuTemplate, createPanelApi, traySections, twitchStatusLabel } from '../desktop/tray-menu.mjs'
import { buildQuickContestSetup, buildQuickPollDraft, parseQuickOptions } from '../public/quick-launch-model.js'

const recorder = () => {
  const calls = []
  const actions = new Proxy({}, { get: (_target, name) => (...args) => calls.push([name, ...args]) })
  return { calls, actions }
}
const labels = template => template.filter(item => item.type !== 'separator').map(item => item.label)
const find = (template, label) => template.find(item => item.label === label)

test('tray menu offers sections, poll overlay, Twitch status and updates', () => {
  const { calls, actions } = recorder()
  const template = buildTrayMenuTemplate({ twitch: { phase: 'connected', displayName: 'Streamer' }, poll: { visible: true } }, actions)
  assert.deepEqual(labels(template), [
    'Открыть Cue', 'Разделы', 'Быстрый запуск…', 'Скрыть опрос в OBS',
    'Twitch: подключён · Streamer', 'Проверить обновления', 'Выйти',
  ])
  assert.deepEqual(find(template, 'Разделы').submenu.map(item => item.label), ['Студия', 'Опросы', 'Конкурсы', 'Виджеты', 'Настройки'])
  find(template, 'Разделы').submenu[2].click()
  find(template, 'Скрыть опрос в OBS').click()
  find(template, 'Быстрый запуск…').click()
  find(template, 'Проверить обновления').click()
  assert.deepEqual(calls, [['navigate', 'contests'], ['setPollVisible', false], ['quickLaunch'], ['checkUpdates']])
  assert.equal(find(template, 'Twitch: подключён · Streamer').enabled, false)
})

test('tray menu adapts to missing poll, disconnected Twitch and pending updates', () => {
  const { calls, actions } = recorder()
  const template = buildTrayMenuTemplate({ twitch: { phase: 'disconnected' }, notice: { version: '0.9.0', phase: 'available' }, updatesChecking: true }, actions)
  assert.equal(find(template, 'Показать опрос в OBS').enabled, false)
  find(template, 'Подключить Twitch…').click()
  find(template, 'Обновить до 0.9.0').click()
  assert.equal(find(template, 'Проверка обновлений…').enabled, false)
  assert.deepEqual(calls, [['navigate', 'settings'], ['applyUpdate']])
  const hidden = buildTrayMenuTemplate({ poll: { visible: false }, notice: { version: '0.9.0', phase: 'available', dismissed: true }, updatesAvailable: false }, actions)
  assert.ok(find(hidden, 'Показать опрос в OBS').click)
  assert.equal(find(hidden, 'Обновить до 0.9.0'), undefined, 'dismissed version disappears from the tray')
  assert.equal(find(hidden, 'Проверить обновления').enabled, false)
  assert.equal(find(buildTrayMenuTemplate({ notice: { version: '0.9.0', phase: 'downloading', progress: 12 } }, actions), 'Загрузка 0.9.0… 12%').enabled, false)
})

test('tray section ids match the panel navigation views', async () => {
  const source = await readFile(new URL('../ui/panel/src/domain/app-navigation.ts', import.meta.url), 'utf8')
  const views = /export type AppView =([^]*?)\nexport/u.exec(source)[1]
  for (const { view } of traySections) assert.match(views, new RegExp(`"${view}"`, 'u'))
  assert.equal(twitchStatusLabel(null), 'Twitch: нет данных')
  assert.equal(twitchStatusLabel({ phase: 'reconnecting' }), 'Twitch: переподключение…')
})

test('panel API refuses non-loopback servers', () => {
  assert.throws(() => createPanelApi({ baseUrl: 'http://192.168.1.5:4317' }), /127\.0\.0\.1/u)
  assert.doesNotThrow(() => createPanelApi({ baseUrl: 'http://127.0.0.1:4317' }))
})

test('quick launch builds valid poll drafts and contest setups', () => {
  assert.deepEqual(parseQuickOptions(' Да \n\n Нет\r\nНе знаю '), ['Да', 'Нет', 'Не знаю'])
  const draft = buildQuickPollDraft({ question: '  Что дальше? ', optionsText: 'Minecraft\nValorant', duration: '90', twitchConnected: true }, { secret: true, allowChange: false, showOverlay: false })
  assert.deepEqual(draft, {
    question: 'Что дальше?',
    options: [{ id: '1', name: 'Minecraft', word: '1' }, { id: '2', name: 'Valorant', word: '2' }],
    duration: 90, secret: true, allowChange: false, showOverlay: false, source: 'twitch',
  })
  assert.equal(buildQuickPollDraft({ question: 'Q', optionsText: 'a\nb', duration: 60, twitchConnected: false }).source, 'test')
  assert.throws(() => buildQuickPollDraft({ question: '', optionsText: 'a\nb', duration: 60 }), /Вопрос/u)
  assert.throws(() => buildQuickPollDraft({ question: 'Q', optionsText: 'a', duration: 60 }), /от 2 до 6/u)
  assert.throws(() => buildQuickPollDraft({ question: 'Q', optionsText: 'a\nb\nc\nd\ne\nf\ng', duration: 60 }), /от 2 до 6/u)
  assert.throws(() => buildQuickPollDraft({ question: 'Q', optionsText: `a\n${'x'.repeat(41)}`, duration: 60 }), /Вариант 2/u)
  assert.throws(() => buildQuickPollDraft({ question: 'Q', optionsText: 'a\nb', duration: 5 }), /от 10 до 3600/u)
  assert.deepEqual(buildQuickContestSetup({ keyword: ' !участвую ', duration: 120, twitchConnected: true }), {
    mode: 'keyword', keyword: '!участвую', duration: 120, source: 'twitch', antiSpam: false,
    allowedRoles: ['viewer', 'subscriber', 'vip', 'moderator'],
  })
  assert.throws(() => buildQuickContestSetup({ keyword: 'два слова', duration: 60 }), /без пробелов/u)
  assert.throws(() => buildQuickContestSetup({ keyword: '', duration: 60 }), /слово/u)
  assert.throws(() => buildQuickContestSetup({ keyword: 'go', duration: 4000 }), /от 10 до 3600/u)
})

test('tray and quick launch commands are accepted by the local server', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'cue-tray-'))
  const app = await createApp({ dataDir, panelDir: dataDir })
  const url = await app.listen(0)
  t.after(() => app.close())
  const api = createPanelApi({ baseUrl: url })
  const state = await api.get('/api/state')
  const twitch = await api.get('/api/twitch')
  const draft = buildQuickPollDraft({ question: 'Быстрый опрос', optionsText: 'Да\nНет', duration: 30, twitchConnected: twitch.phase === 'connected' }, state.draft)
  const started = await api.post('/api/command', { type: 'start', draft, draftRevision: state.draftRevision })
  assert.equal(started.state.poll.question, 'Быстрый опрос')
  assert.equal(started.state.poll.visible, true)
  const hidden = await api.post('/api/command', { type: 'visibility', pollId: started.state.poll.id, visible: false })
  assert.equal(hidden.state.poll.visible, false)
  const contest = await api.post('/api/contest', { type: 'start', setup: buildQuickContestSetup({ keyword: '!go', duration: 30, twitchConnected: false }) })
  assert.deepEqual([contest.contest.keyword, contest.contest.status, contest.contest.source], ['!go', 'collecting', 'test'])
  // Without the panel marker commands are rejected, as for any other local client.
  const bare = await fetch(url + '/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
  assert.equal(bare.status, 415)
})
