import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test('desktop sign-in survives restart, refreshes access, and signs out', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tjc-session-test-'))
  const sessionPath = join(dir, 'session.json')
  const moduleUrl = new URL('../app.mjs', import.meta.url).href
  const mock = fileURLToPath(new URL('../test-support/mock-youtube.mjs', import.meta.url))
  const script = `
    import { startServer } from ${JSON.stringify(moduleUrl)};
    import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
    const path = process.env.TEST_SESSION;
    const store = {
      load: () => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null,
      save: value => { if (process.env.FAIL_SAVE === '1') throw new Error('test storage failure'); writeFileSync(path, JSON.stringify(value)); },
      clear: () => { if (existsSync(path)) unlinkSync(path) }
    };
    const mock = globalThis.fetch;
    const networkFetch = async (input, options) => {
      const url = new URL(input);
      if (url.hostname === 'oauth2.googleapis.com') {
        const grant = new URLSearchParams(options.body).get('grant_type');
        console.log('GRANT ' + grant);
        if (grant === 'refresh_token' && process.env.FAIL_REFRESH === '1') {
          return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
        }
        return new Response(JSON.stringify(grant === 'authorization_code'
          ? { access_token: 'initial', expires_in: 1, ...(process.env.NO_REFRESH === '1' ? {} : { refresh_token: 'refresh' }) }
          : { access_token: 'renewed', expires_in: 3600, ...(process.env.ROTATE_REFRESH === '1' ? { refresh_token: 'rotated' } : {}) }), { status: 200 });
      }
      if (url.pathname.endsWith('/liveBroadcasts') && options.headers.authorization !== 'Bearer renewed') {
        throw new Error('Expected renewed token');
      }
      return mock(input, options);
    };
    console.log('BASE ' + await startServer({
      sessionStore: store, networkFetch,
      getOAuthClient: async () => ({ installed: { client_id: 'client', client_secret: 'secret' } }),
      openAuthUrl: async url => console.log('OPEN ' + url)
    }));
  `
  let child
  async function start({ failRefresh = false, failSave = false, noRefresh = false, rotateRefresh = false } = {}) {
    child = spawn(process.execPath, ['--import', mock, '--input-type=module', '--eval', script], {
      env: { ...process.env, TEST_SESSION: sessionPath, FAIL_REFRESH: failRefresh ? '1' : '0',
        FAIL_SAVE: failSave ? '1' : '0', NO_REFRESH: noRefresh ? '1' : '0', ROTATE_REFRESH: rotateRefresh ? '1' : '0', HOME: dir },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let output = ''
    let stderr = ''
    child.stderr.on('data', data => { stderr += data })
    const base = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server did not start.')), 5000)
      child.once('error', reject)
      child.once('exit', code => reject(new Error(`Server exited ${code}: ${stderr}`)))
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', data => {
        output += data
        const found = output.match(/BASE (http:\/\/127\.0\.0\.1:\d+)/)
        if (found) { clearTimeout(timer); resolve(found[1]) }
      })
    })
    const csrf = (await (await fetch(base)).text()).match(/name="tjc-token" content="([a-f0-9]+)"/)?.[1]
    assert.ok(csrf)
    const headers = { 'content-type': 'application/json', 'x-tjc-token': csrf, origin: base }
    const post = (path, body = {}) => fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
    const status = async () => (await fetch(`${base}/api/status`, { headers })).json()
    async function settled() {
      for (let i = 0; i < 100; i++) {
        const result = await status()
        if (!result.busy) return result
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      throw new Error('Sign-in restoration timed out.')
    }
    return { base, post, settled, output: () => output }
  }
  async function stop() {
    if (!child) return
    const current = child
    child = null
    current.kill('SIGTERM')
    await new Promise(resolve => current.once('exit', resolve))
  }
  try {
    let app = await start({ rotateRefresh: true })
    assert.equal((await app.settled()).account ?? null, null)
    assert.equal((await app.post('/api/auth')).status, 200)
    const authUrl = new URL(app.output().match(/OPEN (https:\/\/\S+)/)[1])
    assert.equal(authUrl.searchParams.get('access_type'), 'offline')
    assert.equal(authUrl.searchParams.get('prompt'), 'select_account consent')
    assert.equal((await fetch(`${app.base}/oauth/callback?state=${authUrl.searchParams.get('state')}&code=fake`)).status, 200)
    assert.ok(existsSync(sessionPath))
    assert.equal((await app.post('/api/broadcasts/list')).status, 200)
    assert.match(app.output(), /GRANT refresh_token/)
    assert.equal(JSON.parse(readFileSync(sessionPath, 'utf8')).refreshToken, 'rotated')
    await stop()

    app = await start({ failRefresh: true })
    const failed = await app.settled()
    assert.equal(failed.account, null)
    assert.match(failed.sessionNotice, /expired or was revoked/)
    assert.ok(existsSync(sessionPath))
    await stop()

    app = await start()
    assert.equal((await app.settled()).account.channel.title, 'Test channel')
    assert.match(app.output(), /GRANT refresh_token/)
    assert.equal((await app.post('/api/signout')).status, 200)
    assert.equal(existsSync(sessionPath), false)
    await stop()

    app = await start()
    assert.equal((await app.settled()).account ?? null, null)
    assert.doesNotMatch(app.output(), /GRANT refresh_token/)
    await stop()

    writeFileSync(sessionPath, JSON.stringify({ clientId: 'other-client', refreshToken: 'refresh' }))
    app = await start()
    const mismatch = await app.settled()
    assert.match(mismatch.sessionNotice, /client is unavailable or has changed/)
    assert.doesNotMatch(app.output(), /GRANT refresh_token/)
    assert.equal((await app.post('/api/signout')).status, 200)
    assert.equal(existsSync(sessionPath), false)
    await stop()

    for (const [options, expected] of [
      [{ noRefresh: true }, /did not provide a refresh token/],
      [{ failSave: true }, /could not save your sign-in securely: test storage failure/]
    ]) {
      app = await start(options)
      assert.equal((await app.post('/api/auth')).status, 200)
      const url = new URL(app.output().match(/OPEN (https:\/\/\S+)/)[1])
      assert.equal((await fetch(`${app.base}/oauth/callback?state=${url.searchParams.get('state')}&code=fake`)).status, 200)
      const status = await app.settled()
      assert.equal(status.account.channel.title, 'Test channel')
      assert.match(status.sessionNotice, expected)
      assert.equal(existsSync(sessionPath), false)
      await stop()
    }
  } finally {
    await stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
