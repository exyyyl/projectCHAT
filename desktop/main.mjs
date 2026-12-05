import { createVersionManager, seedBetaData, versionDataDirectory } from './versions/manager.mjs'
import { createVersionSource, versionChannel } from './versions/source.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, net, Notification, protocol, screen, shell, Tray } from 'electron'
import updaterModule from 'electron-updater'
import { createApp } from '../server/app.mjs'
import { createStreamDockManager, createStreamDockPaths } from './stream-dock/manager.mjs'
import { createProjectChatPluginCompiler } from './stream-dock/compiler.mjs'
import { createStreamDockProcessAdapter } from './stream-dock/processes.mjs'
import { createUpdateController } from './updater.mjs'
import { loadDesktopPreferences, saveDesktopPreferences } from './preferences.mjs'
import { loginItemQuery, loginItemUpdate, wasLaunchedAtLogin } from './startup.mjs'
import { windowThemes } from './window-theme.mjs'
import { createDesktopIpcHandler, isTrustedPanelUrl } from './security.mjs'
import { createStartupLog } from './startup-log.mjs'
import { splashHtml } from './splash.mjs'
import { badgeBitmap, createUpdateNotices, updateNoticeLabel } from './update-notice.mjs'
import { buildTrayMenuTemplate, createPanelApi, trayViews } from './tray-menu.mjs'
import { validVersion } from './versions/source.mjs'
import { createErrorJournal } from '../server/diagnostics.mjs'
import { presentError } from '../public/error-messages.js'

const { autoUpdater } = updaterModule
const preload = fileURLToPath(new URL('./preload.cjs', import.meta.url))
const developmentIcon = fileURLToPath(new URL('../build/icon-source.png', import.meta.url))
const trayIconPath = fileURLToPath(new URL(process.platform === 'darwin' ? '../build/tray-icon-template.png' : '../build/tray-icon.png', import.meta.url))
let serverApp
let mainWindow
let streamDock
let tray
let isQuitting = false
let revealMainWindow
let desktopPreferences = { runInBackground: false }
let onVersionsChange = () => {}
let startupLog
const trace = message => {
  startupLog?.write(message)
  if (!app.isPackaged) console.log(`[desktop] ${message}`)
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'stream-dock-icon',
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
])

