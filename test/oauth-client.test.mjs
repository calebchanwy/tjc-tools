import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadOAuthClient } from '../oauth-client.mjs'

test('remembers only the selected OAuth client path and handles moved or invalid files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tjc-oauth-test-'))
  const first = join(dir, 'first.json')
  const second = join(dir, 'second.json')
  const bad = join(dir, 'bad.json')
  const settings = join(dir, 'settings')
  const client = { installed: { client_id: 'test-client', client_secret: 'test-secret' } }
  writeFileSync(first, JSON.stringify(client))
  writeFileSync(second, JSON.stringify(client))
  writeFileSync(bad, '{}')
  try {
    assert.equal(await loadOAuthClient(settings, async () => { throw new Error('Unexpected file picker') }, false, { allowPrompt: false }), null)
    assert.deepEqual(await loadOAuthClient(settings, async () => first), client)
    const saved = readFileSync(join(settings, 'oauth-client-path.json'), 'utf8')
    assert.deepEqual(JSON.parse(saved), { path: first })
    assert.ok(!saved.includes('test-secret'))
    assert.deepEqual(await loadOAuthClient(settings, async () => { throw new Error('Unexpected file picker') }), client)
    await assert.rejects(loadOAuthClient(settings, async () => bad, true), /desktop client JSON/)
    assert.deepEqual(JSON.parse(readFileSync(join(settings, 'oauth-client-path.json'), 'utf8')), { path: first })
    unlinkSync(first)
    assert.deepEqual(await loadOAuthClient(settings, async () => second), client)
    assert.deepEqual(JSON.parse(readFileSync(join(settings, 'oauth-client-path.json'), 'utf8')), { path: second })
    await assert.rejects(loadOAuthClient(settings, async () => null, true), /cancelled/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
