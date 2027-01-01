import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { parseCSV } from '../public/csv.mjs'
import { sessions as amtcSessions } from '../amtc-schedule.mjs'
import { matchBroadcasts, preparePlan, runPlan, validateEvent } from '../schedule.mjs'
import { createYouTubeClient, YouTubeApiError } from '../youtube.mjs'

const future = `${new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10)}T`
const referenceTime = Date.UTC(2026, 0, 1)
function event(rows = [
  { topic: 'Prayer', start: `${future}11:00`, end: `${future}12:00`, speaker: '' },
  { topic: 'Prayer', start: `${future}09:00`, end: `${future}10:00`, speaker: 'Speaker' }
]) {
  return {
    name: 'Conference', description: 'Default', timezone: 'Europe/London', streamId: 'stream',
    playlist: 'playlist', visibility: 'unlisted', category: '29', madeForKids: false,
    autoStart: false, deferThumbnails: true, sessions: rows
  }
}

function fakeApi() {
  const broadcasts = []
  const playlist = new Set()
  const calls = []
  let failure
  let next = 0
  return {
    broadcasts, playlist, calls,
    failCreate(error) { failure = error },
    async listAll(_token, endpoint) {
      if (endpoint.endsWith('/channels')) return [{ id: 'channel', snippet: { title: 'Channel' } }]
      if (endpoint.endsWith('/liveStreams')) return [
        { id: 'stream', snippet: { title: 'Stream' }, contentDetails: { isReusable: true }, status: { streamStatus: 'inactive' } },
        { id: 'other-stream', snippet: { title: 'Other stream' }, contentDetails: { isReusable: true }, status: { streamStatus: 'inactive' } }
      ]
      if (endpoint.endsWith('/liveBroadcasts')) return structuredClone(broadcasts)
      if (endpoint.endsWith('/playlistItems')) return [...playlist].map(id => ({ snippet: { resourceId: { videoId: id } } }))
      throw new Error(`Unexpected list: ${endpoint}`)
    },
    async request(_token, endpoint, params = {}, options = {}) {
      calls.push({ endpoint, params, options })
      if (endpoint.endsWith('/playlists')) return { items: [{ snippet: { channelId: 'channel', title: 'Playlist' } }] }
      if (endpoint.endsWith('/videos') && !options.method) return { items: [{ id: params.id, status: {
        privacyStatus: 'unlisted', embeddable: true, publicStatsViewable: true, license: 'youtube'
      } }] }
      if (endpoint.endsWith('/liveBroadcasts') && options.method === 'POST') {
        if (failure) throw failure
        const id = `video${++next}`
        broadcasts.push({ id, snippet: { ...options.json.snippet, channelId: 'channel' }, status: { lifeCycleStatus: 'ready' }, contentDetails: {} })
        return { id }
      }
      if (endpoint.endsWith('/liveBroadcasts/bind')) {
        broadcasts.find(b => b.id === params.id).contentDetails.boundStreamId = params.streamId
        return {}
      }
      if (endpoint.endsWith('/playlistItems') && options.method === 'POST') {
        playlist.add(options.json.snippet.resourceId.videoId)
        return {}
      }
      if (options.method === 'PUT' || endpoint.endsWith('/thumbnails/set')) return {}
      throw new Error(`Unexpected request: ${endpoint}`)
    }
  }
}

async function withDirectory(fn) {
  const directory = mkdtempSync(join(tmpdir(), 'tjc-scheduler-test-'))
  let id
  try { await fn(directory, value => { id = value }) } finally {
    if (id) {
      rmSync(join(directory, `${id}.json`), { force: true })
    }
    rmdirSync(directory)
  }
}

