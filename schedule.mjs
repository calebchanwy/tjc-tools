import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { YouTubeApiError, request, listAll } from './youtube.mjs'

const categories = new Set(['1', '2', '10', '15', '17', '19', '20', '22', '23', '24', '25', '26', '27', '28', '29'])
const hash = value => createHash('sha256').update(value).digest('hex')

function text(value, label, max) {
  if (typeof value !== 'string' || value.length > max) throw new Error(`${label} must be text of at most ${max} characters.`)
  return value.trim()
}

function localTime(value, zone) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
  if (!match) throw new Error(`Invalid date and time: ${value}. Use YYYY-MM-DDTHH:mm.`)
  const [year, month, day, hour, minute] = match.slice(1).map(Number)
  const base = Date.UTC(year, month - 1, day, hour, minute)
  const check = new Date(base)
  if (year < 2000 || check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) {
    throw new Error(`Invalid date and time: ${value}.`)
  }
  let formatter
  try {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    })
  } catch {
    throw new Error(`Invalid time zone: ${zone}.`)
  }
  const parts = time => Object.fromEntries(formatter.formatToParts(time).map(part => [part.type, part.value]))
  const offsets = new Set()
  for (let hours = -48; hours <= 48; hours += 6) {
    const time = base + hours * 3600000
    const p = parts(time)
    offsets.add(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute)) - time)
  }
  const candidates = [...offsets].map(offset => base - offset).filter(time => {
    const p = parts(time)
    return Number(p.year) === year && Number(p.month) === month && Number(p.day) === day &&
      Number(p.hour) === hour && Number(p.minute) === minute
  })
  if (candidates.length !== 1) {
    throw new Error(`${value} is ${candidates.length ? 'ambiguous' : 'nonexistent'} in ${zone} due to a clock change.`)
  }
  return new Date(candidates[0]).toISOString()
}

function playlistId(value) {
  value = text(value ?? '', 'Playlist', 1000)
  if (!value) return ''
  if (value.includes('://')) {
    let url
    try { url = new URL(value) } catch { throw new Error('Invalid playlist URL.') }
    if (url.protocol !== 'https:' || !['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'].includes(url.hostname)) {
      throw new Error('Provide a YouTube playlist URL or ID.')
    }
    value = url.searchParams.get('list') ?? ''
  }
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid playlist ID.')
  return value
}

