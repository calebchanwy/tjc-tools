#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync, writeFileSync, renameSync, openSync, closeSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { execFile } from 'node:child_process'
import { parseArgs, promisify } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { YouTubeApiError, request, listAll } from './youtube.mjs'

const defaultPlaylistId = 'PLOyljxYHVoaI'
const thumbnailPath = join(homedir(), 'Downloads', 'AMTC 2027 - Opening Ceremony.png')
const statePath = fileURLToPath(new URL('./amtc-schedule-state.json', import.meta.url))
const lockPath = `${statePath}.lock`
const scope = 'https://www.googleapis.com/auth/youtube'
const rows = [
  [3, [
    ['11:15', '12:15', 'Opening Ceremony', 'Not specified'],
    ['13:30', '14:30', 'Lesson', 'S Shek'],
    ['14:45', '15:45', 'Lesson', 'S Shek'],
    ['16:15', '17:15', 'Lesson', 'S Shek'],
    ['17:30', '18:30', 'Evening Prayer', 'S Shek'],
    ['19:45', '20:45', 'Lesson', 'Z Hsu'],
    ['21:00', '22:00', 'Lesson', 'Z Hsu']
  ]],
  [4, [
    ['07:00', '08:00', 'Morning Prayer', 'Z Hsu'],
    ['08:45', '09:45', 'Lesson', 'S Shek'],
    ['10:00', '11:00', 'Lesson', 'S Shek'],
    ['11:15', '12:15', 'Lesson', 'S Shek'],
    ['13:30', '14:30', 'Lesson', 'E Hou'],
    ['14:45', '15:45', 'Lesson', 'E Hou'],
    ['16:15', '17:15', 'Lesson', 'E Hou'],
    ['17:30', '18:30', 'Evening Prayer', 'E Hou'],
    ['19:45', '20:45', 'Lesson', 'Z Hsu']
  ]],
  [5, [
    ['07:00', '08:00', 'Morning Prayer', 'Steven Shek'],
    ['08:45', '09:45', 'Lesson', 'S Shek'],
    ['10:00', '11:00', 'Lesson', 'S Shek'],
    ['11:15', '12:15', 'Lesson', 'E Hou'],
    ['13:30', '14:30', 'Lesson', 'E Hou'],
    ['14:45', '15:45', 'Lesson', 'E Hou'],
    ['16:15', '17:15', 'Lesson', 'FF Chong'],
    ['17:30', '18:30', 'Evening Prayer', 'FF Chong'],
    ['19:45', '20:45', 'Lesson', 'Z Hsu']
  ]],
  [6, [
    ['07:00', '08:00', 'Morning Prayer', 'E Hou'],
    ['08:45', '09:45', 'Lesson', 'J Liu'],
    ['10:00', '11:00', 'Lesson', 'J Liu'],
    ['11:15', '12:15', 'Lesson', 'J Liu'],
    ['13:30', '14:30', 'Lesson', 'FF Chong'],
    ['14:45', '15:45', 'Lesson', 'FF Chong'],
    ['16:15', '17:15', 'Lesson', 'E Hou'],
    ['17:30', '18:30', 'Evening Prayer', 'J Liu'],
    ['19:45', '20:45', 'Lesson', 'Z Hsu']
  ]],
  [7, [
    ['07:00', '08:00', 'Morning Prayer', 'Z Hsu'],
    ['08:45', '09:45', 'Lesson', 'J Liu'],
    ['10:00', '11:00', 'Lesson', 'J Liu'],
    ['11:15', '12:15', 'Lesson', 'J Liu'],
    ['13:30', '14:30', 'Lesson', 'FF Chong'],
    ['14:45', '15:45', 'Lesson', 'FF Chong'],
    ['16:15', '17:15', 'Lesson', 'E Hou'],
    ['17:30', '18:30', 'Evening Prayer', 'FF Chong'],
    ['19:45', '20:45', 'Lesson', 'Z Hsu']
  ]],
  [8, [
    ['07:00', '08:00', 'Morning Prayer', 'J Liu'],
    ['08:45', '09:45', 'Lesson', 'FF Chong'],
    ['10:00', '11:00', 'Lesson', 'FF Chong'],
    ['11:15', '12:15', 'Lesson', 'FF Chong'],
    ['13:30', '14:30', 'Lesson', 'J Liu'],
    ['14:45', '15:45', 'Lesson', 'J Liu'],
    ['16:15', '17:15', 'Closing Ceremony', 'Not specified']
  ]]
]
const speakerNames = {
  'S Shek': 'Pr. Steven Shek',
  'Steven Shek': 'Pr. Steven Shek',
  'Z Hsu': 'Dn. Zephaniah Hsu',
  'E Hou': 'Pr. Enoch Hou',
  'J Liu': 'Pr. Johnny Liu',
  'FF Chong': 'Pr. FF Chong',
  'Not specified': 'Not specified'
}
const lessonTopics = {
  'Pr. Steven Shek': ['Footwashing', 'Holy Communion'],
  'Dn. Zephaniah Hsu': ['Spiritual Cultivation'],
  'Pr. Enoch Hou': ['Baptism'],
  'Pr. Johnny Liu': ['Salvation by Grace', 'Second Coming of Christ'],
  'Pr. FF Chong': ['One True God']
}
const topicCounts = new Map()
export const sessions = rows.flatMap(([day, entries]) => entries.map(([start, end, name, speaker]) => ({
  start: `2027-01-0${day}T${start}:00Z`,
  end: `2027-01-0${day}T${end}:00Z`,
  name, speaker: speakerNames[speaker]
}))).map(session => {
  let topic = session.name
  if (topic === 'Lesson') {
    const topics = lessonTopics[session.speaker]
    if (!topics) throw new Error('Invalid lesson speaker.')
    topic = topics.length > 1 && (topicCounts.get(topics[0]) ?? 0) >= 4 ? topics[1] : topics[0]
  }
  const count = (topicCounts.get(topic) ?? 0) + 1
  topicCounts.set(topic, count)
  return {
    ...session,
    title: `AMTC 2027 - ${topic} (${count})`,
    description: `Africa Ministry Training Course 2027${session.speaker === 'Not specified' ? '' : ` | Speaker: ${session.speaker}`}`
  }
})
if (sessions.length !== 50 || sessions.some(s => !s.speaker || s.title.includes('undefined') || s.title.length > 100)) throw new Error('Invalid timetable.')
const scheduleHash = createHash('sha256').update(JSON.stringify(sessions)).digest('hex')
const previousScheduleHash = createHash('sha256').update(JSON.stringify(sessions.map(session => ({
  ...session,
  description: `Africa Ministry Training Course 2027${session.speaker === 'Not specified' ? '' : ` | Speaker:${session.speaker}`}`
})))).digest('hex')
const legacyScheduleHash = createHash('sha256').update(JSON.stringify(sessions.map(session => ({
  ...session,
  description: `Africa Ministry Training Course 2027 | Speaker:${session.speaker}`
})))).digest('hex')

