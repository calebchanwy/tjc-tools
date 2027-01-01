import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'

const channelId = `UC${'x'.repeat(22)}`
const source = readFileSync(new URL('../apps-script/weekly-services/Code.gs', import.meta.url), 'utf8')
  .replace("channelId: ''", `channelId: '${channelId}'`)
  .replace("streamId: ''", "streamId: 'stream'")
const template = 'Youtube Description Template\nSpeaker:\nHymns:\n\nDefault description'
const header = ['Date', 'Time', 'Hymn(s)', 'Sermon Title', 'Speaker']

function formatDate(date, timezone, pattern) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'shortOffset'
  })
  const parts = Object.fromEntries(formatter.formatToParts(date).map(part => [part.type, part.value]))
  if (pattern === 'yyyy') return parts.year
  if (pattern === 'Z') {
    const match = /^GMT(?:(\+|-)(\d{1,2})(?::(\d{2}))?)?$/.exec(parts.timeZoneName)
    if (!match) throw new Error('Unsupported mock timezone')
    return `${match[1] || '+'}${String(match[2] || 0).padStart(2, '0')}${match[3] || '00'}`
  }
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
}

function fixture() {
  const now = { value: Date.parse('2027-01-01T12:00:00Z') }
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now.value])) }
    static now() { return now.value }
  }
  const rows = [
    ['Service Record'], [template], ['Timetable'], header,
    ['02/01/27', '1:40 pm', '12, 34', 'First sermon', 'Speaker One'],
    ['02/01/27', '2:50 pm', '', 'Second sermon', 'Speaker Two'],
    ['08/01/27', '8:00 pm', '', '', '']
  ]
  const setup = { spreadsheetId: 'sheet', sheetId: 7, timezone: 'Europe/London', channelId, streamId: 'stream', yearTabs: true }
  const saved = new Map([['weekly/setup', JSON.stringify(setup)]])
  const properties = {
    getProperty: key => saved.get(key) ?? null,
    setProperty: (key, value) => saved.set(key, value),
    deleteProperty: key => saved.delete(key),
    getProperties: () => Object.fromEntries(saved)
  }
  const sheets = []
  function addSheet(id, name, contents) {
    const sheet = {
      getSheetId: () => id,
      getName: () => name,
      getDataRange: () => ({ getDisplayValues: () => contents }),
      getRange: () => ({ getDisplayValue: () => contents[1][0] })
    }
    sheets.push(sheet)
    return sheet
  }
  addSheet(7, '2027', rows)
  const spreadsheet = {
    getId: () => 'sheet',
    getActiveSheet: () => sheets[0],
    getSpreadsheetTimeZone: () => 'Europe/London',
    getSheets: () => sheets
  }
  const broadcasts = new Map()
  const calls = []
  const logs = []
  const promptAnswers = []
  let locked = false
  let loseCreateResponse = false
  let streamStatus = 'inactive'
  const clone = value => JSON.parse(JSON.stringify(value))
  const youtube = {
    Channels: { list: () => ({ items: [{ id: channelId, snippet: { title: 'Channel' } }] }) },
    LiveStreams: { list: () => ({ items: [{
      id: 'stream', snippet: { title: 'Stream' }, contentDetails: { isReusable: true }, status: { streamStatus }
    }] }) },
    LiveBroadcasts: {
      list(_part, options) {
        return { items: [...broadcasts.values()].filter(item => !options.id || item.id === options.id).map(clone) }
      },
      insert(body) {
        calls.push({ operation: 'create', body: clone(body) })
        const id = `video${broadcasts.size + 1}`
        broadcasts.set(id, {
          id, snippet: { ...clone(body.snippet), channelId },
          status: { ...clone(body.status), lifeCycleStatus: 'ready' }, contentDetails: clone(body.contentDetails)
        })
        if (loseCreateResponse) throw new Error('connection lost after creation')
        return { id }
      },
      bind(id, _part, options) {
        calls.push({ operation: 'bind', id })
        broadcasts.get(id).contentDetails.boundStreamId = options.streamId
      },
      update(body) {
        calls.push({ operation: 'update', body: clone(body) })
        Object.assign(broadcasts.get(body.id).snippet, clone(body.snippet))
        Object.assign(broadcasts.get(body.id).status, clone(body.status))
      }
    }
  }
  const ui = {
    Button: { OK: 'OK' }, ButtonSet: { OK_CANCEL: 'OK_CANCEL' },
    alert() { assert.equal(locked, false) },
    prompt() {
      assert.equal(locked, false)
      const answer = promptAnswers.shift()
      return { getSelectedButton: () => 'OK', getResponseText: () => answer }
    }
  }
  const context = createContext({
    Date: Clock, YouTube: youtube, PropertiesService: { getScriptProperties: () => properties },
    SpreadsheetApp: { openById: () => spreadsheet, getActiveSpreadsheet: () => spreadsheet, getUi: () => ui },
    ScriptApp: { getProjectTriggers: () => [] },
    LockService: { getScriptLock: () => ({
      tryLock: () => { if (locked) return false; locked = true; return true },
      releaseLock: () => { assert.equal(locked, true); locked = false }
    }) },
    Logger: { log: value => logs.push(value) },
    Utilities: {
      formatDate, DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (_algorithm, text) => [...createHash('sha256').update(text).digest()]
    }
  })
  runInContext(`${source}\nglobalThis.testApi = { syncWeeklyServices, previewWeeklyServices, configureWeeklyServices, resolvePendingWeeklyService }`, context)
  return {
    api: context.testApi, rows, sheets, addSheet, broadcasts, calls, saved, now, promptAnswers, logs, youtube,
    streamStatus: value => { streamStatus = value },
    loseCreateResponse: value => { loseCreateResponse = value }
  }
}