export function validateEvent(input, now = Date.now()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Event settings are required.')
  const name = text(input.name, 'Event name', 80)
  const description = text(input.description ?? '', 'Description', 4500)
  const timezone = text(input.timezone, 'Time zone', 100)
  const streamId = text(input.streamId, 'Stream', 200)
  if (!name || !timezone || !streamId) throw new Error('Event name, time zone and stream are required.')
  if (/[<>]/.test(name)) throw new Error('Event name cannot contain < or >.')
  if (!['public', 'private', 'unlisted'].includes(input.visibility) || !categories.has(input.category) ||
      typeof input.madeForKids !== 'boolean' || typeof input.autoStart !== 'boolean' ||
      typeof input.deferThumbnails !== 'boolean') throw new Error('Invalid broadcast settings.')
  if (!Array.isArray(input.sessions) || !input.sessions.length || input.sessions.length > 200) {
    throw new Error('Add between 1 and 200 sessions.')
  }
  const latest = new Date(now)
  latest.setUTCFullYear(latest.getUTCFullYear() + 3)
  const sessions = input.sessions.map((row, i) => {
    if (!row || typeof row !== 'object') throw new Error(`Invalid session ${i + 1}.`)
    const overrides = row.overrides === undefined ? {} : row.overrides
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides) ||
        Object.keys(overrides).some(key => !['title', 'description', 'visibility', 'category', 'madeForKids',
          'streamId', 'playlist', 'autoStart', 'deferThumbnails', 'thumbnailMode'].includes(key))) {
      throw new Error(`Invalid overrides for session ${i + 1}.`)
    }
    const topic = text(row.topic, `Session ${i + 1} topic`, 70)
    const speaker = text(row.speaker ?? '', `Session ${i + 1} speaker`, 150)
    if (!topic || /[<>]/.test(topic)) throw new Error(`Session ${i + 1} needs a topic without < or >.`)
    const start = localTime(row.start, timezone)
    const end = localTime(row.end, timezone)
    if (Date.parse(start) <= now || Date.parse(end) <= Date.parse(start)) {
      throw new Error(`Session ${i + 1} must start in the future and end after it starts.`)
    }
    if (Date.parse(start) > latest.getTime()) throw new Error(`Session ${i + 1} starts more than three years from now; YouTube does not allow it yet.`)
    const choose = (key, fallback) => Object.hasOwn(overrides, key) ? overrides[key] : fallback
    const selectedPlaylist = choose('playlist', input.playlist ?? '')
    if (typeof selectedPlaylist !== 'string') throw new Error(`Invalid playlist for session ${i + 1}.`)
    const chosen = {
      visibility: choose('visibility', input.visibility),
      category: choose('category', input.category),
      madeForKids: choose('madeForKids', input.madeForKids),
      streamId: text(choose('streamId', streamId), `Session ${i + 1} stream`, 200),
      playlist: playlistId(selectedPlaylist),
      autoStart: choose('autoStart', input.autoStart),
      deferThumbnails: choose('deferThumbnails', input.deferThumbnails),
      thumbnailMode: choose('thumbnailMode', 'inherit')
    }
    if (!chosen.streamId || !['public', 'private', 'unlisted'].includes(chosen.visibility) ||
        !categories.has(chosen.category) || typeof chosen.madeForKids !== 'boolean' ||
        typeof chosen.autoStart !== 'boolean' || typeof chosen.deferThumbnails !== 'boolean' ||
        !['inherit', 'none', 'custom'].includes(chosen.thumbnailMode)) {
      throw new Error(`Invalid broadcast settings for session ${i + 1}.`)
    }
    const titleOverride = Object.hasOwn(overrides, 'title') ? text(overrides.title, `Session ${i + 1} title`, 100) : null
    const descriptionOverride = Object.hasOwn(overrides, 'description') ? text(overrides.description, `Session ${i + 1} description`, 5000) : null
    if (titleOverride !== null && (!titleOverride || /[<>]/.test(titleOverride))) {
      throw new Error(`Session ${i + 1} needs a title without < or >.`)
    }
    return { topic, speaker, start, end, sourceIndex: i, ...chosen, titleOverride, descriptionOverride }
  }).sort((a, b) => a.start.localeCompare(b.start))
  const counts = new Map()
  for (let i = 0; i < sessions.length; i++) {
    const session = sessions[i]
    if (i && session.start === sessions[i - 1].start) throw new Error('Two sessions cannot have the same start time.')
    const count = (counts.get(session.topic) ?? 0) + 1
    counts.set(session.topic, count)
    session.title = session.titleOverride ?? `${name} - ${session.topic} (${count})`
    session.description = session.descriptionOverride ?? [description, session.speaker ? `Speaker: ${session.speaker}` : ''].filter(Boolean).join(' | ')
    delete session.titleOverride
    delete session.descriptionOverride
    if (session.title.length > 100 || session.description.length > 5000) throw new Error(`Title or description is too long for ${session.topic}.`)
  }
  const id = hash(JSON.stringify({ name, sessions: sessions.map(({ title, start, end }) => ({ title, start, end })) }))
  return {
    name, description, timezone, streamId, playlist: playlistId(input.playlist),
    visibility: input.visibility, category: input.category, madeForKids: input.madeForKids,
    autoStart: input.autoStart, deferThumbnails: input.deferThumbnails, sessions, id
  }
}

export function matchBroadcasts(sessions, broadcasts, channelId, state) {
  return sessions.map((session, index) => {
    const id = state?.sessions?.[index]?.id
    const sameTime = broadcasts.filter(b => b.snippet?.channelId === channelId &&
      Date.parse(b.snippet.scheduledStartTime) === Date.parse(session.start))
    const candidates = sameTime.filter(b => b.id === id || b.snippet.title === session.title)
    if (candidates.length > 1 || (!candidates.length && (id || sameTime.length))) {
      throw new Error(`Cannot safely identify "${session.title}". Check for duplicates or conflicting broadcasts.`)
    }
    const found = candidates[0]
    if (found && ((id && found.id !== id) || !['created', 'ready'].includes(found.status?.lifeCycleStatus))) {
      throw new Error(`The saved broadcast for "${session.title}" is different or no longer upcoming.`)
    }
    return found ?? null
  })
}

