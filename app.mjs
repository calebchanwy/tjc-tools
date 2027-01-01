#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { inspectAccount, preparePlan, runPlan } from './schedule.mjs'
import { createYouTubeClient } from './youtube.mjs'
import { deleteBroadcast, deleteBroadcasts, listBroadcasts, updateBroadcast } from './broadcasts.mjs'
import { extractPdfTimetable } from './pdf-timetable.mjs'

const root = dirname(fileURLToPath(import.meta.url))
const progressDir = join(homedir(), '.tjc-tools', 'progress')
const csrf = randomBytes(32).toString('hex')
const scope = 'https://www.googleapis.com/auth/youtube'
const publicFiles = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/activity.mjs': ['activity.mjs', 'text/javascript; charset=utf-8'],
  '/csv.mjs': ['csv.mjs', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/brand.png': ['../assets/tjcbird.png', 'image/png'],
  '/fonts/SourceSansPro-Regular.woff2': ['fonts/SourceSansPro-Regular.woff2', 'font/woff2'],
  '/fonts/SourceSansPro-Semibold.woff2': ['fonts/SourceSansPro-Semibold.woff2', 'font/woff2'],
  '/fonts/PlayfairDisplay-Regular.woff2': ['fonts/PlayfairDisplay-Regular.woff2', 'font/woff2'],
  '/fonts/PlayfairDisplay-Bold.woff2': ['fonts/PlayfairDisplay-Bold.woff2', 'font/woff2']
}
let origin
let desktopKey
let getOAuthClient
let openAuthUrl
let networkFetch
let youtubeApi
let sessionStore
let token
let refreshToken
let tokenExpires = 0
let oauthClient
let refreshing
let auth
let account
let plan
let busy = false
let restoring = false
let sessionNotice = ''
let job = { status: 'idle', messages: [] }

function setAccessToken(result) {
  if (typeof result.access_token !== 'string' || !result.access_token ||
      typeof result.expires_in !== 'number' || !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
    throw new Error('Google returned an invalid access token response.')
  }
  token = result.access_token
  tokenExpires = Date.now() + result.expires_in * 1000
}

async function refreshAccessToken() {
  if (refreshing) return refreshing
  refreshing = (async () => {
    const response = await networkFetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({
        client_id: oauthClient.client_id, client_secret: oauthClient.client_secret,
        refresh_token: refreshToken, grant_type: 'refresh_token'
      })
    })
    const result = await response.json()
    if (!response.ok) {
      if (result.error === 'invalid_grant') throw new Error('Google sign-in expired or was revoked. Sign in again in Settings.')
      throw new Error(`Could not refresh Google sign-in (HTTP ${response.status}). Try again.`)
    }
    setAccessToken(result)
    if (result.refresh_token && result.refresh_token !== refreshToken) {
      refreshToken = result.refresh_token
      try { sessionStore.save({ clientId: oauthClient.client_id, refreshToken }) } catch (error) {
        sessionNotice = `Your renewed Google sign-in could not be saved securely: ${error.message}. You may need to sign in again after restarting.`
      }
    }
  })()
  try { await refreshing } finally { refreshing = null }
}

async function youtubeFetch(url, options) {
  if (refreshToken) {
    if (Date.now() >= tokenExpires - 60000) await refreshAccessToken()
    options = { ...options, headers: { ...options.headers, authorization: `Bearer ${token}` } }
  }
  if (restoring) options = { ...options, signal: AbortSignal.timeout(15000) }
  return networkFetch(url, options)
}

async function restoreSession() {
  const saved = sessionStore.load()
  if (!saved) return
  const credentials = await getOAuthClient(false, { allowPrompt: false })
  if (!credentials?.installed || credentials.installed.client_id !== saved.clientId) {
    throw new Error('The saved Google client is unavailable or has changed. Sign in again in Settings.')
  }
  oauthClient = credentials.installed
  refreshToken = saved.refreshToken
  await refreshAccessToken()
  account = await inspectAccount(token, youtubeApi)
  if (!sessionNotice) sessionNotice = `Signed in to ${account.channel.title}.`
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'self'; img-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  })
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body)
}

async function body(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 16 * 1024 * 1024) throw new Error('Request is too large; thumbnails must be at most 10 MiB.')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new Error('Invalid request JSON.') }
}

function thumbnail(input) {
  if (!input) return null
  if (typeof input.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(input.data)) throw new Error('Invalid thumbnail data.')
  const bytes = Buffer.from(input.data, 'base64')
  if (bytes.length > 10 * 1024 * 1024) throw new Error('Thumbnail must be at most 10 MiB.')
  const png = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  const jpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (!png && !jpeg) throw new Error('Choose a PNG or JPEG thumbnail.')
  return { bytes, mime: png ? 'image/png' : 'image/jpeg' }
}