test('weekly sync creates once, updates sheet changes, and promotes the next service', () => {
  const f = fixture()
  f.api.previewWeeklyServices()
  assert.equal(f.calls.length, 0)
  assert.match(f.logs[0], /Visibility: new → public/)
  assert.match(f.logs[0], /Description:\nSpeaker: Speaker One\nHymns: 12, 34/)
  f.api.syncWeeklyServices()
  const first = f.broadcasts.get('video1')
  const second = f.broadcasts.get('video2')
  assert.equal(first.status.privacyStatus, 'public')
  assert.equal(second.status.privacyStatus, 'unlisted')
  assert.equal(first.snippet.scheduledStartTime, '2027-01-02T13:40:00.000Z')
  assert.equal(first.snippet.description, 'Speaker: Speaker One\nHymns: 12, 34\n\nDefault description')
  assert.equal('scheduledEndTime' in first.snippet, false)
  assert.equal(first.contentDetails.enableAutoStart, true)
  assert.equal(first.contentDetails.enableAutoStop, true)
  f.rows[4][3] = 'Changed sermon'
  f.rows[4][4] = 'Changed speaker'
  f.api.syncWeeklyServices()
  assert.equal(f.broadcasts.size, 2)
  assert.equal(first.snippet.title, 'Changed sermon')
  assert.match(first.snippet.description, /^Speaker: Changed speaker\n/)
  f.now.value = Date.parse('2027-01-02T14:00:00Z')
  f.api.syncWeeklyServices()
  assert.equal(first.status.privacyStatus, 'public')
  assert.equal(second.status.privacyStatus, 'unlisted')
  first.status.lifeCycleStatus = 'live'
  f.api.syncWeeklyServices()
  assert.equal(first.status.privacyStatus, 'public')
  assert.equal(second.status.privacyStatus, 'public')
})

test('year tabs and special-event sessions share one chronological visibility queue', () => {
  const f = fixture()
  f.now.value = Date.parse('2027-12-30T12:00:00Z')
  f.rows.splice(4, 3, ['31/12/27', '8:00 pm', '', 'Year-end service', 'Speaker One'])
  const nextRows = [
    ['Service Record'], [template], ['Timetable'], header,
    ['01/01/28', '9:30 am', '12', 'Special event', 'Speaker Two'],
    ['01/01/28', '10:30 am', '', 'Waiting for speaker', '']
  ]
  f.addSheet(8, '2028', nextRows)
  f.addSheet(9, '2026', [['Historic layout']])
  f.addSheet(10, 'Names - Dropdown', [['Unrelated data']])
  f.sheets.reverse()
  f.api.previewWeeklyServices()
  assert.equal(f.calls.length, 0)
  assert.match(f.logs.join('\n'), /Special event \(tab "2028", row 5\)/)
  assert.match(f.logs.join('\n'), /Checked timetable tabs: 2028, 2027/)
  f.api.syncWeeklyServices()
  assert.equal(f.broadcasts.size, 2)
  assert.equal(f.broadcasts.get('video1').status.privacyStatus, 'public')
  assert.equal(f.broadcasts.get('video2').status.privacyStatus, 'unlisted')
  assert.match(f.broadcasts.get('video2').snippet.description, /^Speaker: Speaker Two\nHymns: 12/)
  f.broadcasts.get('video1').status.lifeCycleStatus = 'live'
  f.api.syncWeeklyServices()
  assert.equal(f.broadcasts.get('video2').status.privacyStatus, 'public')
  assert.equal(f.broadcasts.size, 2)
})

