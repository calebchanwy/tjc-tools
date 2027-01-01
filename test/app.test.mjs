import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test('desktop sign-in opens the browser and the server protects its access key', async () => {
  const moduleUrl = new URL('../app.mjs', import.meta.url).href
  const mockUrl = fileURLToPath(new URL('../test-support/mock-youtube.mjs', import.meta.url))
  const child = spawn(process.execPath, ['--import', mockUrl, '--input-type=module', '--eval',
    `import { startServer } from ${JSON.stringify(moduleUrl)};
     let attempts = 0;
     const networkFetch = globalThis.fetch;
     globalThis.fetch = () => { throw new Error('Unexpected default network fetch'); };
     console.log(await startServer({
       desktopKey: 'test-desktop-key',
       getOAuthClient: async () => ({ installed: { client_id: 'test', client_secret: 'test' } }),
       networkFetch,
       openAuthUrl: async url => {
         if (attempts++ === 0) throw new Error('browser unavailable');
         console.log('OPEN ' + url);
       }
     }));`
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', data => { stderr += data })
  try {
    const base = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server did not start.')), 5000)
      child.once('error', reject)
      child.once('exit', code => reject(new Error(`Server exited ${code}: ${stderr}`)))
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', data => {
        const found = data.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (found) { clearTimeout(timer); resolve(found[0]) }
      })
    })
    assert.equal((await fetch(base)).status, 403)
    assert.equal((await fetch(base, { headers: { 'x-tjc-desktop-key': 'wrong' } })).status, 403)
    const response = await fetch(base, { headers: { 'x-tjc-desktop-key': 'test-desktop-key' } })
    assert.equal(response.status, 200)
    const csrf = (await response.text()).match(/name="tjc-token" content="([a-f0-9]+)"/)?.[1]
    assert.ok(csrf)
    assert.equal((await fetch(`${base}/api/status`, { headers: { 'x-tjc-token': csrf } })).status, 403)
    assert.equal((await fetch(`${base}/api/status`, {
      headers: { 'x-tjc-desktop-key': 'test-desktop-key', 'x-tjc-token': csrf }
    })).status, 200)
    assert.equal((await fetch(`${base}/oauth/callback?state=invalid`)).status, 400)
    const headers = { 'content-type': 'application/json', 'x-tjc-desktop-key': 'test-desktop-key', 'x-tjc-token': csrf, origin: base }
    const configure = await fetch(`${base}/api/oauth/configure`, { method: 'POST', headers, body: '{}' })
    assert.deepEqual(await configure.json(), { configured: true })
    const failed = await fetch(`${base}/api/auth`, { method: 'POST', headers, body: '{}' })
    assert.equal(failed.status, 400)
    assert.match((await failed.json()).error, /Could not open Google sign-in: browser unavailable/)
    const opened = new Promise(resolve => {
      child.stdout.on('data', data => {
        const found = data.match(/OPEN (https:\/\/\S+)/)
        if (found) resolve(found[1])
      })
    })
    const auth = await fetch(`${base}/api/auth`, {
      method: 'POST',
      headers,
      body: '{}'
    })
    assert.deepEqual(await auth.json(), { opened: true })
    const authUrl = new URL(await opened)
    assert.equal(authUrl.origin, 'https://accounts.google.com')
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256')
    assert.equal((await fetch(`${base}/oauth/callback?state=${authUrl.searchParams.get('state')}&code=fake`)).status, 200)
    const status = await fetch(`${base}/api/status`, {
      headers: { 'x-tjc-desktop-key': 'test-desktop-key', 'x-tjc-token': csrf }
    })
    assert.equal((await status.json()).account.channel.title, 'Test channel')
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
  }
})