function save(state) {
  const tmp = `${statePath}.tmp`
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, statePath)
}

function load() {
  try { return JSON.parse(readFileSync(statePath, 'utf8')) } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function authorize(credentialsPath) {
  const credentials = JSON.parse(readFileSync(credentialsPath, 'utf8')).installed
  if (!credentials?.client_id || !credentials?.client_secret) {
    throw new Error('Expected Google OAuth desktop client JSON with installed.client_id and installed.client_secret.')
  }
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const state = randomBytes(32).toString('base64url')
  let resolveCode, rejectCode
  const codePromise = new Promise((resolve, reject) => { resolveCode = resolve; rejectCode = reject })
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname !== '/oauth2callback' || url.searchParams.get('state') !== state) {
      res.writeHead(400); res.end('Invalid OAuth response'); return
    }
    if (url.searchParams.has('error')) {
      res.writeHead(400); res.end('Authorization failed. Return to the terminal.')
      rejectCode(new Error(`Authorization failed: ${url.searchParams.get('error')}`)); return
    }
    const code = url.searchParams.get('code')
    if (!code) { res.writeHead(400); res.end('Missing authorization code'); return }
    res.end('Authorization received. You can close this tab.')
    resolveCode(code)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const redirectUri = `http://127.0.0.1:${server.address().port}/oauth2callback`
  const params = new URLSearchParams({
    client_id: credentials.client_id, redirect_uri: redirectUri, response_type: 'code',
    scope, state, code_challenge: challenge, code_challenge_method: 'S256'
  })
  const url = `https://accounts.google.com/o/oauth2/v2/auth?${params}`
  console.log(`\nSign in using the YouTube channel owner:\n${url}\n`)
  try { await promisify(execFile)('open', [url]) } catch { console.log('Open the URL above in your browser.') }
  const timeout = setTimeout(() => rejectCode(new Error('Authorization timed out.')), 300000)
  let code
  try { code = await codePromise } finally { clearTimeout(timeout); server.close() }
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code, client_id: credentials.client_id, client_secret: credentials.client_secret,
      redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: verifier
    })
  })
  const result = await response.json()
  if (!response.ok || !result.access_token) throw new Error(`OAuth token request failed: ${result.error ?? response.status}`)
  return result.access_token
}

