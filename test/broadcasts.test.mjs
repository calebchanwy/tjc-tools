import test from 'node:test'
import assert from 'node:assert/strict'
import { deleteBroadcast, listBroadcasts, updateBroadcast } from '../broadcasts.mjs'

function fixture() {
  const start = new Date(Date.now() + 30 * 86400000).toISOString()
  const end = new Date(Date.parse(start) + 3600000).toISOString()
  const item = {
    id: 'video1', snippet: { channelId: 'channel', title: 'Title', description: 'Description', scheduledStartTime: start, scheduledEndTime: end },
    status: { privacyStatus: 'unlisted', lifeCycleStatus: 'ready' }, contentDetails: { enableAutoStart: true }
  }
  const calls = []
  const api = {
    async listAll() { return [structuredClone(item)] },
    async request(_token, endpoint, params, options = {}) {
      calls.push({ endpoint, params, options })
      if (!options.method) return { items: [structuredClone(item)] }
      return {}
    }
  }
  return { item, calls, api }
}

test('broadcast edits preserve unrelated fields and reject stale selections', async () => {
  const { item, calls, api } = fixture()
  const [selected] = await listBroadcasts('token', 'channel', api)
  await updateBroadcast('token', 'channel', { ...selected, title: 'New title', privacy: 'private' }, api)
  const update = calls.at(-1)
  assert.equal(update.options.method, 'PUT')
  assert.deepEqual(update.options.json, {
    id: item.id,
    snippet: { title: 'New title', description: item.snippet.description, scheduledStartTime: item.snippet.scheduledStartTime, scheduledEndTime: item.snippet.scheduledEndTime },
    status: { privacyStatus: 'private' }
  })
  item.snippet.title = 'Changed elsewhere'
  await assert.rejects(updateBroadcast('token', 'channel', selected, api), /changed since it was loaded/)
  assert.equal(calls.filter(call => call.options.method === 'PUT').length, 1)
})

test('broadcast management rejects unsafe times, foreign channels, and unconfirmed deletion', async () => {
  const { item, calls, api } = fixture()
  const [selected] = await listBroadcasts('token', 'channel', api)
  await assert.rejects(updateBroadcast('token', 'channel', { ...selected, start: '2027-02-30T12:00:00Z' }, api), /Invalid start time/)
  await assert.rejects(updateBroadcast('token', 'channel', { ...selected, end: '' }, api), /end time cannot be removed/)
  await assert.rejects(deleteBroadcast('token', 'channel', { ...selected, confirmation: 'delete' }, api), /Type DELETE/)
  item.status.lifeCycleStatus = 'live'
  const [live] = await listBroadcasts('token', 'channel', api)
  const changedStart = new Date(Date.parse(live.start) + 60000).toISOString()
  await assert.rejects(updateBroadcast('token', 'channel', { ...live, start: changedStart }, api), /schedule.*cannot be changed/)
  item.snippet.channelId = 'another-channel'
  await assert.rejects(deleteBroadcast('token', 'channel', { ...live, confirmation: 'DELETE' }, api), /cannot be safely managed/)
  assert.equal(calls.filter(call => call.options.method).length, 0)
})

test('upcoming broadcasts can be rescheduled without adding an absent end time', async () => {
  const { item, calls, api } = fixture()
  delete item.snippet.scheduledEndTime
  const [selected] = await listBroadcasts('token', 'channel', api)
  const start = new Date(Date.parse(selected.start) + 3600000).toISOString()
  await updateBroadcast('token', 'channel', { ...selected, start }, api)
  assert.equal(calls.at(-1).options.json.snippet.scheduledStartTime, start)
  assert.equal('scheduledEndTime' in calls.at(-1).options.json.snippet, false)
  item.snippet.scheduledStartTime = '1970-01-01T00:00:00Z'
  const [unscheduled] = await listBroadcasts('token', 'channel', api)
  await assert.rejects(updateBroadcast('token', 'channel', { ...unscheduled, start }, api), /schedule.*cannot be changed/)
})
