import { cp, lstat, mkdtemp, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'

async function existingPath(path) {
  try { return await lstat(path) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

export async function restoreBetaOnlyData(userData) {
  const stable = join(userData, 'app-data')
  const beta = join(userData, 'app-data-beta')
  if (await existingPath(stable) || !(await existingPath(beta))?.isDirectory()) return false

  const staging = await mkdtemp(join(userData, '.stable-data-'))
  try {
    await cp(beta, staging, {
      recursive: true,
      filter: path => basename(path) !== 'twitch.json' && !path.endsWith('-shm'),
    })
    await rename(staging, stable)
    return true
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