for (const mode of ['standalone', 'injected']) test(`${mode} app signs in, reviews, schedules, and refuses unreviewed changes`, async () => {
  const home = mkdtempSync(join(tmpdir(), 'tjc-web-test-'))
  const moduleUrl = new URL('../app.mjs', import.meta.url).href
  const entry = mode === 'standalone'
    ? [fileURLToPath(new URL('../app.mjs', import.meta.url))]
    : ['--input-type=module', '--eval', `
      import { startServer } from ${JSON.stringify(moduleUrl)};
      const networkFetch = globalThis.fetch;
      globalThis.fetch = () => { throw new Error('Unexpected default network fetch'); };
      console.log(await startServer({ networkFetch }));
    `]
  const child = spawn(process.execPath, [
    '--import', fileURLToPath(new URL('../test-support/mock-youtube.mjs', import.meta.url)),
    ...entry
  ], { env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', data => { stderr += data })
  try {
    const base = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server did not start.')), 5000)
      child.once('error', reject)
      child.once('exit', code => reject(new Error(`Server exited ${code}: ${stderr}`)))
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', data => {
        const found = data.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (found) { clearTimeout(timer); resolve(found[0]) }
      })
    })
    const html = await (await fetch(base)).text()
    const csrf = html.match(/name="tjc-token" content="([a-f0-9]+)"/)?.[1]
    assert.ok(csrf)
    assert.equal((await fetch(`${base}/api/status`)).status, 403)
    const headers = { 'content-type': 'application/json', 'x-tjc-token': csrf, origin: base }
    const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
    assert.equal((await fetch(`${base}/api/auth`, { method: 'POST', headers: { ...headers, origin: 'https://example.com' }, body: '{}' })).status, 403)
    const auth = await (await post('/api/auth', { credentials: { installed: { client_id: 'test', client_secret: 'test' } } })).json()
    const authUrl = new URL(auth.url)
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256')
    const callback = await fetch(`${base}/oauth/callback?state=${authUrl.searchParams.get('state')}&code=fake`)
    assert.equal(callback.status, 200)
    const status = async () => (await fetch(`${base}/api/status`, { headers: { 'x-tjc-token': csrf } })).json()
    assert.equal((await status()).account.channel.title, 'Test channel')
    const start = new Date(Date.now() + 30 * 86400000)
    start.setUTCHours(10, 0, 0, 0)
    const end = new Date(start.getTime() + 3600000)
    const local = date => date.toISOString().slice(0, 16)
    const event = {
      name: 'Conference', description: 'Default', timezone: 'Etc/UTC', streamId: 'stream', playlist: '',
      visibility: 'unlisted', category: '29', madeForKids: false, autoStart: false, deferThumbnails: true,
      sessions: [{ topic: 'Prayer', start: local(start), end: local(end), speaker: '' }]
    }
    const review = async () => {
      const response = await post('/api/plan', { event, thumbnail: null })
      assert.equal(response.status, 200)
      return response.json()
    }
    const waitForJob = async () => {
      for (let i = 0; i < 100; i++) {
        const current = await status()
        if (!current.busy) return current.job
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      throw new Error('Scheduling job timed out.')
    }
    assert.equal((await review()).sessions[0].action, 'Create')
    assert.equal((await post('/api/run', { event: { ...event, visibility: 'public' } })).status, 202)
    assert.match((await waitForJob()).messages.at(-1), /changed/)
    assert.equal((await review()).sessions[0].action, 'Create')
    assert.equal((await post('/api/run', { event })).status, 202)
    assert.equal((await waitForJob()).status, 'complete')
    assert.equal((await review()).sessions[0].action, 'Update')
    const listed = await post('/api/broadcasts/list', {})
    assert.equal(listed.status, 200)
    const [broadcast] = (await listed.json()).broadcasts
    assert.equal(broadcast.title, 'Conference - Prayer (1)')
    const edited = { ...broadcast, title: 'Updated title', description: 'Updated description', privacy: 'private' }
    assert.equal((await post('/api/broadcasts/update', edited)).status, 200)
    assert.equal((await post('/api/run', { event })).status, 400)
    assert.equal((await post('/api/broadcasts/delete', { ...broadcast, confirmation: 'DELETE' })).status, 400)
    const [updated] = (await (await post('/api/broadcasts/list', {})).json()).broadcasts
    assert.equal(updated.title, 'Updated title')
    assert.equal(updated.description, 'Updated description')
    assert.equal(updated.privacy, 'private')
    assert.equal((await post('/api/broadcasts/delete', { ...updated, confirmation: 'delete' })).status, 400)
    assert.equal((await post('/api/broadcasts/delete', { ...updated, confirmation: 'DELETE' })).status, 200)
    assert.deepEqual((await (await post('/api/broadcasts/list', {})).json()).broadcasts, [])

    const late = new Date(start.getTime() + 2 * 3600000)
    const lateEnd = new Date(late.getTime() + 3600000)
    const customEvent = {
      ...event, deferThumbnails: false,
      sessions: [
        { topic: 'Late', start: local(late), end: local(lateEnd), speaker: 'Speaker',
          overrides: { title: 'Special title', description: '', visibility: 'private', madeForKids: true, thumbnailMode: 'custom' } },
        { topic: 'Early', start: local(start), end: local(end), speaker: '' }
      ]
    }
    const image = Buffer.from('ffd8ff0001', 'hex').toString('base64')
    assert.equal((await post('/api/plan', { event: customEvent, thumbnail: { data: image } })).status, 400)
    const customReview = await post('/api/plan', {
      event: customEvent, thumbnail: { data: image }, sessionThumbnails: [{ index: 0, data: image }]
    })
    assert.equal(customReview.status, 200)
    const customSessions = (await customReview.json()).sessions
    assert.deepEqual(customSessions.map(row => row.sourceIndex), [1, 0])
    assert.equal(customSessions[1].title, 'Special title')
    assert.equal(customSessions[1].description, '')
    assert.equal(customSessions[1].visibility, 'private')
    assert.equal(customSessions[1].madeForKids, true)
    assert.equal(customSessions[1].thumbnailAction, 'Upload selected thumbnail')
    assert.equal(customSessions[1].playlistAction, 'No playlist addition')
    assert.equal((await post('/api/run', { event: customEvent })).status, 202)
    assert.equal((await waitForJob()).status, 'complete')
    assert.equal((await post('/api/plan', {
      event: customEvent, thumbnail: { data: image }, sessionThumbnails: [{ index: 0, data: image }]
    })).status, 200)
    const progress = join(home, '.tjc-tools', 'progress')
    const statePath = readdirSync(progress).map(name => join(progress, name))
      .find(path => JSON.parse(readFileSync(path, 'utf8')).sessions.length === 2)
    const state = JSON.parse(readFileSync(statePath, 'utf8'))
    state.sessions[0].thumbnailHash = 'changed-after-review'
    writeFileSync(statePath, JSON.stringify(state))
    assert.equal((await post('/api/run', { event: customEvent })).status, 202)
    assert.match((await waitForJob()).messages.at(-1), /changed/)
    const existing = (await (await post('/api/broadcasts/list', {})).json()).broadcasts
    assert.equal(existing.length, 2)
    assert.equal((await post('/api/broadcasts/delete-bulk', { broadcasts: existing, confirmation: 'delete' })).status, 400)
    assert.equal((await post('/api/broadcasts/delete-bulk', { broadcasts: [existing[0], existing[0]], confirmation: 'DELETE' })).status, 400)
    const deletion = await (await post('/api/broadcasts/delete-bulk', { broadcasts: existing, confirmation: 'DELETE' })).json()
    assert.deepEqual(deletion, { deleted: existing.map(broadcast => broadcast.id), stopped: null })
    assert.deepEqual((await (await post('/api/broadcasts/list', {})).json()).broadcasts, [])
  } finally {
    child.kill('SIGTERM')
    await new Promise(resolve => child.once('exit', resolve))
    rmSync(join(home, '.tjc-tools'), { recursive: true, force: true })
    rmdirSync(home)
  }
})