function matchBroadcasts(broadcasts, channelId, state) {
  const matches = []
  for (let i = 0; i < sessions.length; i++) {
    const session = sessions[i]
    const savedId = state?.sessions?.[i]?.videoId
    const sameTime = broadcasts.filter(broadcast =>
      broadcast.snippet?.channelId === channelId &&
      Date.parse(broadcast.snippet.scheduledStartTime) === Date.parse(session.start))
    const candidates = sameTime.filter(broadcast => broadcast.id === savedId || broadcast.snippet.title === session.title)
    if (candidates.length > 1) throw new Error(`Multiple broadcasts match ${session.title}; resolve them in YouTube Studio before updating.`)
    if (!candidates.length && (savedId || sameTime.length)) {
      throw new Error(`Cannot safely identify ${session.title}; inspect the broadcast and saved state in YouTube Studio.`)
    }
    if (!candidates.length) continue
    const broadcast = candidates[0]
    if (savedId && broadcast.id !== savedId) throw new Error(`Saved ID differs from the match for ${session.title}.`)
    if (!['created', 'ready'].includes(broadcast.status?.lifeCycleStatus)) {
      throw new Error(`${session.title} is not an upcoming broadcast; no updates made.`)
    }
    matches.push({ index: i, session, broadcast })
  }
  return matches
}

function thumbnailIsCurrent(record, videoId, imageHash) {
  return record.videoId === videoId && record.thumbnail === true &&
    (record.thumbnailHash === undefined || record.thumbnailHash === imageHash)
}

async function prepareUpdateStatuses(token, matches) {
  for (const match of matches) {
    const response = await request(token, 'youtube/v3/videos', { part: 'status', id: match.broadcast.id })
    const video = response.items?.[0]
    const status = video?.status
    if (video?.id !== match.broadcast.id || !status ||
        typeof status.embeddable !== 'boolean' || typeof status.publicStatsViewable !== 'boolean' ||
        typeof status.license !== 'string' || typeof status.privacyStatus !== 'string') {
      throw new Error(`Cannot safely preserve video settings for ${match.session.title}; no updates made.`)
    }
    if (status.publishAt) throw new Error(`${match.session.title} has a scheduled publication time; update it manually in YouTube Studio.`)
    match.status = {
      privacyStatus: 'unlisted',
      selfDeclaredMadeForKids: false,
      embeddable: status.embeddable,
      publicStatsViewable: status.publicStatsViewable,
      license: status.license,
      ...(status.containsSyntheticMedia !== undefined ? { containsSyntheticMedia: status.containsSyntheticMedia } : {})
    }
  }
}

async function updateDetails(token, session, broadcast, status) {
  await request(token, 'youtube/v3/liveBroadcasts', { part: 'snippet' }, {
    method: 'PUT',
    json: { id: broadcast.id, snippet: {
      title: session.title, description: session.description,
      scheduledStartTime: broadcast.snippet.scheduledStartTime, categoryId: '29'
    } }
  })
  await request(token, 'youtube/v3/videos', { part: 'status' }, {
    method: 'PUT', json: { id: broadcast.id, status }
  })
}