function reviewSessions(prepared, images) {
  return prepared.event.sessions.map((session, index) => {
    const match = prepared.matches[index]
    const playlist = prepared.playlists.get(session.playlist)?.snippet.title ?? null
    return {
      title: session.title, description: session.description, start: session.start, end: session.end,
      sourceIndex: session.sourceIndex, visibility: session.visibility, category: session.category,
      madeForKids: session.madeForKids, stream: prepared.streams[index].title, playlist,
      playlistAction: !playlist ? 'No playlist addition'
        : match && prepared.membership.get(session.playlist)?.has(match.id)
          ? `Already in ${playlist}` : `Add to ${playlist}`,
      autoStart: match
        ? typeof match.contentDetails?.enableAutoStart === 'boolean'
          ? `preserved (${match.contentDetails.enableAutoStart ? 'on' : 'off'})` : 'preserved'
        : session.autoStart ? 'on' : 'off',
      thumbnailMode: session.thumbnailMode,
      thumbnailAction: session.deferThumbnails || !images[index]
        ? `${session.deferThumbnails ? 'Upload deferred' : 'No thumbnail selected'}; ${match ? 'existing thumbnail kept' : 'no custom thumbnail uploaded'}`
        : prepared.state?.sessions?.[index]?.thumbnailHash === createHash('sha256').update(images[index].bytes).digest('hex')
          ? 'Previously uploaded by this app; no upload' : 'Upload selected thumbnail',
      action: match ? 'Update' : 'Create',
      videoId: match?.id ?? null
    }
  })
}