const userDataPath = !app.isPackaged && process.env.STREAM_POLLS_USER_DATA ? resolve(process.env.STREAM_POLLS_USER_DATA) : join(app.getPath('appData'), 'Stream Polls')
app.setPath('userData', userDataPath)
startupLog = createStartupLog(join(userDataPath, 'logs', 'startup.log'), {
  header: `Cue ${app.getVersion()} ${process.platform}-${process.arch} pid ${process.pid} exe ${process.execPath} args ${process.argv.slice(1).join(' ')}`,
})
const diagnostics = await createErrorJournal(join(userDataPath, 'logs', 'errors.json'), { version: app.getVersion() })
process.on('uncaughtExceptionMonitor', error => { diagnostics.record({ source: 'desktop:crash', error }); diagnostics.flushSync() })
if (!app.isPackaged && process.env.STREAM_POLLS_DEBUG_PORT) app.commandLine.appendSwitch('remote-debugging-port', process.env.STREAM_POLLS_DEBUG_PORT)
trace('main loaded')
let runtimeSource
const versions = createVersionManager({
  root: join(userDataPath, 'versions'), currentVersion: app.getVersion(), executable: process.execPath,
  isPackaged: app.isPackaged,
  source: { describe: branch => {if (!runtimeSource) throw new Error('Источник версий ещё не настроен.'); return runtimeSource.describe(branch)}, download: (...args) => runtimeSource.download(...args) },
  emit: state => {
    for (const [branch, message] of Object.entries(state.errors)) diagnostics.record({ source: `versions:${branch}`, error: message })
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('versions:state',state)
    onVersionsChange(state)
  },
})
if (!app.requestSingleInstanceLock()) { trace('another instance owns the lock'); app.quit() }
else {
  let redirectTarget = null
  // A copy started by a redirect carries this flag and never redirects again.
  const redirected = process.argv.includes('--cue-redirected')
  const installerLaunch = process.platform === 'win32' && process.argv.includes('--updated')
  trace(`checking local versions${redirected ? ' (redirected)' : ''}`)
  try { redirectTarget = await versions.initialize({ redirected, installerLaunch }) }
  catch (error) { diagnostics.record({ source: 'versions:initialize', error }); trace(`local versions unavailable: ${error instanceof Error ? error.message : String(error)}`) }
  if (versions.snapshot().message) trace(`versions: ${versions.snapshot().message}`)
  if (redirectTarget) {
    await app.whenReady()
    const loginLaunch = process.argv.includes('--started-at-login') || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin)
    trace(`redirecting to ${redirectTarget}`)
    app.relaunch({execPath:redirectTarget,args:['--cue-redirected',...(loginLaunch?['--started-at-login']:[])]})
    app.exit(0)
  } else {
  app.setAppUserModelId('ru.projectchat.app')
  app.on('second-instance', () => {
    revealMainWindow?.()
  })
  app.on('activate', () => revealMainWindow?.())

  let splash
  const closeSplash = () => {
    if (splash && !splash.isDestroyed()) splash.destroy()
    splash = undefined
  }
  let panelHealthy = false
  const handleStartupFailure = async error => {
    trace(`startup failed: ${error instanceof Error ? error.stack || error.message : String(error)}`)
    closeSplash()
    diagnostics.record({ source: 'startup', error })
    await diagnostics.flush()
    try {
      const fallback = await versions.rollbackStartup()
      if (fallback) {
        trace(`restoring previous version at ${fallback}`)
        try { await serverApp?.close() }
        catch (error) { trace(`server shutdown failed: ${error.message}`) }
        app.relaunch({ execPath: fallback, args: ['--cue-redirected'] })
        app.exit(0)
        return
      }
    } catch (error) {
      trace(`startup recovery failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    const message = error?.code === 'EADDRINUSE'
      ? 'Другая копия Cue уже работает. Закройте её и попробуйте запустить приложение снова.'
      : Object.values(presentError(error, 'startup')).filter(Boolean).join('. ')
    await dialog.showMessageBox({ type: 'error', title: 'Cue', message: 'Не удалось запустить приложение', detail: message })
    app.quit()
  }

  const start = async () => {
  trace('ready')
  if (!app.isPackaged && app.dock) app.dock.setIcon(developmentIcon)
  const developmentPanelUrl = !app.isPackaged ? process.env.STREAM_POLLS_PANEL_URL?.trim() : ''
  const developmentOrigins = developmentPanelUrl
    ? [new URL(developmentPanelUrl).origin, ...Array.from({ length: 20 }, (_, index) => `http://127.0.0.1:${5173 + index}`)]
    : []
  const preferencesPath = join(app.getPath('userData'), 'desktop-preferences.json')
  desktopPreferences = await loadDesktopPreferences(preferencesPath)
  trace(`preferences loaded: background ${desktopPreferences.runInBackground}, channel ${desktopPreferences.updateChannel}`)
  const loginSettings = app.getLoginItemSettings(loginItemQuery(process.platform))
  const launchedAtLogin = wasLaunchedAtLogin({
    platform: process.platform,
    argv: process.argv,
    settings: loginSettings,
    packaged: app.isPackaged,
  })
  let startupTrayActive = launchedAtLogin
  trace(launchedAtLogin ? 'launched at login: staying in the tray' : 'interactive launch')
  if (startupTrayActive && app.dock) app.dock.hide()

  // Visible right away, before the chat database and server load, so a slow
  // or stuck start is never just a background process without a window.
  if (!startupTrayActive) {
    try {
      splash = new BrowserWindow({
        width: 380, height: 240, frame: false, resizable: false, minimizable: false, maximizable: false,
        fullscreenable: false, show: false, center: true, title: 'Cue',
        backgroundColor: windowThemes.lime.color,
        icon: app.isPackaged ? undefined : developmentIcon,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
      })
      splash.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      splash.webContents.on('will-navigate', event => event.preventDefault())
      splash.on('closed', () => { splash = undefined })
      revealMainWindow = () => { if (splash && !splash.isDestroyed()) { splash.show(); splash.focus() } }
      await splash.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(splashHtml({ logPath: startupLog?.file || '', background: windowThemes.lime.color, foreground: windowThemes.lime.symbolColor }))}`)
      splash.show()
      // Let the window paint before synchronous startup work begins.
      await new Promise(resolve => setTimeout(resolve, 50))
      trace('splash shown')
    } catch (error) {
      trace(`splash unavailable: ${error instanceof Error ? error.message : String(error)}`)
      closeSplash()
    }
  }

  const packagedPlugins = app.isPackaged
    ? join(process.resourcesPath, 'stream-dock-plugins')
    : resolve(app.getAppPath(), 'build', 'stream-dock-plugins')
  const streamDockFixtureRoot = !app.isPackaged && process.env.STREAM_DOCK_FIXTURE_ROOT
    ? resolve(process.env.STREAM_DOCK_FIXTURE_ROOT)
    : ''
  const streamDockPaths = createStreamDockPaths({
    appData: streamDockFixtureRoot || app.getPath('appData'),
    programFiles: process.env.ProgramFiles,
    programFilesX86: process.env['ProgramFiles(x86)'],
    windowsDir: process.env.WINDIR,
    packagedPlugins,
  })
  if (streamDockFixtureRoot) streamDockPaths.ajazzExe = join(streamDockFixtureRoot, 'Stream Dock AJAZZ.exe')
  streamDock = createStreamDockManager({
    paths: streamDockPaths,
    platform: streamDockFixtureRoot ? 'win32' : process.platform,
    processes: streamDockFixtureRoot
      ? { running: async () => true, stop: async () => {}, start: async () => {} }
      : createStreamDockProcessAdapter(),
    compileProjectChatPlugin: streamDockFixtureRoot
      ? target => writeFile(join(target, 'ProjectChatPlugin.exe'), 'development fixture')
      : createProjectChatPluginCompiler(),
  })
  protocol.handle('stream-dock-icon', request => {
    const id = new URL(request.url).pathname.replace(/^\//u, '')
    const path = streamDock.iconPath(id)
    return path ? net.fetch(pathToFileURL(path).toString()) : new Response('Not found', { status: 404 })
  })

  let configuredUrl = ''
  let currentReleaseNotes = ''
  try {
    const configFile = app.isPackaged ? join(process.resourcesPath, 'update-config.json') : new URL('./update-config.json', import.meta.url)
    const config = JSON.parse(await readFile(configFile, 'utf8'))
    configuredUrl = typeof config.url === 'string' ? config.url.trim().replace(/\/$/u, '') : ''
  } catch { /* the UI will report that the release source is not configured */ }
  try {
    currentReleaseNotes = await readFile(
      app.isPackaged
        ? join(app.getAppPath(), 'build', 'release-notes.md')
        : new URL('../build/release-notes.md', import.meta.url),
      'utf8',
    )
  } catch { /* release notes are optional for local development */ }
  const updateUrl = process.env.STREAM_POLLS_UPDATE_URL?.trim().replace(/\/$/u, '') || configuredUrl
  if (app.isPackaged && updateUrl) runtimeSource = createVersionSource(updateUrl)
  let syncNotices = async () => null
  const sendUpdate = state => {
    if (state.phase === 'error') diagnostics.record({ source: 'updates', error: state.message })
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('updates:state', state)
    void syncNotices()
  }
  const updates = createUpdateController({ autoUpdater, currentVersion: app.getVersion(), currentReleaseNotes, channel: versionChannel(app.getVersion()), isPackaged: app.isPackaged, updateUrl, emit: sendUpdate })

  // Development only: STREAM_POLLS_FAKE_UPDATE=0.9.0 simulates an installer offer,
  // so the banner, tray mark and OS notification can be tried with `npm run desktop`.
  const fakeVersion = !app.isPackaged ? process.env.STREAM_POLLS_FAKE_UPDATE?.trim() || '' : ''
  let fakeUpdate = validVersion(fakeVersion)
    ? { phase: 'available', currentVersion: app.getVersion(), availableVersion: fakeVersion, progress: 0, releaseNotes: ['Тестовое обновление для режима разработки'], channel: 'stable', message: '' }
    : null
  const updateSnapshot = () => fakeUpdate ? { ...fakeUpdate } : updates.snapshot()
  let updatesChecking = false
  let refreshTray = () => {}
  const showNotification = (title, body) => {
    if (!Notification.isSupported()) return
    const notification = new Notification({ title, body, icon: app.isPackaged ? undefined : developmentIcon })
    notification.on('click', () => revealMainWindow?.())
    notification.show()
  }
  const windowHidden = () => !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible() || mainWindow.isMinimized()
  const notices = createUpdateNotices({
    file: join(userDataPath, 'update-notices.json'),
    emit: notice => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('updates:notice', notice)
      refreshTray()
    },
    notify: notice => showNotification(`Доступна версия Cue ${notice.version}`, 'Откройте Cue, чтобы обновиться, или отложите уведомление.'),
  })
  await notices.initialize()
  syncNotices = () => notices.sync({
    update: updateSnapshot(),
    versions: versions.snapshot(),
    preferredChannel: desktopPreferences.updateChannel,
    currentVersion: app.getVersion(),
    windowHidden: windowHidden(),
  }).catch(error => { diagnostics.record({ source: 'updates:notice', error }); return null })
  onVersionsChange = () => void syncNotices()
  const checkForUpdates = async ({ manual = false } = {}) => {
    if (updatesChecking) return
    updatesChecking = true
    refreshTray()
    try {
      if (fakeUpdate) await new Promise(resolve => setTimeout(resolve, 600))
      else await Promise.allSettled([updates.check(), versions.snapshot().supported ? versions.check() : null])
    } finally { updatesChecking = false }
    const notice = await syncNotices()
    refreshTray()
    if (!manual) return
    if (notice && !notice.dismissed) showNotification(`Доступна версия Cue ${notice.version}`, 'Нажмите «Обновить» в меню Cue или в окне приложения.')
    else if (!app.isPackaged) showNotification('Cue', 'Проверка обновлений доступна в установленной версии.')
    else if (!updateUrl) showNotification('Cue', 'Адрес обновлений ещё не настроен.')
    else if (updates.snapshot().phase === 'error') showNotification('Не удалось проверить обновления', updates.snapshot().message)
    else showNotification('Cue', 'Установлена последняя версия.')
  }
  const simulateFakeUpdate = async () => {
    if (fakeUpdate.phase === 'ready') {
      await dialog.showMessageBox({ type: 'info', title: 'Cue', message: 'Режим разработки', detail: `В установленной версии Cue сейчас перезапустился бы с версией ${fakeUpdate.availableVersion}.` })
      return false
    }
    if (fakeUpdate.phase !== 'available') return false
    for (const progress of [0, 25, 50, 75]) {
      fakeUpdate = { ...fakeUpdate, phase: 'downloading', progress }
      await syncNotices()
      await new Promise(resolve => setTimeout(resolve, 450))
    }
    fakeUpdate = { ...fakeUpdate, phase: 'ready', progress: 100 }
    await syncNotices()
    return true
  }
  let activateVersion = async () => false
  // Same explicit two steps as in Settings: download first, restart on the second press.
  const applyUpdate = async () => {
    const notice = notices.snapshot()
    if (!notice) throw new Error('Новых версий пока нет.')
    if (fakeUpdate) return simulateFakeUpdate()
    if (notice.source === 'updater') {
      if (notice.phase === 'ready') return updates.install()
      if (notice.phase === 'available') await updates.download()
      return true
    }
    if (notice.phase === 'available') { await versions.download(notice.channel); return true }
    if (notice.phase === 'ready') return activateVersion(notice.channel)
    return false
  }

  const openMainWindow = async () => {
    trace('starting local server')
    const branch = versionChannel(app.getVersion())
    if (app.isPackaged && branch === 'beta') { trace('preparing beta data'); await seedBetaData(userDataPath) }
    serverApp = await createApp({
      trace: message => trace(`server: ${message}`),
      dataDir: versionDataDirectory(userDataPath, app.isPackaged ? branch : 'stable'),
      twitchOptions: { filename: join(userDataPath, 'app-data', 'twitch.json') },
      allowedOrigins: developmentOrigins,
      diagnostics,
    })
    const port = Number(process.env.PORT || 4317)
    const url = await serverApp.listen(port)
    const panelUrl = developmentPanelUrl || url
    const api = createPanelApi({ baseUrl: url })
    const quickLaunchUrl = developmentPanelUrl ? new URL('/quick-launch.html', developmentPanelUrl).href : `${url}/quick-launch`
    trace(`server listening at ${url}`)
    mainWindow = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 920,
      minHeight: 680,
      backgroundColor: windowThemes.lime.color,
      autoHideMenuBar: true,
      show: false,
      title: 'Cue',
      titleBarStyle: 'hidden',
      ...(process.platform === 'darwin'
        ? { trafficLightPosition: { x: 13, y: 11 } }
        : { titleBarOverlay: windowThemes.lime }),
      icon: app.isPackaged ? undefined : developmentIcon,
      webPreferences: {
        preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    trace('main window created')
    mainWindow.webContents.on('render-process-gone', (_event, details) => diagnostics.record({ source: 'renderer', error: `Renderer stopped: ${details.reason}, exit ${details.exitCode}` }))
    const showMainWindow = () => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      startupTrayActive = false
      if (app.dock) void app.dock.show()
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.setSkipTaskbar(false)
      mainWindow.show()
      mainWindow.focus()
      syncTray()
    }
    let quickWindow
    const openQuickLaunch = () => {
      if (quickWindow && !quickWindow.isDestroyed()) {
        quickWindow.show()
        quickWindow.focus()
        return
      }
      const width = 380, height = 560
      const anchor = tray?.getBounds()
      let position = {}
      if (anchor?.width) {
        const area = screen.getDisplayMatching(anchor).workArea
        const below = anchor.y < area.y + area.height / 2
        position = {
          x: Math.round(Math.min(Math.max(anchor.x + anchor.width / 2 - width / 2, area.x + 8), area.x + area.width - width - 8)),
          y: Math.round(below ? Math.max(anchor.y + anchor.height + 6, area.y + 8) : Math.min(anchor.y - height - 6, area.y + area.height - height - 8)),
        }
      }
      quickWindow = new BrowserWindow({
        width, height, ...position,
        resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
        alwaysOnTop: true, skipTaskbar: true, show: false,
        title: 'Быстрый запуск — Cue',
        backgroundColor: windowThemes.lime.color,
        autoHideMenuBar: true,
        icon: app.isPackaged ? undefined : developmentIcon,
        // No preload: the form only talks to the loopback server like any panel page.
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
      })
      quickWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      const keepOnQuickLaunch = (event, target) => { if (!isTrustedPanelUrl(target, quickLaunchUrl)) event.preventDefault() }
      quickWindow.webContents.on('will-navigate', keepOnQuickLaunch)
      quickWindow.webContents.on('will-redirect', keepOnQuickLaunch)
      quickWindow.once('ready-to-show', () => quickWindow?.show())
      quickWindow.on('closed', () => { quickWindow = undefined })
      void quickWindow.loadURL(quickLaunchUrl).catch(error => diagnostics.record({ source: 'quick-launch', error }))
    }
    const navigatePanel = view => {
      if (!trayViews.has(view)) return
      showMainWindow()
      mainWindow.webContents.send('desktop:navigate', { view })
    }
    const reportTrayError = (source, error) => {
      diagnostics.record({ source, error })
      const notice = presentError(error, source)
      showNotification(notice.title || 'Cue', notice.description || '')
    }
    let trayImages
    const trayIcons = () => {
      if (trayImages) return trayImages
      const base = nativeImage.createFromPath(trayIconPath)
      if (base.isEmpty()) throw new Error('Не удалось загрузить иконку трея.')
      let badged = nativeImage.createEmpty()
      try {
        for (const scaleFactor of base.getScaleFactors()) {
          const bitmap = base.toBitmap({ scaleFactor })
          const size = Math.round(Math.sqrt(bitmap.length / 4))
          badged.addRepresentation({ scaleFactor, buffer: nativeImage.createFromBitmap(badgeBitmap(bitmap), { width: size, height: size, scaleFactor }).toPNG() })
        }
      } catch (error) { diagnostics.record({ source: 'tray:badge', error }); badged = base }
      if (badged.isEmpty()) badged = base
      if (process.platform === 'darwin') { base.setTemplateImage(true); badged.setTemplateImage(true) }
      trayImages = { base, badged }
      return trayImages
    }
    let trayStatus = { twitch: null, poll: null }
    let trayTimer
    let traySignature = ''
    const trayActions = {
      open: showMainWindow,
      navigate: navigatePanel,
      quickLaunch: openQuickLaunch,
      setPollVisible: visible => {
        const poll = serverApp?.store.snapshot().poll
        if (!poll) return
        api.post('/api/command', { type: 'visibility', pollId: poll.id, visible })
          .then(() => updateTrayStatus())
          .catch(error => reportTrayError('tray:overlay', error))
      },
      checkUpdates: () => void checkForUpdates({ manual: true }),
      applyUpdate: () => {
        showMainWindow()
        applyUpdate().catch(error => reportTrayError('tray:update', error))
      },
      quit: () => {
        isQuitting = true
        app.quit()
      },
    }
    refreshTray = () => {
      if (!tray) return
      const notice = notices.snapshot()
      const state = { ...trayStatus, notice, updatesChecking, updatesAvailable: true }
      const marked = Boolean(notice?.visible)
      const signature = JSON.stringify([state, marked])
      if (signature === traySignature) return
      traySignature = signature
      tray.setImage(marked ? trayIcons().badged : trayIcons().base)
      tray.setToolTip(marked ? `Cue · ${updateNoticeLabel(notice)}` : 'Cue')
      tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate(state, trayActions)))
    }
    const updateTrayStatus = async () => {
      if (!tray || !serverApp) return
      const twitch = await api.get('/api/twitch').catch(() => null)
      const poll = serverApp?.store.snapshot().poll
      trayStatus = {
        twitch: twitch && { phase: twitch.phase, displayName: twitch.displayName || '', login: twitch.login || '' },
        poll: poll ? { visible: poll.visible } : null,
      }
      refreshTray()
    }
    const syncTray = () => {
      if (!desktopPreferences.runInBackground && !startupTrayActive) {
        clearInterval(trayTimer)
        trayTimer = undefined
        tray?.destroy()
        tray = undefined
        return
      }
      if (tray) return
      tray = new Tray(trayIcons().base)
      tray.setToolTip('Cue')
      traySignature = ''
      refreshTray()
      tray.on('click', showMainWindow)
      trayTimer = setInterval(() => void updateTrayStatus(), 4000)
      void updateTrayStatus()
    }
    revealMainWindow = showMainWindow
    const preferencesSnapshot = () => ({
      openAtLogin: app.getLoginItemSettings(loginItemQuery(process.platform)).openAtLogin,
      runInBackground: desktopPreferences.runInBackground,
      updateChannel: desktopPreferences.updateChannel,
      openAtLoginSupported: app.isPackaged && ['darwin', 'win32'].includes(process.platform),
      runInBackgroundSupported: true,
    })
    syncTray()
    mainWindow.on('close', event => {
      if (!desktopPreferences.runInBackground || isQuitting) return
      event.preventDefault()
      mainWindow.setSkipTaskbar(true)
      mainWindow.hide()
    })
    const secureHandler = createDesktopIpcHandler(() => mainWindow, panelUrl)
    const handleDesktop = (channel, handler) => {
      ipcMain.handle(channel, secureHandler(async (...args) => {
        try { return await handler(...args) }
        catch (error) {
          diagnostics.record({ source: channel, error })
          await diagnostics.flush()
          const notice = presentError(error, channel)
          throw new Error([notice.title, notice.description].filter(Boolean).join('. '))
        }
      }))
    }
    handleDesktop('desktop:get-info', () => ({ version: app.getVersion(), platform: process.platform, development: !app.isPackaged, update: updates.snapshot(), versions: versions.snapshot() }))
    handleDesktop('diagnostics:record', async message => {
      if (typeof message !== 'string' || message.length > 12000) throw new Error('Некорректная запись журнала.')
      diagnostics.record({ source: 'panel', error: message })
      await diagnostics.flush()
    })
    handleDesktop('versions:get', () => versions.snapshot())
    handleDesktop('versions:check', () => versions.check())
    handleDesktop('versions:download', branch => versions.download(branch))
    handleDesktop('versions:healthy', async () => {
      if (panelHealthy) return
      await versions.markHealthy()
      if (!panelHealthy) trace('panel healthy')
      panelHealthy = true
    })
    activateVersion = async branch => {
      const target = await versions.activate(branch)
      if (!target) return false
      isQuitting = true
      if (serverApp) {await serverApp.close(); serverApp = undefined}
      app.relaunch({execPath:target,args:['--cue-redirected']})
      app.quit()
      return true
    }
    handleDesktop('versions:activate', branch => activateVersion(branch))
    handleDesktop('update-notice:get', () => notices.snapshot())
    handleDesktop('update-notice:snooze', version => notices.snooze(version))
    handleDesktop('update-notice:dismiss', version => notices.dismiss(version))
    handleDesktop('update-notice:apply', () => applyUpdate())
    handleDesktop('updates:check', () => updates.check())
    handleDesktop('updates:download', () => updates.download())
    handleDesktop('updates:install', () => updates.install())
    handleDesktop('desktop:theme:set', theme => {
      if (!Object.hasOwn(windowThemes, theme)) throw new Error('Неизвестная тема приложения.')
      mainWindow.setBackgroundColor(windowThemes[theme].color)
      if (process.platform === 'win32') {
        mainWindow.setTitleBarOverlay(windowThemes[theme])
      }
    })
    handleDesktop('desktop:preferences:get', preferencesSnapshot)
    handleDesktop('desktop:preferences:set', async patch => {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Некорректные настройки приложения.')
      const allowed = ['openAtLogin', 'runInBackground', 'updateChannel']
      if (Object.keys(patch).some(key => !allowed.includes(key))) throw new Error('Неизвестная настройка приложения.')
      if ('openAtLogin' in patch) {
        if (typeof patch.openAtLogin !== 'boolean') throw new Error('Некорректная настройка автозапуска.')
        if (!preferencesSnapshot().openAtLoginSupported) throw new Error('Автозапуск доступен после установки приложения.')
        app.setLoginItemSettings(loginItemUpdate(process.platform, patch.openAtLogin))
      }
      if ('runInBackground' in patch && typeof patch.runInBackground !== 'boolean')
        throw new Error('Некорректная настройка фоновой работы.')
      if ('updateChannel' in patch && !['stable', 'beta'].includes(patch.updateChannel))
        throw new Error('Некорректный канал обновлений.')
      if ('runInBackground' in patch || 'updateChannel' in patch) {
        desktopPreferences = await saveDesktopPreferences(preferencesPath, {
          ...desktopPreferences,
          ...('runInBackground' in patch ? { runInBackground: patch.runInBackground } : {}),
          ...('updateChannel' in patch ? { updateChannel: patch.updateChannel } : {}),
        })
      }
      if ('runInBackground' in patch) {
        syncTray()
      }
      if ('updateChannel' in patch) {
        updates.setChannel(desktopPreferences.updateChannel)
        void syncNotices()
      }
      return preferencesSnapshot()
    })
    const handleStreamDock = handleDesktop
    handleStreamDock('stream-dock:status', () => streamDock.status())
    handleStreamDock('stream-dock:plugins', () => streamDock.listPlugins())
    handleStreamDock('stream-dock:icons', () => streamDock.listIcons())
    handleStreamDock('stream-dock:backups', () => streamDock.listBackups())
    handleStreamDock('stream-dock:choose-plugin', async () => {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Выберите папку плагина Stream Deck',
        properties: ['openDirectory'],
      })
      return result.canceled ? null : streamDock.inspectPlugin(result.filePaths[0])
    })
    handleStreamDock('stream-dock:install', sourceKey => streamDock.installSource(sourceKey))
    handleStreamDock('stream-dock:uninstall', pluginId => streamDock.uninstallPlugin(pluginId))
    handleStreamDock('stream-dock:restore', backupId => streamDock.restoreBackup(backupId))
    handleStreamDock('stream-dock:import-icon-files', async () => {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Выберите иконки',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Изображения', extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'webp'] }],
      })
      return result.canceled ? null : streamDock.importIconFiles(result.filePaths)
    })
    handleStreamDock('stream-dock:import-icon-folder', async () => {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Выберите папку с иконками',
        properties: ['openDirectory'],
      })
      return result.canceled ? null : streamDock.importIconFolder(result.filePaths[0])
    })
    handleStreamDock('stream-dock:copy-icon-path', id => {
      const path = streamDock.iconPath(id)
      if (!path) throw new Error('Иконка не найдена. Обновите библиотеку.')
      clipboard.writeText(path)
      return true
    })
    handleStreamDock('stream-dock:reveal-icon', id => {
      const path = streamDock.iconPath(id)
      if (!path) throw new Error('Иконка не найдена. Обновите библиотеку.')
      shell.showItemInFolder(path)
      return true
    })
    mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
      if (/^https?:\/\//u.test(target)) void shell.openExternal(target)
      return { action: 'deny' }
    })
    const restrictNavigation = (event, target) => {
      if (isTrustedPanelUrl(target, panelUrl)) return
      event.preventDefault()
    }
    mainWindow.webContents.on('will-navigate', restrictNavigation)
    mainWindow.webContents.on('will-redirect', restrictNavigation)
    mainWindow.once('ready-to-show', () => {
      trace('main window ready')
      closeSplash()
      if (startupTrayActive) {
        mainWindow.setSkipTaskbar(true)
        return
      }
      showMainWindow()
    })
    await mainWindow.loadURL(panelUrl)
    trace('window loaded')
    if (!app.isPackaged && process.env.STREAM_POLLS_SCREENSHOT) {
      await new Promise(resolve => setTimeout(resolve, 800))
      const image = await mainWindow.webContents.capturePage()
      await writeFile(process.env.STREAM_POLLS_SCREENSHOT, image.toPNG())
    }
    // Checks run quietly in the background; downloads and version changes stay explicit.
    void syncNotices()
    setTimeout(() => void checkForUpdates(), 15_000)
    setInterval(() => void checkForUpdates(), 6 * 60 * 60 * 1000)
    // Lets an expired "Позже" bring the banner and tray mark back without a new check.
    setInterval(() => notices.refresh(), 10 * 60 * 1000)
  }
  await openMainWindow()
  }

  trace('waiting for ready')
  void app.whenReady().then(start).catch(handleStartupFailure)
  app.on('window-all-closed', () => {
    // Closing a startup splash must leave time for recovery or the error dialog.
    if (mainWindow && !desktopPreferences.runInBackground) app.quit()
  })
  app.on('before-quit', () => {
    isQuitting = true
    if (serverApp) void serverApp.close()
  })
}

}