async function updateExisting(token, channel, state, image) {
  const broadcasts = await listAll(token, 'youtube/v3/liveBroadcasts', {
    part: 'snippet,status', mine: 'true'
  })
  const matches = matchBroadcasts(broadcasts, channel.id, state)
  if (!matches.length) throw new Error('No matching scheduled broadcasts found; no updates made.')
  await prepareUpdateStatuses(token, matches)
  console.log(`\nChannel: ${channel.snippet.title}\nMatching broadcasts:`)
  matches.forEach(({ session, broadcast }) => console.log(`${session.title}: https://youtu.be/${broadcast.id}`))
  console.log(`${sessions.length - matches.length} timetable sessions have no match and will not be created.`)
  console.log('Updates title, description, visibility, audience, category and thumbnail; does not change playlist, stream key or scheduled time.')
  const rl = createInterface({ input: stdin, output: stdout })
  try {
    if (await rl.question(`Type UPDATE ${matches.length} to proceed: `) !== `UPDATE ${matches.length}`) {
      throw new Error('Cancelled; no updates made.')
    }
  } finally { rl.close() }
  for (const { session, broadcast, status } of matches) {
    await updateDetails(token, session, broadcast, status)
    await request(token, 'upload/youtube/v3/thumbnails/set', { videoId: broadcast.id, uploadType: 'media' }, {
      method: 'POST', contentType: 'image/png', body: image
    })
    console.log(`Updated: ${session.title} https://youtu.be/${broadcast.id}`)
  }
  console.log('Finished. Disable live chat separately in YouTube Studio.')
}

