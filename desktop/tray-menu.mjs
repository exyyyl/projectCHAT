import { updateNoticeLabel } from './update-notice.mjs'

/** Panel sections reachable from the tray; ids match AppView in ui/panel/src/domain/app-navigation.ts. */
export const traySections = Object.freeze([
  { view: 'home', label: 'Студия' },
  { view: 'polls', label: 'Опросы' },
  { view: 'contests', label: 'Конкурсы' },
  { view: 'widget', label: 'Виджеты' },
  { view: 'settings', label: 'Настройки' },
])
export const trayViews = new Set(traySections.map(section => section.view))

export function twitchStatusLabel(twitch) {
  const name = twitch?.displayName || twitch?.login
  switch (twitch?.phase) {
    case 'connected': return `Twitch: подключён${name ? ` · ${name}` : ''}`
    case 'connecting':
    case 'authorizing': return 'Twitch: подключение…'
    case 'reconnecting': return 'Twitch: переподключение…'
    case 'error': return 'Twitch: ошибка подключения'
    case 'disconnected': return 'Twitch: не подключён'
    default: return 'Twitch: нет данных'
  }
}

/**
 * Electron menu template for the tray. Pure: `state` is a snapshot, `actions` are callbacks.
 * state: { twitch, poll, notice, updatesChecking, updatesAvailable }
 */
export function buildTrayMenuTemplate(state, actions) {
  const { twitch = null, poll = null, notice = null, updatesChecking = false, updatesAvailable = true } = state || {}
  const template = [
    { label: 'Открыть Cue', click: () => actions.open() },
    { label: 'Разделы', submenu: traySections.map(section => ({ label: section.label, click: () => actions.navigate(section.view) })) },
    { type: 'separator' },
    { label: 'Быстрый запуск…', click: () => actions.quickLaunch() },
    poll
      ? { label: poll.visible ? 'Скрыть опрос в OBS' : 'Показать опрос в OBS', click: () => actions.setPollVisible(!poll.visible) }
      : { label: 'Показать опрос в OBS', enabled: false },
    { type: 'separator' },
    { label: twitchStatusLabel(twitch), enabled: false },
  ]
  if (twitch?.phase !== 'connected') template.push({ label: 'Подключить Twitch…', click: () => actions.navigate('settings') })
  template.push({ type: 'separator' })
  if (notice && !notice.dismissed) template.push({ label: updateNoticeLabel(notice), enabled: notice.phase !== 'downloading', click: () => actions.applyUpdate() })
  template.push({ label: updatesChecking ? 'Проверка обновлений…' : 'Проверить обновления', enabled: updatesAvailable && !updatesChecking, click: () => actions.checkUpdates() })
  template.push({ type: 'separator' }, { label: 'Выйти', click: () => actions.quit() })
  return template
}

/**
 * Talks to the local server the same way the panel does: loopback only,
 * JSON body and the `X-Poll-Client: panel` marker required for commands.
 */
export function createPanelApi({ baseUrl, fetch = globalThis.fetch }) {
  const origin = new URL(baseUrl)
  if (!['127.0.0.1', 'localhost'].includes(origin.hostname)) throw new Error('Сервер Cue должен работать на 127.0.0.1.')
  const request = async (path, init = {}) => {
    const response = await fetch(new URL(path, origin), { ...init, signal: AbortSignal.timeout(8000) })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(body?.error || `Сервер ответил ${response.status}.`)
    return body
  }
  return {
    get: path => request(path),
    post: (path, body) => request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Poll-Client': 'panel' },
      body: JSON.stringify(body),
    }),
  }
}
