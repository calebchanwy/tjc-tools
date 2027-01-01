import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export async function loadOAuthClient(settingsDir, chooseFile, reconfigure = false, { allowPrompt = true } = {}) {
  const settingsPath = join(settingsDir, 'oauth-client-path.json')
  let clientPath
  if (!reconfigure) {
    try {
      const settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
      if (typeof settings.path !== 'string' || !settings.path) throw new Error('Invalid saved Google app setup.')
      clientPath = settings.path
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Could not read Google app setup: ${error.message}`, { cause: error })
    }
  }
  if (clientPath) {
    try {
      statSync(clientPath)
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Could not access the Google client file: ${error.message}`, { cause: error })
      clientPath = undefined
    }
  }
  const selected = !clientPath
  if (selected) {
    if (!allowPrompt) return null
    clientPath = await chooseFile()
    if (!clientPath) throw new Error('Google app setup was cancelled.')
  }
  let credentials
  try {
    if (statSync(clientPath).size > 1024 * 1024) throw new Error('The file must be at most 1 MiB.')
    credentials = JSON.parse(readFileSync(clientPath, 'utf8'))
  } catch (error) {
    throw new Error(`Could not read the Google client file: ${error.message}`, { cause: error })
  }
  const client = credentials?.installed
  if (typeof client?.client_id !== 'string' || !client.client_id ||
      typeof client?.client_secret !== 'string' || !client.client_secret) {
    throw new Error('Choose a Google OAuth desktop client JSON file.')
  }
  if (selected) {
    mkdirSync(settingsDir, { recursive: true, mode: 0o700 })
    writeFileSync(settingsPath, JSON.stringify({ path: clientPath }) + '\n', { mode: 0o600 })
  }
  return credentials
}