function readState(directory, id) {
  try { return JSON.parse(readFileSync(join(directory, `${id}.json`), 'utf8')) } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function saveState(directory, id, state) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const path = join(directory, `${id}.json`)
  writeFileSync(`${path}.tmp`, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
  renameSync(`${path}.tmp`, path)
}

export async function inspectAccount(token, api = { request, listAll }) {
  const channels = await api.listAll(token, 'youtube/v3/channels', { part: 'snippet', mine: 'true' })
  if (channels.length !== 1) throw new Error('Sign in as the owner of exactly one YouTube channel.')
  const streams = await api.listAll(token, 'youtube/v3/liveStreams', { part: 'snippet,contentDetails,status', mine: 'true' })
  return {
    channel: { id: channels[0].id, title: channels[0].snippet.title },
    streams: streams.filter(stream => stream.contentDetails?.isReusable).map(stream => ({
      id: stream.id, title: stream.snippet.title, status: stream.status?.streamStatus
    }))
  }
}

export async function preparePlan(token, input, directory, api = { request, listAll }) {
  const event = validateEvent(input)
  const state = readState(directory, event.id)
  const account = await inspectAccount(token, api)
  if (state && (state.version !== 1 || state.channelId !== account.channel.id ||
      !Array.isArray(state.sessions) || state.sessions.length !== event.sessions.length ||
      state.sessions.some((record, i) => !record || record.title !== event.sessions[i].title))) {
    throw new Error('Saved progress belongs to a different channel or is invalid.')
  }
  const streams = event.sessions.map(session => account.streams.find(item => item.id === session.streamId))
  if (streams.some(stream => !stream || !['ready', 'inactive'].includes(stream.status))) {
    throw new Error('Choose an inactive reusable stream from this channel for every session.')
  }
  const playlists = new Map()
  for (const id of new Set(event.sessions.map(session => session.playlist).filter(Boolean))) {
    const response = await api.request(token, 'youtube/v3/playlists', { part: 'snippet', id })
    const playlist = response.items?.[0]
    if (!playlist || playlist.snippet.channelId !== account.channel.id) throw new Error(`Playlist ${id} not found on this channel.`)
    playlists.set(id, playlist)
  }
  const broadcasts = await api.listAll(token, 'youtube/v3/liveBroadcasts', { part: 'snippet,status,contentDetails', mine: 'true' })
  const matches = matchBroadcasts(event.sessions, broadcasts, account.channel.id, state)
  if (state?.pending) {
    const p = state.pending
    if (!Number.isInteger(p.index) || p.index < 0 || p.index >= event.sessions.length ||
        !['create', 'bind', 'playlist', 'thumbnail'].includes(p.operation)) throw new Error('Invalid pending operation in saved progress.')
    if (!matches[p.index] && !(p.operation === 'create' && input.confirmMissing === true)) {
      throw new Error(`A previous ${p.operation} for "${event.sessions[p.index].title}" has an uncertain outcome. Verify it before retrying; no changes were made.`)
    }
  }
  const membership = new Map()
  for (const id of playlists.keys()) {
    const items = await api.listAll(token, 'youtube/v3/playlistItems', { part: 'snippet', playlistId: id })
    membership.set(id, new Set(items.map(item => item.snippet?.resourceId?.videoId).filter(Boolean)))
  }
  if (state?.pending?.operation === 'playlist') {
    const { index, playlist } = state.pending
    if (event.sessions[index].playlist !== playlist || !membership.get(playlist)?.has(matches[index]?.id)) {
      throw new Error('A previous playlist addition has an uncertain outcome. Check the original playlist before retrying.')
    }
  }
  const statuses = []
  for (const [index, broadcast] of matches.entries()) {
    if (!broadcast) { statuses.push(null); continue }
    const response = await api.request(token, 'youtube/v3/videos', { part: 'status', id: broadcast.id })
    const video = response.items?.[0]
    const s = video?.status
    if (video?.id !== broadcast.id || !s || typeof s.embeddable !== 'boolean' ||
        typeof s.publicStatsViewable !== 'boolean' || typeof s.license !== 'string' ||
        typeof s.privacyStatus !== 'string' || s.publishAt) {
      throw new Error(`Cannot safely preserve settings for "${broadcast.snippet.title}".`)
    }
    statuses.push({
      privacyStatus: event.sessions[index].visibility, selfDeclaredMadeForKids: event.sessions[index].madeForKids,
      embeddable: s.embeddable, publicStatsViewable: s.publicStatsViewable, license: s.license,
      ...(s.containsSyntheticMedia === undefined ? {} : { containsSyntheticMedia: s.containsSyntheticMedia })
    })
  }
  return { event, state, account, streams, playlists, matches, statuses, membership }
}

export async function runPlan(token, plan, directory, thumbnail, report, api = { request, listAll }) {
  const { event, account, matches, statuses, membership } = plan
  let state = plan.state ?? {
    version: 1, channelId: account.channel.id,
    sessions: event.sessions.map(session => ({ title: session.title }))
  }
  for (let i = 0; i < matches.length; i++) {
    const image = Array.isArray(thumbnail) ? thumbnail[i] : thumbnail
    const imageHash = image ? hash(image.bytes) : ''
    const broadcast = matches[i]
    if (!broadcast) continue
    const record = state.sessions[i]
    if (record.id && record.id !== broadcast.id) throw new Error('Saved broadcast changed after planning.')
    record.id = broadcast.id
    record.bound = broadcast.contentDetails?.boundStreamId === event.sessions[i].streamId
    if (image && record.thumbnailHash !== imageHash) delete record.thumbnailHash
  }
  delete state.pending
  saveState(directory, event.id, state)
  for (let i = 0; i < event.sessions.length; i++) {
    const session = event.sessions[i]
    const image = Array.isArray(thumbnail) ? thumbnail[i] : thumbnail
    const imageHash = image ? hash(image.bytes) : ''
    const record = state.sessions[i]
    const existing = matches[i]
    report(`${i + 1}/${event.sessions.length}: ${existing ? 'Updating' : 'Creating'} ${session.title}`)
    async function step(operation, action, saveResult) {
      state.pending = { index: i, operation, ...(operation === 'playlist' ? { playlist: session.playlist } : {}) }
      saveState(directory, event.id, state)
      try {
        const result = await action()
        saveResult(result)
      } catch (error) {
        if (operation === 'create' && error instanceof YouTubeApiError && error.status === 403 &&
            ['userRequestsExceedRateLimit', 'rateLimitExceeded', 'quotaExceeded'].includes(error.reason)) {
          delete state.pending
          saveState(directory, event.id, state)
        }
        throw error
      }
      delete state.pending
      saveState(directory, event.id, state)
    }
    if (existing) {
      await api.request(token, 'youtube/v3/liveBroadcasts', { part: 'snippet' }, {
        method: 'PUT', json: { id: record.id, snippet: {
          title: session.title, description: session.description, scheduledStartTime: session.start,
          scheduledEndTime: session.end, categoryId: session.category
        } }
      })
      await api.request(token, 'youtube/v3/videos', { part: 'status' }, {
        method: 'PUT', json: { id: record.id, status: statuses[i] }
      })
    } else {
      await step('create', () => api.request(token, 'youtube/v3/liveBroadcasts', { part: 'snippet,status,contentDetails' }, {
        method: 'POST', json: {
          snippet: { title: session.title, description: session.description, scheduledStartTime: session.start, scheduledEndTime: session.end, categoryId: session.category },
          status: { privacyStatus: session.visibility, selfDeclaredMadeForKids: session.madeForKids },
          contentDetails: { enableAutoStart: session.autoStart, enableAutoStop: false, monitorStream: { enableMonitorStream: false } }
        }
      }), result => {
        if (!result.id) throw new Error('YouTube did not return a broadcast ID.')
        record.id = result.id
      })
    }
    if (!record.bound) {
      await step('bind', () => api.request(token, 'youtube/v3/liveBroadcasts/bind', { part: 'id', id: record.id, streamId: session.streamId }, { method: 'POST' }), () => { record.bound = true })
    }
    const playlistItems = membership.get(session.playlist)
    if (session.playlist && !playlistItems.has(record.id)) {
      await step('playlist', () => api.request(token, 'youtube/v3/playlistItems', { part: 'snippet' }, {
        method: 'POST', json: { snippet: { playlistId: session.playlist, resourceId: { kind: 'youtube#video', videoId: record.id } } }
      }), () => { playlistItems.add(record.id) })
    }
    if (image && !session.deferThumbnails && record.thumbnailHash !== imageHash) {
      await step('thumbnail', () => api.request(token, 'upload/youtube/v3/thumbnails/set', { videoId: record.id, uploadType: 'media' }, {
        method: 'POST', contentType: image.mime, body: image.bytes
      }), () => { record.thumbnailHash = imageHash })
    }
    report(`Done: ${session.title} https://youtu.be/${record.id}`)
  }
  return { count: event.sessions.length, thumbnailsDeferred: event.sessions.some((session, i) =>
    session.deferThumbnails || !(Array.isArray(thumbnail) ? thumbnail[i] : thumbnail)) }
}