async function handle(req, res) {
  if (req.headers.host !== new URL(origin).host) { send(res, 403, { error: 'Invalid host.' }); return }
  const url = new URL(req.url, origin)
  if (desktopKey && url.pathname !== '/oauth/callback' && req.headers['x-tjc-desktop-key'] !== desktopKey) {
    send(res, 403, { error: 'Desktop access required.' })
    return
  }
  if (req.method === 'GET' && url.pathname === '/oauth/callback') {
    if (!auth || auth.state !== url.searchParams.get('state') || Date.now() > auth.expires) {
      send(res, 400, 'Invalid or expired sign-in. Return to the app and try again.', 'text/plain; charset=utf-8')
      return
    }
    if (busy) {
      send(res, 409, 'The app is busy. Return to the app and try signing in again.', 'text/plain; charset=utf-8')
      return
    }
    busy = true
    const pending = auth
    auth = null
    const code = url.searchParams.get('code')
    if (!code || url.searchParams.has('error')) {
      job = { status: 'error', messages: ['Google sign-in was not completed.'] }
      send(res, 400, 'Sign-in was not completed. Return to the app.', 'text/plain; charset=utf-8')
      busy = false
      return
    }
    try {
      const response = await networkFetch('https://oauth2.googleapis.com/token', {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        signal: AbortSignal.timeout(15000),
        body: new URLSearchParams({
          code, client_id: pending.clientId, client_secret: pending.clientSecret,
          redirect_uri: `${origin}/oauth/callback`, grant_type: 'authorization_code', code_verifier: pending.verifier
        })
      })
      const result = await response.json()
      if (!response.ok) throw new Error('Google rejected the sign-in. Check the OAuth client and test-user settings.')
      setAccessToken(result)
      account = await inspectAccount(token, youtubeApi)
      sessionNotice = ''
      if (sessionStore) {
        sessionStore.clear()
        if (typeof result.refresh_token === 'string' && result.refresh_token) {
          refreshToken = result.refresh_token
          oauthClient = { client_id: pending.clientId, client_secret: pending.clientSecret }
          try { sessionStore.save({ clientId: pending.clientId, refreshToken }) } catch (error) {
            sessionNotice = `Signed in, but could not save your sign-in securely: ${error.message}. You will need to sign in again after restarting.`
          }
        } else {
          sessionNotice = 'Google did not provide a refresh token. You will need to sign in again after restarting.'
        }
      }
      job = { status: 'idle', messages: [`Signed in to ${account.channel.title}.`] }
      send(res, 200, 'Sign-in complete. You can close this tab and return to the scheduler.', 'text/plain; charset=utf-8')
    } catch (error) {
      token = null
      refreshToken = null
      oauthClient = null
      account = null
      job = { status: 'error', messages: [error.message] }
      send(res, 400, 'Sign-in failed. Return to the scheduler for details.', 'text/plain; charset=utf-8')
    } finally { busy = false }
    return
  }
  if (req.method === 'GET' && publicFiles[url.pathname]) {
    const [file, type] = publicFiles[url.pathname]
    let content = readFileSync(join(root, 'public', file), url.pathname === '/' ? 'utf8' : undefined)
    if (url.pathname === '/') content = content.replace('__CSRF_TOKEN__', csrf)
    send(res, 200, content, type)
    return
  }
  if (req.headers['x-tjc-token'] !== csrf || (req.method !== 'GET' && req.headers.origin !== origin)) {
    send(res, 403, { error: 'Invalid request origin or token.' })
    return
  }
  if (req.method === 'GET' && url.pathname === '/api/status') {
    send(res, 200, { account, job, busy, restoring, sessionNotice })
    return
  }
  if (req.method !== 'POST') { send(res, 404, { error: 'Not found.' }); return }
  if (busy) { send(res, 409, { error: 'A request or scheduling job is already running.' }); return }
  const input = await body(req)
  if (url.pathname === '/api/timetable/pdf') {
    if (typeof input?.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(input.data)) throw new Error('Invalid PDF data.')
    if (input.year !== undefined && (!Number.isInteger(input.year) || input.year < 2000 || input.year > 9999)) {
      throw new Error('Enter a valid timetable year.')
    }
    busy = true
    try { send(res, 200, await extractPdfTimetable(new Uint8Array(Buffer.from(input.data, 'base64')), input.year)) } finally { busy = false }
    return
  }
  if (url.pathname === '/api/signout') {
    if (sessionStore) sessionStore.clear()
    token = null
    refreshToken = null
    oauthClient = null
    tokenExpires = 0
    account = null
    auth = null
    plan = null
    job = { status: 'idle', messages: [] }
    sessionNotice = 'Signed out on this device.'
    send(res, 200, { ok: true })
    return
  }
  if (url.pathname === '/api/oauth/configure') {
    if (!getOAuthClient) throw new Error('Google app setup is only available in the desktop app.')
    busy = true
    try {
      await getOAuthClient(true)
      send(res, 200, { configured: true })
    } finally { busy = false }
    return
  }
  if (url.pathname === '/api/auth') {
    busy = true
    try {
      const credentials = getOAuthClient ? await getOAuthClient() : input?.credentials
      const client = credentials?.installed
      if (!client || typeof client.client_id !== 'string' || !client.client_id ||
          typeof client.client_secret !== 'string' || !client.client_secret) {
        throw new Error('Choose a Google OAuth desktop client JSON file.')
      }
      token = null
      refreshToken = null
      oauthClient = null
      account = null
      plan = null
      sessionNotice = ''
      job = { status: 'idle', messages: [] }
      const verifier = randomBytes(32).toString('base64url')
      auth = {
        state: randomBytes(32).toString('base64url'), verifier,
        clientId: client.client_id, clientSecret: client.client_secret, expires: Date.now() + 300000
      }
      const params = new URLSearchParams({
        client_id: auth.clientId, redirect_uri: `${origin}/oauth/callback`,
        response_type: 'code', scope, state: auth.state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256'
      })
      if (sessionStore) {
        params.set('access_type', 'offline')
        params.set('prompt', 'select_account consent')
      }
      const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params}`
      if (openAuthUrl) {
        try { await openAuthUrl(authUrl) } catch (error) {
          auth = null
          throw new Error(`Could not open Google sign-in: ${error.message}`, { cause: error })
        }
        send(res, 200, { opened: true })
      } else {
        send(res, 200, { url: authUrl })
      }
    } finally { busy = false }
    return
  }
  if (!token || !account) { send(res, 401, { error: 'Connect a YouTube account first.' }); return }
  if (['/api/broadcasts/list', '/api/broadcasts/update', '/api/broadcasts/delete', '/api/broadcasts/delete-bulk'].includes(url.pathname)) {
    busy = true
    try {
      if (url.pathname === '/api/broadcasts/list') {
        send(res, 200, { broadcasts: await listBroadcasts(token, account.channel.id, youtubeApi) })
      } else if (url.pathname === '/api/broadcasts/delete-bulk') {
        plan = null
        send(res, 200, await deleteBroadcasts(token, account.channel.id, input, youtubeApi))
      } else {
        plan = null
        if (url.pathname === '/api/broadcasts/update') await updateBroadcast(token, account.channel.id, input, youtubeApi)
        else await deleteBroadcast(token, account.channel.id, input, youtubeApi)
        send(res, 200, { ok: true })
      }
    } finally { busy = false }
    return
  }
  if (url.pathname === '/api/plan') {
    busy = true
    plan = null
    try {
      const image = thumbnail(input.thumbnail)
      if (input.sessionThumbnails !== undefined && !Array.isArray(input.sessionThumbnails)) throw new Error('Invalid session thumbnails.')
      const customImages = new Map()
      for (const entry of input.sessionThumbnails ?? []) {
        if (!Number.isInteger(entry?.index) || entry.index < 0 || entry.index >= input.event?.sessions?.length ||
            customImages.has(entry.index) || input.event.sessions[entry.index].overrides?.thumbnailMode !== 'custom') {
          throw new Error('Invalid session thumbnail selection.')
        }
        const selected = thumbnail(entry)
        if (!selected) throw new Error('Choose each custom session thumbnail again.')
        customImages.set(entry.index, selected)
      }
      const prepared = await preparePlan(token, input.event, progressDir, youtubeApi)
      const images = prepared.event.sessions.map(session => {
        if (session.thumbnailMode === 'none') return null
        if (session.thumbnailMode === 'inherit') return image
        const selected = customImages.get(session.sourceIndex)
        if (!selected) throw new Error(`Choose the custom thumbnail for "${session.title}" again.`)
        return selected
      })
      plan = { prepared, images }
      send(res, 200, {
        channel: prepared.account.channel.title,
        sessions: reviewSessions(prepared, images)
      })
    } finally { busy = false }
    return
  }
  if (url.pathname === '/api/run') {
    if (!plan) throw new Error('Review a plan before scheduling.')
    const selected = plan
    plan = null
    busy = true
    job = { status: 'running', messages: ['Checking the plan again before making changes.'] }
    setImmediate(async () => {
      let lock
      const path = join(progressDir, `${selected.prepared.event.id}.lock`)
      try {
        mkdirSync(progressDir, { recursive: true, mode: 0o700 })
        lock = openSync(path, 'wx', 0o600)
        const fresh = await preparePlan(token, input.event, progressDir, youtubeApi)
        if (JSON.stringify(fresh.event) !== JSON.stringify(selected.prepared.event) ||
            JSON.stringify(fresh.matches.map(item => item?.id ?? null)) !== JSON.stringify(selected.prepared.matches.map(item => item?.id ?? null)) ||
            JSON.stringify(fresh.state) !== JSON.stringify(selected.prepared.state) ||
            fresh.account.channel.title !== selected.prepared.account.channel.title ||
            JSON.stringify(reviewSessions(fresh, selected.images)) !== JSON.stringify(reviewSessions(selected.prepared, selected.images))) {
          throw new Error('The schedule or matching broadcasts changed. Review a new plan.')
        }
        const result = await runPlan(token, fresh, progressDir, selected.images, message => job.messages.push(message), youtubeApi)
        job.status = 'complete'
        job.messages.push(result.thumbnailsDeferred
          ? 'Scheduling finished. Custom thumbnails were deferred or not supplied.'
          : 'Scheduling finished.')
        job.messages.push('Review the broadcasts and disable live chat separately in YouTube Studio.')
      } catch (error) {
        job.status = 'error'
        job.messages.push(error.code === 'EEXIST'
          ? 'A scheduler is already running for this event, or its lock is stale. Check before removing the lock.'
          : error.message)
      } finally {
        if (lock !== undefined) {
          try { closeSync(lock); unlinkSync(path) } catch (error) {
            job.status = 'error'
            job.messages.push(`Could not remove the event lock: ${error.message}`)
          }
        }
        busy = false
      }
    })
    send(res, 202, { started: true })
    return
  }
  send(res, 404, { error: 'Not found.' })
}

const server = createServer((req, res) => {
  handle(req, res).catch(error => {
    console.error(`Request failed: ${error.message}`)
    if (!res.headersSent) send(res, 400, { error: error.message })
    else res.end()
  })
})

export async function startServer(options = {}) {
  if (server.listening) return origin
  if (options.desktopKey !== undefined && (typeof options.desktopKey !== 'string' || !options.desktopKey)) {
    throw new Error('Invalid desktop access key.')
  }
  desktopKey = options.desktopKey
  getOAuthClient = options.getOAuthClient
  openAuthUrl = options.openAuthUrl
  sessionStore = options.sessionStore
  networkFetch = options.networkFetch ?? ((...args) => fetch(...args))
  if (typeof networkFetch !== 'function') throw new Error('Invalid network fetch implementation.')
  if (sessionStore && (!getOAuthClient || !['load', 'save', 'clear'].every(key => typeof sessionStore[key] === 'function'))) {
    throw new Error('Invalid saved sign-in configuration.')
  }
  youtubeApi = createYouTubeClient(youtubeFetch)
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      origin = `http://127.0.0.1:${server.address().port}`
      resolveListen()
    })
  })
  if (sessionStore) {
    restoring = true
    busy = true
    restoreSession().catch(error => {
      token = null
      refreshToken = null
      oauthClient = null
      account = null
      sessionNotice = `Could not restore Google sign-in: ${error.message}`
    }).finally(() => { restoring = false; busy = false })
  }
  return origin
}

export function isBusy() { return busy }

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startServer().then(url => {
    console.log(`Open ${url} in your browser. Press Ctrl+C to stop.`)
  }).catch(error => {
    console.error(`Unable to start the scheduler: ${error.message}`)
    process.exitCode = 1
  })
}
