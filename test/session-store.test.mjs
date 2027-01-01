import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSessionStore } from '../session-store.mjs'

test('session store uses platform encryption and refuses unsafe backends', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tjc-secure-session-'))
  const safeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: value => Buffer.from(Buffer.from(value).toString('base64')),
    decryptString: value => Buffer.from(value.toString(), 'base64').toString()
  }
  try {
    const store = createSessionStore(dir, safeStorage, 'linux')
    const session = { clientId: 'client', refreshToken: 'test-refresh-token' }
    assert.equal(store.load(), null)
    store.save(session)
    assert.ok(!readFileSync(join(dir, 'google-session.enc'), 'utf8').includes(session.refreshToken))
    assert.deepEqual(store.load(), session)
    const unavailable = createSessionStore(dir, { ...safeStorage, isEncryptionAvailable: () => false }, 'darwin')
    assert.throws(() => unavailable.load(), /Secure system credential storage is unavailable/)
    const unsafe = createSessionStore(dir, { ...safeStorage, getSelectedStorageBackend: () => 'basic_text' }, 'linux')
    assert.throws(() => unsafe.save(session), /Secure system credential storage is unavailable/)
    assert.deepEqual(store.load(), session)
    store.clear()
    assert.equal(store.load(), null)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
