import semver from 'semver'

export const isStableVersion = version => typeof version === 'string' && semver.valid(version) !== null && semver.prerelease(version) === null
export const isNewStableVersion = (version, current) => isStableVersion(version) && typeof current === 'string' && semver.valid(current) !== null && semver.gt(version, current)

const cleanError = error => {
  const message = error instanceof Error ? error.message : String(error || 'Неизвестная ошибка')
  return message.replace(/^Error:\s*/u, '').slice(0, 240)
}

const cleanReleaseNotes = value => {
  const notes = Array.isArray(value)
    ? value.flatMap(entry => typeof entry === 'string' ? entry : entry?.note || '')
    : [value]
  return notes
    .flatMap(note => String(note || '').split(/\r?\n/u))
    .map(note => note.replace(/^\s*(?:[-*+]\s+|#{1,6}\s*)/u, '').trim())
    .filter(note => note && !/^v?\d+\.\d+\.\d+$/iu.test(note))
    .slice(0, 6)
    .map(note => note.slice(0, 180))
}

const updateFeed = updateUrl => {
  const github = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases(?:\/|$)/iu.exec(updateUrl)
  return github
    ? { provider: 'github', owner: github[1], repo: github[2] }
    : { provider: 'generic', url: updateUrl }
}

const restingState = ({ isPackaged, updateUrl }) => ({
  phase: !isPackaged ? 'development' : updateUrl ? 'idle' : 'unconfigured',
  message: !isPackaged
    ? 'Проверка обновлений доступна в установленной версии.'
    : updateUrl ? '' : 'Адрес обновлений ещё не настроен.',
})

export function createUpdateController({ autoUpdater, currentVersion, currentReleaseNotes = '', isPackaged, updateUrl, emit = () => {} }) {
  const installedReleaseNotes = cleanReleaseNotes(currentReleaseNotes)
  let state = {
    phase: restingState({ isPackaged, updateUrl }).phase,
    currentVersion,
    availableVersion: null,
    progress: 0,
    releaseNotes: installedReleaseNotes,
    message: restingState({ isPackaged, updateUrl }).message,
  }
  const publish = patch => {
    state = { ...state, ...patch }
    emit({ ...state })
    return { ...state }
  }

  if (isPackaged && updateUrl) {
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.setFeedURL(updateFeed(updateUrl))
    autoUpdater.channel = 'latest'
    autoUpdater.allowPrerelease = false
    autoUpdater.allowDowngrade = false
    const publishCurrent = () => publish({ phase: 'current', availableVersion: null, progress: 0, releaseNotes: installedReleaseNotes, message: 'Установлена последняя версия.' })
    autoUpdater.on('checking-for-update', () => publish({ phase: 'checking', message: '' }))
    autoUpdater.on('update-available', info => {
      if (!isNewStableVersion(info.version, currentVersion)) return publishCurrent()
      return publish({
        phase: 'available',
        availableVersion: info.version,
        progress: 0,
        releaseNotes: cleanReleaseNotes(info.releaseNotes),
        message: '',
      })
    })
    autoUpdater.on('update-not-available', publishCurrent)
    autoUpdater.on('download-progress', info => {
      if (state.phase === 'downloading') publish({ progress: Math.round(info.percent), message: '' })
    })
    autoUpdater.on('update-downloaded', info => {
      if (state.phase !== 'downloading' || info.version !== state.availableVersion) return
      const notes = cleanReleaseNotes(info.releaseNotes)
      publish({
        phase: 'ready',
        progress: 100,
        releaseNotes: notes.length ? notes : state.releaseNotes,
        message: 'Обновление готово к установке.',
      })
    })
    autoUpdater.on('error', error => publish({ phase: 'error', message: cleanError(error) }))
  }

  return {
    snapshot: () => ({ ...state }),
    async check() {
      if (!isPackaged || !updateUrl) return { ...state }
      if (['checking', 'downloading', 'ready'].includes(state.phase)) return { ...state }
      publish({ phase: 'checking', message: '' })
      try { await autoUpdater.checkForUpdates() }
      catch (error) { publish({ phase: 'error', message: cleanError(error) }) }
      return { ...state }
    },
    async download() {
      if (state.phase !== 'available') return { ...state }
      publish({ phase: 'downloading', progress: 0, message: '' })
      try { await autoUpdater.downloadUpdate() }
      catch (error) { publish({ phase: 'error', message: cleanError(error) }) }
      return { ...state }
    },
    install() {
      if (state.phase !== 'ready') return false
      autoUpdater.quitAndInstall(true, true)
      return true
    },
  }
}