test('duplicate start times across year tabs stop the sync before any writes', () => {
  const f = fixture()
  f.addSheet(8, '2028', [
    ['Service Record'], [template], ['Timetable'], header,
    ['02/01/27', '1:40 pm', '', 'Special event', 'Speaker Two']
  ])
  assert.throws(() => f.api.syncWeeklyServices(), /share start time/)
  assert.equal(f.calls.length, 0)
})

test('new year tabs are discovered while legacy records and late services remain managed', () => {
  const f = fixture()
  f.rows.splice(4, 3, ['31/12/27', '8:00 pm', '', 'Year-end service', 'Speaker One'])
  f.now.value = Date.parse('2027-12-30T12:00:00Z')
  f.api.syncWeeklyServices()
  const oldKey = [...f.saved.keys()].find(key => key.startsWith('weekly/service/'))
  assert.match(oldKey, /^weekly\/service\/7\//)
  f.addSheet(8, '2028', [
    ['Service Record'], [template], ['Timetable'], header,
    ['01/01/28', '9:30 am', '', 'Special event', 'Speaker Two']
  ])
  f.now.value = Date.parse('2028-01-01T00:30:00Z')
  f.api.syncWeeklyServices()
  assert.equal(f.broadcasts.size, 2)
  assert.equal(f.broadcasts.get('video1').status.privacyStatus, 'public')
  assert.equal(f.broadcasts.get('video2').status.privacyStatus, 'unlisted')
  assert.ok(f.saved.has(oldKey))
  f.sheets.pop()
  assert.throws(() => f.api.syncWeeklyServices(), /managed timetable tab \(8\) no longer exists/)
  assert.equal(f.broadcasts.size, 2)
})

test('upgrading a single-tab setup requires stopping its trigger before enabling year tabs', () => {
  const f = fixture()
  const setup = JSON.parse(f.saved.get('weekly/setup'))
  delete setup.yearTabs
  f.saved.set('weekly/setup', JSON.stringify(setup))
  f.addSheet(8, '2028', [
    ['Service Record'], [template], ['Timetable'], header,
    ['01/01/28', '9:30 am', '', 'Special event', 'Speaker Two']
  ])
  f.api.syncWeeklyServices()
  assert.equal(f.broadcasts.size, 2)
  assert.match(f.logs.join('\n'), /Year-tab support is not enabled/)
  f.saved.set('weekly/trigger', 'existing-trigger')
  assert.throws(() => f.api.configureWeeklyServices(), /Stop the existing weekly sync trigger/)
  assert.equal(JSON.parse(f.saved.get('weekly/setup')).yearTabs, undefined)
  f.saved.delete('weekly/trigger')
  f.api.configureWeeklyServices()
  f.api.syncWeeklyServices()
  assert.equal(f.broadcasts.size, 3)
})

test('sync stops before writes for incomplete, externally edited or ambiguous services', () => {
  const f = fixture()
  f.api.syncWeeklyServices()
  const count = f.calls.length
  f.rows[4][4] = ''
  assert.throws(() => f.api.syncWeeklyServices(), /became incomplete/)
  assert.equal(f.calls.length, count)
  f.rows[4][4] = 'Speaker One'
  f.broadcasts.get('video1').snippet.description = 'Edited elsewhere'
  assert.throws(() => f.api.syncWeeklyServices(), /changed outside/)
  assert.equal(f.calls.length, count)

  const other = fixture()
  other.broadcasts.set('existing', {
    id: 'existing', snippet: { channelId, title: 'Different title', scheduledStartTime: '2027-01-02T13:40:00.000Z' },
    status: { lifeCycleStatus: 'ready', privacyStatus: 'public' }, contentDetails: {}
  })
  assert.throws(() => other.api.syncWeeklyServices(), /Cannot safely match/)
  assert.equal(other.calls.length, 0)
})

test('uncertain creation is not automatically retried', () => {
  const f = fixture()
  f.loseCreateResponse(true)
  assert.throws(() => f.api.syncWeeklyServices(), /connection lost/)
  assert.equal(f.broadcasts.size, 1)
  assert.equal(f.calls.filter(call => call.operation === 'create').length, 1)
  f.loseCreateResponse(false)
  assert.throws(() => f.api.syncWeeklyServices(), /Uncertain create/)
  assert.equal(f.calls.filter(call => call.operation === 'create').length, 1)
  assert.equal(f.broadcasts.size, 1)
  const pendingKey = [...f.saved.keys()].find(key => key.startsWith('weekly/service/'))
  f.promptAnswers.push(pendingKey, 'video1')
  f.api.resolvePendingWeeklyService()
  f.api.syncWeeklyServices()
  assert.equal(f.broadcasts.size, 2)
  assert.equal(f.calls.filter(call => call.operation === 'create').length, 2)
})

test('adopts an exact existing match without changing its end time or auto-start setting', () => {
  const f = fixture()
  f.broadcasts.set('existing', {
    id: 'existing',
    snippet: { channelId, title: 'First sermon', description: 'Old', scheduledStartTime: '2027-01-02T13:40:00.000Z', scheduledEndTime: '2027-01-02T14:40:00.000Z' },
    status: { lifeCycleStatus: 'ready', privacyStatus: 'unlisted' },
    contentDetails: { boundStreamId: 'stream', enableAutoStart: false }
  })
  f.api.syncWeeklyServices()
  const existing = f.broadcasts.get('existing')
  assert.equal(existing.status.privacyStatus, 'public')
  assert.equal(existing.snippet.scheduledEndTime, '2027-01-02T14:40:00.000Z')
  assert.equal(existing.contentDetails.enableAutoStart, false)
  assert.equal(f.calls.filter(call => call.operation === 'create').length, 1)
  f.api.syncWeeklyServices()
  assert.equal(f.calls.filter(call => call.operation === 'create').length, 1)
})

test('does not adopt a broadcast that changes after the initial listing', () => {
  const f = fixture()
  f.broadcasts.set('existing', {
    id: 'existing',
    snippet: { channelId, title: 'First sermon', scheduledStartTime: '2027-01-02T13:40:00.000Z' },
    status: { lifeCycleStatus: 'ready', privacyStatus: 'unlisted' }, contentDetails: {}
  })
  const list = f.youtube.LiveBroadcasts.list
  f.youtube.LiveBroadcasts.list = (part, options) => {
    if (options.id === 'existing') f.broadcasts.get('existing').snippet.title = 'Edited elsewhere'
    return list(part, options)
  }
  assert.throws(() => f.api.syncWeeklyServices(), /matching broadcast.*changed/)
  assert.equal(f.calls.length, 0)
  assert.equal([...f.saved.keys()].some(key => key.startsWith('weekly/service/')), false)
})

test('promotes a bound next service before stopping on a later unbound service', () => {
  const f = fixture()
  f.api.syncWeeklyServices()
  f.broadcasts.get('video1').status.lifeCycleStatus = 'live'
  f.rows[6][3] = 'Later sermon'
  f.rows[6][4] = 'Another speaker'
  f.streamStatus('active')
  assert.throws(() => f.api.syncWeeklyServices(), /cannot safely bind/)
  assert.equal(f.broadcasts.get('video2').status.privacyStatus, 'public')
  assert.equal(f.calls.filter(call => call.operation === 'create').length, 2)
})

test('checks the stream again before binding when its status changes mid-sync', () => {
  const f = fixture()
  let checks = 0
  const list = f.youtube.LiveStreams.list
  f.youtube.LiveStreams.list = (part, options) => {
    if (options.id && ++checks === 2) f.streamStatus('active')
    return list(part, options)
  }
  assert.throws(() => f.api.syncWeeklyServices(), /cannot safely bind/)
  assert.equal(f.calls.filter(call => call.operation === 'bind').length, 0)
  assert.equal(f.broadcasts.size, 1)
  assert.equal(f.broadcasts.get('video1').status.privacyStatus, 'unlisted')
})

test('spreadsheet times respect London daylight saving and reject clock-change ambiguity', () => {
  const f = fixture()
  f.rows[4][0] = '03/07/27'
  f.api.syncWeeklyServices()
  assert.equal(f.broadcasts.get('video2').snippet.scheduledStartTime, '2027-07-03T12:40:00.000Z')
  const spring = fixture()
  spring.rows[4][0] = '28/03/27'
  spring.rows[4][1] = '1:30 am'
  assert.throws(() => spring.api.previewWeeklyServices(), /ambiguous or nonexistent/)
  const autumn = fixture()
  autumn.rows[4][0] = '31/10/27'
  autumn.rows[4][1] = '1:30 am'
  assert.throws(() => autumn.api.previewWeeklyServices(), /ambiguous or nonexistent/)
})