test('YouTube client reports injected network errors with their cause', async () => {
  const cause = new Error('fetch failed', { cause: { code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' } })
  const api = createYouTubeClient(async () => { throw cause })
  await assert.rejects(api.listAll('test-token', 'youtube/v3/channels', {}), error => {
    assert.match(error.message, /YouTube GET youtube\/v3\/channels: fetch failed \(UNABLE_TO_GET_ISSUER_CERT_LOCALLY\)/)
    assert.equal(error.cause, cause)
    return true
  })
})

test('CSV supports quoted text and reports malformed rows', () => {
  const rows = parseCSV('topic,start,end,speaker\r\n"Prayer, morning",2030-01-03 09:00,2030-01-03 10:00,"A ""B"""\r\n')
  assert.deepEqual(rows, [{ topic: 'Prayer, morning', start: '2030-01-03T09:00', end: '2030-01-03T10:00', speaker: 'A "B"' }])
  assert.throws(() => parseCSV('topic,start,end\n"broken,2030-01-03 09:00,2030-01-03 10:00'), /Unclosed/)
  assert.throws(() => parseCSV('topic,start,end\nPrayer,2030-01-03,2030-01-03'), /YYYY-MM-DD/)
})

test('sessions are numbered chronologically and omit missing speakers', () => {
  const result = validateEvent(event())
  assert.equal(result.sessions[0].title, 'Conference - Prayer (1)')
  assert.equal(result.sessions[0].description, 'Default | Speaker: Speaker')
  assert.equal(result.sessions[1].title, 'Conference - Prayer (2)')
  assert.equal(result.sessions[1].description, 'Default')
})

test('time zones account for DST and reject ambiguous or nonexistent times', () => {
  const valid = event([{ topic: 'A', start: '2030-07-01T10:00', end: '2030-07-01T11:00', speaker: '' }])
  assert.equal(validateEvent(valid, Date.UTC(2029, 0, 1)).sessions[0].start, '2030-07-01T09:00:00.000Z')
  const spring = event([{ topic: 'A', start: '2030-03-31T01:30', end: '2030-03-31T03:00', speaker: '' }])
  assert.throws(() => validateEvent(spring, Date.UTC(2029, 0, 1)), /nonexistent/)
  const autumn = event([{ topic: 'A', start: '2030-10-27T01:30', end: '2030-10-27T03:00', speaker: '' }])
  assert.throws(() => validateEvent(autumn, Date.UTC(2029, 0, 1)), /ambiguous/)
  assert.throws(() => validateEvent(valid, referenceTime), /more than three years/)
})

test('matching rejects duplicates and conflicting broadcasts at the same time', () => {
  const sessions = validateEvent(event()).sessions
  const broadcast = { id: 'v1', snippet: { channelId: 'channel', title: sessions[0].title, scheduledStartTime: sessions[0].start }, status: { lifeCycleStatus: 'ready' } }
  assert.equal(matchBroadcasts(sessions, [broadcast], 'channel', null)[0].id, 'v1')
  assert.throws(() => matchBroadcasts(sessions, [broadcast, { ...broadcast, id: 'v2' }], 'channel', null), /Cannot safely identify/)
  assert.throws(() => matchBroadcasts(sessions, [{ ...broadcast, snippet: { ...broadcast.snippet, title: 'Different' } }], 'channel', null), /Cannot safely identify/)
})

test('resume updates matching broadcasts without creating duplicates', async () => {
  await withDirectory(async (directory, remember) => {
    const api = fakeApi()
    const input = event()
    const first = await preparePlan('token', input, directory, api)
    remember(first.event.id)
    assert.deepEqual(first.matches, [null, null])
    await runPlan('token', first, directory, null, () => {}, api)
    assert.equal(api.broadcasts.length, 2)
    assert.equal(api.playlist.size, 2)
    const second = await preparePlan('token', input, directory, api)
    assert.equal(second.matches.filter(Boolean).length, 2)
    await runPlan('token', second, directory, null, () => {}, api)
    assert.equal(api.broadcasts.length, 2)
    assert.equal(api.playlist.size, 2)
    assert.equal(api.calls.filter(call => call.endpoint.endsWith('/liveBroadcasts') && call.options.method === 'POST').length, 2)
  })
})

test('per-session overrides reach YouTube while other sessions retain defaults', async () => {
  await withDirectory(async (directory, remember) => {
    const api = fakeApi()
    const input = {
      ...event(), deferThumbnails: false,
      sessions: [
        { topic: 'Late', start: `${future}11:00`, end: `${future}12:00`, speaker: 'Speaker',
          overrides: { title: 'Custom title', description: '', visibility: 'private', category: '27',
            madeForKids: true, streamId: 'other-stream', playlist: 'other-playlist', autoStart: true,
            deferThumbnails: false, thumbnailMode: 'custom' } },
        { topic: 'Early', start: `${future}09:00`, end: `${future}10:00`, speaker: '' }
      ]
    }
    const plan = await preparePlan('token', input, directory, api)
    remember(plan.event.id)
    assert.deepEqual(plan.event.sessions.map(row => row.sourceIndex), [1, 0])
    assert.equal(plan.event.sessions[1].description, '')
    const images = [{ bytes: Buffer.from('default image'), mime: 'image/png' }, { bytes: Buffer.from('custom image'), mime: 'image/jpeg' }]
    await runPlan('token', plan, directory, images, () => {}, api)
    const creates = api.calls.filter(call => call.endpoint.endsWith('/liveBroadcasts') && call.options.method === 'POST')
    assert.equal(creates[0].options.json.snippet.title, 'Conference - Early (1)')
    assert.equal(creates[1].options.json.snippet.title, 'Custom title')
    assert.equal(creates[1].options.json.snippet.description, '')
    assert.equal(creates[1].options.json.snippet.categoryId, '27')
    assert.deepEqual(creates[1].options.json.status, { privacyStatus: 'private', selfDeclaredMadeForKids: true })
    assert.equal(creates[1].options.json.contentDetails.enableAutoStart, true)
    const bindings = api.calls.filter(call => call.endpoint.endsWith('/liveBroadcasts/bind'))
    assert.deepEqual(bindings.map(call => call.params.streamId), ['stream', 'other-stream'])
    const insertions = api.calls.filter(call => call.endpoint.endsWith('/playlistItems') && call.options.method === 'POST')
    assert.deepEqual(insertions.map(call => call.options.json.snippet.playlistId), ['playlist', 'other-playlist'])
    const uploads = api.calls.filter(call => call.endpoint.endsWith('/thumbnails/set'))
    assert.deepEqual(uploads.map(call => call.options.body.toString()), ['default image', 'custom image'])
    const resumed = await preparePlan('token', input, directory, api)
    await runPlan('token', resumed, directory, images, () => {}, api)
    assert.equal(api.calls.filter(call => call.endpoint.endsWith('/thumbnails/set')).length, 2)
    assert.equal(api.broadcasts.length, 2)
  })
})

test('invalid overrides are rejected rather than silently defaulted', () => {
  const input = event()
  input.sessions[0].overrides = { visibility: null }
  assert.throws(() => validateEvent(input), /Invalid broadcast settings/)
  input.sessions[0].overrides = { playlist: null }
  assert.throws(() => validateEvent(input), /Invalid playlist/)
  input.sessions[0].overrides = { unsupported: true }
  assert.throws(() => validateEvent(input), /Invalid overrides/)
})

test('rate-limit rejection is resumable; uncertain creation is not retried blindly', async () => {
  for (const [failure, pending] of [
    [new YouTubeApiError('rate limited', 403, 'userRequestsExceedRateLimit'), false],
    [new Error('connection lost'), true]
  ]) {
    await withDirectory(async (directory, remember) => {
      const api = fakeApi()
      api.failCreate(failure)
      const plan = await preparePlan('token', event(), directory, api)
      remember(plan.event.id)
      await assert.rejects(runPlan('token', plan, directory, null, () => {}, api))
      const state = JSON.parse(readFileSync(join(directory, `${plan.event.id}.json`), 'utf8'))
      assert.equal(Boolean(state.pending), pending)
      if (pending) {
        await assert.rejects(preparePlan('token', event(), directory, api), /uncertain outcome/)
        api.failCreate(null)
        const verified = await preparePlan('token', { ...event(), confirmMissing: true }, directory, api)
        await runPlan('token', verified, directory, null, () => {}, api)
        assert.equal(api.broadcasts.length, 2)
      }
    })
  }
})

test('completed thumbnail hashes survive a run without a thumbnail', async () => {
  await withDirectory(async (directory, remember) => {
    const api = fakeApi()
    const input = { ...event(), deferThumbnails: false }
    const image = { bytes: Buffer.from('image'), mime: 'image/png' }
    const first = await preparePlan('token', input, directory, api)
    remember(first.event.id)
    await runPlan('token', first, directory, image, () => {}, api)
    const deferred = await preparePlan('token', { ...input, deferThumbnails: true }, directory, api)
    await runPlan('token', deferred, directory, null, () => {}, api)
    const again = await preparePlan('token', input, directory, api)
    await runPlan('token', again, directory, image, () => {}, api)
    assert.equal(api.calls.filter(call => call.endpoint.endsWith('/thumbnails/set')).length, 2)
  })
})

test('an uncertain playlist addition is never silently repeated', async () => {
  await withDirectory(async (directory, remember) => {
    const api = fakeApi()
    const realRequest = api.request
    api.request = async (...args) => {
      if (args[1].endsWith('/playlistItems') && args[3]?.method === 'POST') throw new Error('connection lost')
      return realRequest(...args)
    }
    const plan = await preparePlan('token', event(), directory, api)
    remember(plan.event.id)
    await assert.rejects(runPlan('token', plan, directory, null, () => {}, api), /connection lost/)
    await assert.rejects(preparePlan('token', event(), directory, api), /playlist addition has an uncertain outcome/)
    api.playlist.add(api.broadcasts[0].id)
    api.request = realRequest
    const resumed = await preparePlan('token', event(), directory, api)
    await runPlan('token', resumed, directory, null, () => {}, api)
    assert.equal(api.broadcasts.length, 2)
  })
})

test('AMTC example preserves the original 50 titles and start times', () => {
  const rows = parseCSV(readFileSync(new URL('../examples/amtc-2027.csv', import.meta.url), 'utf8'))
  const input = { ...event(rows), name: 'AMTC 2027' }
  const result = validateEvent(input, referenceTime)
  const preview = execFileSync(process.execPath, [new URL('../amtc-schedule.mjs', import.meta.url).pathname, '--preview'], { encoding: 'utf8' })
    .split('\n').filter(line => line.startsWith('2027-'))
  assert.equal(result.sessions.length, 50)
  for (let i = 0; i < 50; i++) {
    assert.ok(preview[i].includes(result.sessions[i].title))
    assert.equal(preview[i].slice(0, 20), result.sessions[i].start.replace('.000Z', 'Z'))
    assert.equal(amtcSessions[i].description, amtcSessions[i].speaker === 'Not specified'
      ? 'Africa Ministry Training Course 2027'
      : `Africa Ministry Training Course 2027 | Speaker: ${amtcSessions[i].speaker}`)
  }
})
