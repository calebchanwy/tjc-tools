import { createHash } from 'node:crypto'

const endpoint = 'youtube/v3/liveBroadcasts'
const privacyValues = new Set(['public', 'private', 'unlisted'])

function details(item, channelId) {
  if (!item || item.snippet?.channelId !== channelId || typeof item.id !== 'string' ||
      !/^[A-Za-z0-9_-]+$/.test(item.id) || typeof item.snippet?.title !== 'string' ||
      typeof item.status?.lifeCycleStatus !== 'string' ||
      ['description', 'scheduledStartTime', 'scheduledEndTime'].some(key =>
        item.snippet[key] !== undefined && typeof item.snippet[key] !== 'string')) {
    throw new Error('YouTube returned a broadcast that cannot be safely managed.')
  }
  const broadcast = {
    id: item.id,
    title: item.snippet.title,
    description: item.snippet.description ?? '',
    start: item.snippet.scheduledStartTime ?? '',
    end: item.snippet.scheduledEndTime ?? '',
    privacy: item.status.privacyStatus ?? '',
    lifecycle: item.status.lifeCycleStatus
  }
  broadcast.revision = createHash('sha256').update(JSON.stringify(broadcast)).digest('hex')
  return broadcast
}

export async function listBroadcasts(token, channelId, api) {
  const items = await api.listAll(token, endpoint, { part: 'snippet,status', mine: 'true' })
  return items.map(item => details(item, channelId))
}

function validateSelection(input) {
  if (!input || typeof input.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.id) ||
      typeof input.revision !== 'string' || !/^[a-f0-9]{64}$/.test(input.revision)) {
    throw new Error('Select a broadcast from the current list.')
  }
}

async function currentBroadcast(token, channelId, input, api) {
  validateSelection(input)
  const result = await api.request(token, endpoint, { part: 'snippet,status', id: input.id })
  if (!Array.isArray(result.items) || result.items.length !== 1) throw new Error('Broadcast not found. Refresh the list.')
  const current = details(result.items[0], channelId)
  if (current.id !== input.id || current.revision !== input.revision) {
    throw new Error('This broadcast changed since it was loaded. Refresh the list before continuing.')
  }
  return current
}

function time(value, label) {
  const match = typeof value === 'string' && /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.exec(value)
  const fields = match && match.slice(1).map(Number)
  const date = fields && new Date(Date.UTC(fields[0], fields[1] - 1, ...fields.slice(2)))
  if (!date || date.getUTCFullYear() !== fields[0] || date.getUTCMonth() !== fields[1] - 1 ||
      date.getUTCDate() !== fields[2] || date.getUTCHours() !== fields[3] ||
      date.getUTCMinutes() !== fields[4] || date.getUTCSeconds() !== fields[5] ||
      !Number.isFinite(Date.parse(value))) throw new Error(`Invalid ${label} time.`)
  return value
}

export async function updateBroadcast(token, channelId, input, api) {
  const current = await currentBroadcast(token, channelId, input, api)
  if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 100 || /[<>]/.test(input.title) ||
      typeof input.description !== 'string' || input.description.length > 5000 || typeof input.end !== 'string' ||
      !privacyValues.has(input.privacy)) throw new Error('Provide a valid title, description and visibility.')
  const start = time(input.start, 'start')
  const end = input.end ? time(input.end, 'end') : ''
  if (current.end && !end) throw new Error('An existing end time cannot be removed here.')
  if (end && Date.parse(end) <= Date.parse(start)) throw new Error('The end time must be after the start time.')
  if (start !== current.start || end !== current.end) {
    if (!['created', 'ready'].includes(current.lifecycle) || Date.parse(current.start) === 0) {
      throw new Error('The schedule of this broadcast cannot be changed here.')
    }
    if (Date.parse(start) <= Date.now()) throw new Error('The start time must be in the future.')
    const latest = new Date()
    latest.setUTCFullYear(latest.getUTCFullYear() + 3)
    if (Date.parse(start) > latest.getTime()) throw new Error('The start time cannot be more than three years away.')
  }
  const snippet = {
    title: input.title, description: input.description, scheduledStartTime: start,
    ...(end ? { scheduledEndTime: end } : {})
  }
  await api.request(token, endpoint, { part: 'snippet,status' }, {
    method: 'PUT', json: { id: current.id, snippet, status: { privacyStatus: input.privacy } }
  })
}

export async function deleteBroadcast(token, channelId, input, api) {
  if (input?.confirmation !== 'DELETE') throw new Error('Type DELETE to confirm deletion.')
  const current = await currentBroadcast(token, channelId, input, api)
  await api.request(token, endpoint, { id: current.id }, { method: 'DELETE' })
}

export async function deleteBroadcasts(token, channelId, input, api) {
  if (input?.confirmation !== 'DELETE') throw new Error('Type DELETE to confirm deletion.')
  if (!Array.isArray(input.broadcasts) || !input.broadcasts.length) throw new Error('Select at least one broadcast.')
  const ids = new Set()
  for (const broadcast of input.broadcasts) {
    validateSelection(broadcast)
    if (ids.has(broadcast.id)) throw new Error('A broadcast was selected more than once.')
    ids.add(broadcast.id)
  }
  const deleted = []
  for (const broadcast of input.broadcasts) {
    try {
      await deleteBroadcast(token, channelId, { ...broadcast, confirmation: input.confirmation }, api)
      deleted.push(broadcast.id)
    } catch (error) {
      return { deleted, stopped: { id: broadcast.id, error: error.message } }
    }
  }
  return { deleted, stopped: null }
}