async function main() {
  const { values, tokens } = parseArgs({
    options: {
      preview: { type: 'boolean' },
      apply: { type: 'string' },
      playlist: { type: 'string' },
      'update-existing': { type: 'boolean' },
      'defer-thumbnails': { type: 'boolean' }
    },
    strict: true,
    tokens: true
  })
  const options = tokens.filter(token => token.kind === 'option').map(token => token.name)
  if (new Set(options).size !== options.length || (values.preview && values.apply !== undefined)) {
    throw new Error('Specify each option once and choose either --preview or --apply.')
  }
  if (values['update-existing'] && values.apply === undefined) throw new Error('--update-existing requires --apply and a desktop OAuth client JSON path.')
  if (values['update-existing'] && values.playlist !== undefined) throw new Error('--playlist does not apply to update-only mode.')
  if (values['defer-thumbnails'] && (values.apply === undefined || values['update-existing'])) {
    throw new Error('--defer-thumbnails requires --apply and cannot be combined with --update-existing.')
  }
  if (values.apply !== undefined && !values.apply.trim()) throw new Error('Provide a desktop OAuth client JSON path after --apply.')
  let playlistId = values.playlist ?? defaultPlaylistId
  if (playlistId.includes('://')) {
    let url
    try { url = new URL(playlistId) } catch { throw new Error('Invalid playlist URL.') }
    if (url.protocol !== 'https:' || !['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'].includes(url.hostname)) {
      throw new Error('Use a YouTube playlist URL or playlist ID.')
    }
    playlistId = url.searchParams.get('list') ?? ''
  }
  if (!/^[A-Za-z0-9_-]+$/.test(playlistId)) throw new Error('Provide a valid playlist ID or YouTube URL containing a list parameter.')
  if (values.apply === undefined) {
    console.log('Preview only; no YouTube changes. Times are UK GMT.')
    for (const s of sessions) console.log(`${s.start}–${s.end.slice(11)}  ${s.title}${s.speaker === 'Not specified' ? '' : `  |  ${s.speaker}`}`)
    console.log(`\n${sessions.length} sessions; playlist ${playlistId}; unlisted; not made for kids; Nonprofits & Activism; auto-start ON; auto-stop OFF.`)
    return
  }
  const image = readFileSync(thumbnailPath)
  if (image.length < 4 || image.length > 50 * 1024 * 1024 || !image.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    throw new Error('Thumbnail must be a PNG no larger than 50 MiB.')
  }
  const imageHash = createHash('sha256').update(image).digest('hex')
  if (!values['update-existing'] && sessions.some(s => Date.parse(s.start) <= Date.now())) throw new Error('At least one session has already started; review the timetable before running.')
  let lock
  try { lock = openSync(lockPath, 'wx', 0o600) } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Another run may be active, or a stale lock exists: ${lockPath}`, { cause: error })
    throw error
  }
  try {
    let state = load()
    if (state && (state.version !== 1 || ![scheduleHash, previousScheduleHash, legacyScheduleHash].includes(state.scheduleHash))) throw new Error('The saved schedule differs from this script; inspect the state before continuing.')
    if (state && (!Array.isArray(state.sessions) || state.sessions.length !== sessions.length ||
        state.sessions.some((s, i) => s.title !== sessions[i].title))) throw new Error('Invalid saved schedule; inspect the state before continuing.')
    if (state && values.playlist === undefined) playlistId = state.playlistId
    if (!values['update-existing'] && state && state.playlistId !== playlistId) throw new Error('Existing state belongs to another playlist. Use the same playlist to resume.')
    const token = await authorize(values.apply)
    const channels = await listAll(token, 'youtube/v3/channels', { part: 'snippet', mine: 'true' })
    if (channels.length !== 1) throw new Error(`Expected one authorized YouTube channel; received ${channels.length}.`)
    const channel = channels[0]
    if (state && state.channelId !== channel.id) throw new Error('Existing state belongs to another channel.')
    if (values['update-existing']) {
      await updateExisting(token, channel, state, image)
      return
    }
    const playlists = await request(token, 'youtube/v3/playlists', { part: 'snippet', id: playlistId })
    const playlist = playlists.items?.[0]
    if (!playlist || playlist.snippet.channelId !== channel.id) throw new Error(`Playlist ${playlistId} was not found on the authorized channel; verify the complete playlist URL.`)
    const streams = await listAll(token, 'youtube/v3/liveStreams', { part: 'snippet,contentDetails,status', mine: 'true' })
    const reusable = streams.filter(s => s.contentDetails?.isReusable)
    if (!reusable.length) throw new Error('No reusable stream is available on this channel. No broadcasts created.')
    const broadcasts = await listAll(token, 'youtube/v3/liveBroadcasts', { part: 'snippet,status,contentDetails', mine: 'true' })
    const matches = matchBroadcasts(broadcasts, channel.id, state)
    const matchesByIndex = new Map(matches.map(match => [match.index, match]))
    if (state?.pending) {
      const { index, title, operation } = state.pending
      if (!Number.isInteger(index) || index < 1 || index > sessions.length || sessions[index - 1].title !== title ||
          !['videoId', 'bound', 'thumbnail', 'playlist'].includes(operation)) {
        throw new Error('Invalid pending operation in saved state; inspect it before continuing.')
      }
      if (!matchesByIndex.has(index - 1)) {
        if (operation !== 'videoId') {
          throw new Error(`Cannot verify the interrupted ${operation} operation for ${title}; inspect YouTube before continuing.`)
        }
        console.log(`The previous creation of ${title} has no matching result in the API. It may still have succeeded or not yet be visible.`)
        console.log('Independently verify that it does not exist before allowing a retry; otherwise a duplicate may be created.')
        const verification = createInterface({ input: stdin, output: stdout })
        try {
          if (await verification.question('Type RETRY MISSING only after verifying it does not exist: ') !== 'RETRY MISSING') {
            throw new Error('Pending creation was not resolved; no changes made.')
          }
        } finally { verification.close() }
      }
    }
    await prepareUpdateStatuses(token, matches)
    const playlistItems = await listAll(token, 'youtube/v3/playlistItems', { part: 'snippet', playlistId })
    const playlistVideoIds = new Set(playlistItems.map(item => item.snippet?.resourceId?.videoId).filter(Boolean))
    if (state?.pending?.operation === 'playlist') {
      const match = matchesByIndex.get(state.pending.index - 1)
      if (!playlistVideoIds.has(match.broadcast.id)) throw new Error(`Cannot verify the interrupted playlist addition for ${match.session.title}; inspect YouTube Studio before continuing.`)
    }
    console.log(`\nChannel: ${channel.snippet.title}\nPlaylist: ${playlist.snippet.title}`)
    console.log(`Will update ${matches.length} existing broadcasts and create ${sessions.length - matches.length} missing broadcasts.`)
    if (values['defer-thumbnails']) console.log('Missing thumbnails will be deferred until a later run.')
    if (matches.some(({ index, broadcast }) => {
      const record = state?.sessions[index]
      return record?.videoId === broadcast.id && record.thumbnail === true && record.thumbnailHash === undefined
    })) {
      console.log('Keeping previously uploaded thumbnails without checksums; their image content cannot be verified.')
    }
    matches.forEach(({ session, broadcast }) => console.log(`Update: ${session.title} https://youtu.be/${broadcast.id}`))
    sessions.forEach((session, index) => {
      if (!matchesByIndex.has(index)) console.log(`Create: ${session.title}`)
    })
    reusable.forEach((s, i) => console.log(`${i + 1}. ${s.snippet.title} (${s.id}; ${s.status?.streamStatus ?? 'unknown'})`))
    const rl = createInterface({ input: stdin, output: stdout })
    let selected
    try {
      const answer = await rl.question('Choose the number of the existing reusable stream (not its secret key): ')
      if (!/^[1-9]\d*$/.test(answer) || !(selected = reusable[Number(answer) - 1])) throw new Error('Invalid stream selection.')
      if (selected.status?.streamStatus === 'active') throw new Error('The selected stream is active. Stop the encoder before scheduling.')
      if (state && (state.channelId !== channel.id || state.streamId !== selected.id || state.playlistId !== playlistId)) throw new Error('Existing state belongs to another channel, playlist or stream.')
      console.log('\nWARNING: Broadcasts will share this key. New broadcasts use auto-start; existing auto-start settings are preserved. YouTube may start the wrong event. Disable live chat separately in Studio.')
      if (await rl.question('Type SYNC 50 to proceed: ') !== 'SYNC 50') throw new Error('Cancelled; no further changes made.')
    } finally { rl.close() }
    if (!state) {
      state = { version: 1, scheduleHash, channelId: channel.id, streamId: selected.id, playlistId, sessions: sessions.map(s => ({ title: s.title })) }
      save(state)
    }
    state.scheduleHash = scheduleHash
    for (const { index, broadcast } of matches) {
      const record = state.sessions[index]
      const keepThumbnail = thumbnailIsCurrent(record, broadcast.id, imageHash)
      record.videoId = broadcast.id
      record.bound = broadcast.contentDetails?.boundStreamId === selected.id
      record.thumbnail = keepThumbnail
      if (!keepThumbnail) delete record.thumbnailHash
      record.playlist = playlistVideoIds.has(broadcast.id)
    }
    delete state.pending
    save(state)
    for (let i = 0; i < sessions.length; i++) {
      const session = sessions[i], record = state.sessions[i]
      async function step(name, work, assign) {
        if (record[name]) return
        state.pending = { index: i + 1, title: session.title, operation: name }
        save(state)
        try {
          const result = await work()
          assign(result)
        } catch (error) {
          if (name === 'videoId' && error instanceof YouTubeApiError && error.status === 403 &&
              ['userRequestsExceedRateLimit', 'rateLimitExceeded', 'quotaExceeded'].includes(error.reason)) {
            delete state.pending
            save(state)
          }
          throw error
        }
        delete state.pending
        save(state)
      }
      const match = matchesByIndex.get(i)
      if (match) await updateDetails(token, session, match.broadcast, match.status)
      await step('videoId', () => request(token, 'youtube/v3/liveBroadcasts', { part: 'snippet,status,contentDetails' }, {
        method: 'POST', json: {
          snippet: { title: session.title, description: session.description, scheduledStartTime: session.start, scheduledEndTime: session.end, categoryId: '29' },
          status: { privacyStatus: 'unlisted', selfDeclaredMadeForKids: false },
          contentDetails: { enableAutoStart: true, enableAutoStop: false, monitorStream: { enableMonitorStream: false } }
        }
      }), result => {
        if (!result.id) throw new Error('Broadcast response omitted its ID.')
        record.videoId = result.id
      })
      await step('bound', () => request(token, 'youtube/v3/liveBroadcasts/bind', { part: 'id', id: record.videoId, streamId: selected.id }, { method: 'POST' }), () => { record.bound = true })
      if (!values['defer-thumbnails']) {
        await step('thumbnail', () => request(token, 'upload/youtube/v3/thumbnails/set', { videoId: record.videoId, uploadType: 'media' }, { method: 'POST', contentType: 'image/png', body: image }), () => {
          record.thumbnail = true
          record.thumbnailHash = imageHash
        })
      }
      await step('playlist', () => request(token, 'youtube/v3/playlistItems', { part: 'snippet' }, {
        method: 'POST', json: { snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId: record.videoId } } }
      }), () => { record.playlist = true })
      console.log(`${i + 1}/${sessions.length}: ${session.title} https://youtu.be/${record.videoId}`)
    }
    const remaining = state.sessions.filter(record => !record.thumbnail).length
    if (remaining) {
      console.log(`${remaining} thumbnails deferred. Rerun without --defer-thumbnails to upload them when YouTube permits.`)
    } else {
      console.log('All custom thumbnails uploaded.')
    }
    console.log(`Review each broadcast and disable live chat in YouTube Studio. State: ${statePath}`)
  } finally {
    closeSync(lock)
    unlinkSync(lockPath)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(`Error: ${error.message}`); process.exitCode = 1 })
}
