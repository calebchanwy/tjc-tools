import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function createSessionStore(directory, safeStorage, platform = process.platform) {
  const path = join(directory, 'google-session.enc')

  function ensureSecureStorage() {
    if (!safeStorage.isEncryptionAvailable() ||
        (platform === 'linux' && !['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(safeStorage.getSelectedStorageBackend()))) {
      throw new Error('Secure system credential storage is unavailable.')
    }
  }

  function clear() {
    try { unlinkSync(path) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }

  function save(session) {
    ensureSecureStorage()
    if (typeof session?.clientId !== 'string' || !session.clientId ||
        typeof session?.refreshToken !== 'string' || !session.refreshToken) throw new Error('Invalid Google session.')
    const encrypted = safeStorage.encryptString(JSON.stringify({ version: 1, clientId: session.clientId, refreshToken: session.refreshToken }))
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`
    try {
      writeFileSync(temporary, encrypted, { mode: 0o600, flag: 'wx' })
      renameSync(temporary, path)
    } catch (error) {
      try { unlinkSync(temporary) } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') throw new AggregateError([error, cleanupError], 'Could not save or clean up the Google session.', { cause: cleanupError })
      }
      throw error
    }
  }

  function load() {
    let encrypted
    try { encrypted = readFileSync(path) } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
    ensureSecureStorage()
    let session
    try { session = JSON.parse(safeStorage.decryptString(encrypted)) } catch (error) {
      throw new Error('Could not unlock the saved Google sign-in.', { cause: error })
    }
    if (session?.version !== 1 || typeof session.clientId !== 'string' || !session.clientId ||
        typeof session.refreshToken !== 'string' || !session.refreshToken) {
      throw new Error('The saved Google sign-in is invalid.')
    }
    return { clientId: session.clientId, refreshToken: session.refreshToken }
  }

  return { load, save, clear }
}
