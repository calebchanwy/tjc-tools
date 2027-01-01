const WeeklyServiceSync = (() => {
  const SETTINGS = Object.freeze({
    channelId: '',
    streamId: '',
    templateCell: 'A2',
    categoryId: '29',
    madeForKids: false
  })

  const SETUP_KEY = 'weekly/setup'
  const TRIGGER_KEY = 'weekly/trigger'
  const RECORD_PREFIX = 'weekly/service/'

  function assertSettings_() {
    if (!/^UC[A-Za-z0-9_-]{22}$/.test(SETTINGS.channelId) ||
        !/^[A-Za-z0-9_-]+$/.test(SETTINGS.streamId)) {
      throw new Error('Set the YouTube channel ID and reusable stream ID in SETTINGS first.')
    }
  }

  function listAll_(method, part, parameters) {
    const items = []
    let pageToken
    const seen = new Set()
    do {
      const response = method(part, { ...parameters, maxResults: 50, ...(pageToken ? { pageToken } : {}) })
      if (!Array.isArray(response.items)) throw new Error('YouTube returned an invalid list.')
      items.push(...response.items)
      pageToken = response.nextPageToken
      if (pageToken && seen.has(pageToken)) throw new Error('YouTube returned a repeated page token.')
      if (pageToken) seen.add(pageToken)
    } while (pageToken)
    return items
  }

  function checkAccount_() {
    assertSettings_()
    const channels = listAll_((part, options) => YouTube.Channels.list(part, options), 'snippet', { mine: true })
    if (channels.length !== 1 || channels[0].id !== SETTINGS.channelId) {
      throw new Error('The authorized YouTube channel does not match SETTINGS.channelId.')
    }
    const streams = listAll_((part, options) => YouTube.LiveStreams.list(part, options),
      'snippet,contentDetails,status', { mine: true })
    const stream = streams.find(item => item.id === SETTINGS.streamId && item.contentDetails?.isReusable)
    if (!stream) throw new Error('The configured reusable stream was not found on this channel.')
    return stream
  }

  function listWeeklySetupOptions() {
    const channels = listAll_((part, options) => YouTube.Channels.list(part, options), 'snippet', { mine: true })
    const streams = listAll_((part, options) => YouTube.LiveStreams.list(part, options),
      'snippet,contentDetails', { mine: true })
    for (const channel of channels) Logger.log(`Channel: ${channel.snippet.title} — ${channel.id}`)
    for (const stream of streams.filter(item => item.contentDetails?.isReusable)) {
      Logger.log(`Reusable stream: ${stream.snippet.title} — ${stream.id}`)
    }
  }

  function configureWeeklyServices() {
    const stream = checkAccount_()
    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet()
    const sheet = spreadsheet.getActiveSheet()
    const setup = {
      spreadsheetId: spreadsheet.getId(), sheetId: sheet.getSheetId(),
      timezone: spreadsheet.getSpreadsheetTimeZone(), channelId: SETTINGS.channelId, streamId: SETTINGS.streamId,
      yearTabs: true
    }
    const lock = LockService.getScriptLock()
    if (!lock.tryLock(1000)) throw new Error('Another weekly sync is running.')
    try {
      const properties = PropertiesService.getScriptProperties()
      const raw = properties.getProperty(SETUP_KEY)
      const previous = raw && JSON.parse(raw)
      if (previous && ['spreadsheetId', 'sheetId', 'timezone', 'channelId', 'streamId']
        .some(key => previous[key] !== setup[key])) {
        throw new Error('This project is already configured for a different sheet, timezone, channel or stream. Use a separate script project.')
      }
      if (!previous?.yearTabs && (properties.getProperty(TRIGGER_KEY) ||
          ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === 'syncWeeklyServices'))) {
        throw new Error('Stop the existing weekly sync trigger before enabling year tabs. Preview again before reinstalling it.')
      }
      readRows_(sheet, setup.timezone)
      properties.setProperty(SETUP_KEY, JSON.stringify(setup))
    } finally { lock.releaseLock() }
    SpreadsheetApp.getUi().alert(`Configured "${sheet.getName()}" and year tabs in ${setup.timezone} with reusable stream "${stream.snippet.title}". Run previewWeeklyServices next.`)
  }

  function installWeeklySync() {
    const setup = loadSetup_()
    if (!setup.yearTabs) throw new Error('Run configureWeeklyServices and preview the year tabs before installing the trigger.')
    const ui = SpreadsheetApp.getUi()
    const answer = ui.alert('Enable automatic scheduling?',
      `Every 15 minutes this script can create and update broadcasts on ${setup.channelId}. New broadcasts use auto-start, auto-stop and the same reusable stream. It cannot disable live chat. Review the preview first.`,
      ui.ButtonSet.YES_NO)
    if (answer !== ui.Button.YES) return
    const lock = LockService.getScriptLock()
    if (!lock.tryLock(1000)) throw new Error('Another weekly sync is running.')
    try {
      loadSetup_()
      checkAccount_()
      const properties = PropertiesService.getScriptProperties()
      if (properties.getProperty(TRIGGER_KEY) ||
          ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === 'syncWeeklyServices')) {
        throw new Error('A weekly sync trigger is already registered. Stop it before installing another.')
      }
      const trigger = ScriptApp.newTrigger('syncWeeklyServices').timeBased().everyMinutes(15).create()
      properties.setProperty(TRIGGER_KEY, trigger.getUniqueId())
    } finally { lock.releaseLock() }
    ui.alert('Automatic sync enabled. Check Apps Script executions and trigger failure notifications.')
  }

  function stopWeeklySync() {
    const lock = LockService.getScriptLock()
    if (!lock.tryLock(1000)) throw new Error('Another weekly sync is running.')
    try {
      const properties = PropertiesService.getScriptProperties()
      const id = properties.getProperty(TRIGGER_KEY)
      const trigger = ScriptApp.getProjectTriggers().find(item => item.getUniqueId() === id)
      if (!trigger) throw new Error('The registered trigger is not visible to this account. Its creator must remove it.')
      ScriptApp.deleteTrigger(trigger)
      properties.deleteProperty(TRIGGER_KEY)
    } finally { lock.releaseLock() }
    SpreadsheetApp.getUi().alert('Automatic sync stopped. Existing broadcasts were not changed.')
  }

  function loadSetup_() {
    assertSettings_()
    const raw = PropertiesService.getScriptProperties().getProperty(SETUP_KEY)
    if (!raw) throw new Error('Run configureWeeklyServices from the intended sheet first.')
    const setup = JSON.parse(raw)
    if (setup.channelId !== SETTINGS.channelId || setup.streamId !== SETTINGS.streamId) {
      throw new Error('Channel or stream settings changed. Stop and review the existing automation.')
    }
    return setup
  }

  function sheetsFor_(setup, properties, now) {
    const spreadsheet = SpreadsheetApp.openById(setup.spreadsheetId)
    if (spreadsheet.getSpreadsheetTimeZone() !== setup.timezone) {
      throw new Error('The spreadsheet time zone changed. Stop and review scheduled services.')
    }
    const sheets = spreadsheet.getSheets()
    const managedIds = new Set([setup.sheetId])
    for (const key of Object.keys(properties.getProperties())) {
      if (!key.startsWith(RECORD_PREFIX)) continue
      const match = /^weekly\/service\/(\d+)\//.exec(key)
      if (!match) throw new Error(`Invalid saved service record: ${key}`)
      managedIds.add(Number(match[1]))
    }
    for (const id of managedIds) {
      if (!sheets.some(sheet => sheet.getSheetId() === id)) {
        throw new Error(`A configured or managed timetable tab (${id}) no longer exists. Review it before continuing.`)
      }
    }
    const currentYear = Number(Utilities.formatDate(new Date(now), setup.timezone, 'yyyy'))
    if (!setup.yearTabs) Logger.log('Year-tab support is not enabled. Stop the trigger, run configureWeeklyServices on the original tab and preview before reinstalling it.')
    return sheets.filter(sheet => managedIds.has(sheet.getSheetId()) ||
      (setup.yearTabs && /^\d{4}$/.test(sheet.getName()) && Number(sheet.getName()) >= currentYear))
  }

  function localTime_(dateText, timeText, timezone) {
    const date = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(dateText.trim())
    const clock = /^(\d{1,2}):(\d{2})\s*(am|pm)?$/i.exec(timeText.trim())
    if (!date || !clock) throw new Error(`Invalid date or time: "${dateText}" "${timeText}". Use DD/MM/YYYY and HH:mm or h:mm am/pm.`)
    const day = Number(date[1])
    const month = Number(date[2])
    const year = date[3].length === 2 ? 2000 + Number(date[3]) : Number(date[3])
    let hour = Number(clock[1])
    const minute = Number(clock[2])
    if (clock[3]) {
      if (hour < 1 || hour > 12) throw new Error(`Invalid time: ${timeText}`)
      hour = hour % 12 + (clock[3].toLowerCase() === 'pm' ? 12 : 0)
    }
    if (year < 2000 || hour > 23 || minute > 59) throw new Error(`Invalid date or time: ${dateText} ${timeText}`)
    const base = Date.UTC(year, month - 1, day, hour, minute)
    const valid = new Date(base)
    if (valid.getUTCFullYear() !== year || valid.getUTCMonth() !== month - 1 || valid.getUTCDate() !== day) {
      throw new Error(`Invalid date: ${dateText}`)
    }
    const expected = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
    const offsets = new Set()
    for (let h = -48; h <= 48; h += 6) {
      const offset = Utilities.formatDate(new Date(base + h * 3600000), timezone, 'Z')
      if (!/^[+-]\d{4}$/.test(offset)) throw new Error(`Invalid spreadsheet time zone: ${timezone}`)
      offsets.add((offset[0] === '-' ? -1 : 1) * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(3, 5))))
    }
    const matches = [...offsets].map(offset => base - offset * 60000)
      .filter(value => Utilities.formatDate(new Date(value), timezone, 'yyyy-MM-dd HH:mm') === expected)
    if (matches.length !== 1) throw new Error(`${dateText} ${timeText} is ambiguous or nonexistent in ${timezone}.`)
    return new Date(matches[0]).toISOString()
  }

  function description_(template, speaker, hymns) {
    const value = template.replace(/\r\n?/g, '\n').replace(/^YouTube Description Template[ \t]*\n/i, '')
    if (!/^Speaker:.*$/m.test(value) || !/^Hymns:.*$/m.test(value)) {
      throw new Error('The description template must have separate Speaker: and Hymns: lines.')
    }
    const description = value.replace(/^Speaker:.*$/m, () => `Speaker: ${speaker}`)
      .replace(/^Hymns:.*$/m, () => hymns ? `Hymns: ${hymns}` : 'Hymns:')
      .trim()
    if (description.length > 5000) throw new Error('A generated description exceeds YouTube’s 5,000-character limit.')
    return description
  }

  function readRows_(sheet, timezone) {
    const rows = sheet.getDataRange().getDisplayValues()
    const headers = ['date', 'time', 'hymn(s)', 'sermon title', 'speaker']
    const matches = rows.map((row, i) => ({
      i, columns: headers.map(name => row.findIndex(value => value.trim().toLowerCase() === name))
    })).filter(item => item.columns.every(index => index >= 0))
    if (matches.length !== 1) throw new Error(`Tab "${sheet.getName()}" must have exactly one header row with Date, Time, Hymn(s), Sermon Title and Speaker.`)
    const template = sheet.getRange(SETTINGS.templateCell).getDisplayValue()
    description_(template, 'Example', '')
    const { i, columns } = matches[0]
    const result = []
    const starts = new Set()
    for (const [offset, row] of rows.slice(i + 1).entries()) {
      const [date, time, hymns, title, speaker] = columns.map(column => (row[column] || '').trim())
      if (!date && !time && !hymns && !title && !speaker) continue
      let start
      try {
        start = localTime_(date, time, timezone)
      } catch (error) {
        throw new Error(`Tab "${sheet.getName()}", row ${i + offset + 2}: ${error.message}`)
      }
      if (starts.has(start)) throw new Error(`More than one timetable row in "${sheet.getName()}" has start time ${start}.`)
      starts.add(start)
      if (title && (title.length > 100 || /[<>]/.test(title))) throw new Error(`Invalid sermon title in tab "${sheet.getName()}", row ${i + offset + 2}.`)
      result.push({
        sheetId: sheet.getSheetId(), sheetName: sheet.getName(), row: i + offset + 2, start, title, speaker, hymns,
        description: title && speaker ? description_(template, speaker, hymns) : ''
      })
    }
    return result
  }

  function recordKey_(sheetId, start) {
    return `${RECORD_PREFIX}${sheetId}/${start}`
  }

  function snapshot_(broadcast) {
    const data = JSON.stringify({
      id: broadcast.id, title: broadcast.snippet.title, description: broadcast.snippet.description || '',
      start: new Date(broadcast.snippet.scheduledStartTime).toISOString(),
      privacy: broadcast.status.privacyStatus, stream: broadcast.contentDetails?.boundStreamId || ''
    })
    return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, data, Utilities.Charset.UTF_8)
      .map(byte => ((byte + 256) % 256).toString(16).padStart(2, '0')).join('')
  }

  function currentBroadcast_(id) {
    const response = YouTube.LiveBroadcasts.list('snippet,status,contentDetails', { id })
    if (!Array.isArray(response.items) || response.items.length !== 1) throw new Error(`Broadcast ${id} is missing; review it before continuing.`)
    const broadcast = response.items[0]
    if (broadcast.id !== id || broadcast.snippet?.channelId !== SETTINGS.channelId ||
        !broadcast.snippet?.scheduledStartTime || !broadcast.status?.lifeCycleStatus ||
        !['public', 'private', 'unlisted'].includes(broadcast.status.privacyStatus)) {
      throw new Error(`Cannot safely inspect broadcast ${id}.`)
    }
    return broadcast
  }

  function prepareWeeklyPlan_(setup, sheets, properties, now) {
    const rows = sheets.flatMap(sheet => readRows_(sheet, setup.timezone))
    const starts = new Map()
    for (const row of rows) {
      const previous = starts.get(row.start)
      if (previous) throw new Error(`Rows in "${previous.sheetName}" and "${row.sheetName}" share start time ${row.start}. Review them before continuing.`)
      starts.set(row.start, row)
    }
    const broadcasts = listAll_((part, options) => YouTube.LiveBroadcasts.list(part, options),
      'snippet,status,contentDetails', { mine: true })
    const byId = new Map(broadcasts.map(item => [item.id, item]))
    const byStart = new Map()
    for (const broadcast of broadcasts) {
      const time = Date.parse(broadcast.snippet?.scheduledStartTime)
      if (!Number.isFinite(time) || broadcast.snippet?.channelId !== SETTINGS.channelId) continue
      const key = new Date(time).toISOString()
      if (!byStart.has(key)) byStart.set(key, [])
      byStart.get(key).push(broadcast)
    }
    const records = new Map()
    const savedIds = new Set()
    for (const [key, value] of Object.entries(properties.getProperties())) {
      if (!key.startsWith(RECORD_PREFIX)) continue
      const record = JSON.parse(value)
      if (record.pending) throw new Error(`Uncertain ${record.pending} for ${key}. Verify YouTube and run resolvePendingWeeklyService before retrying.`)
      const match = /^weekly\/service\/(\d+)\//.exec(key)
      if (!match || !/^[A-Za-z0-9_-]+$/.test(record.id || '') || !/^[a-f0-9]{64}$/.test(record.snapshot || '') ||
          !record.start || key !== recordKey_(Number(match[1]), record.start) || savedIds.has(record.id)) {
        throw new Error(`Invalid saved service record: ${key}`)
      }
      savedIds.add(record.id)
      records.set(key, record)
    }
    const rowKeys = new Set(rows.map(row => recordKey_(row.sheetId, row.start)))
    for (const [key, record] of records) {
      const broadcast = byId.get(record.id)
      if (!broadcast) throw new Error(`Managed broadcast ${record.id} is missing. Review it before continuing.`)
      if (['created', 'ready'].includes(broadcast.status?.lifeCycleStatus) && !rowKeys.has(key)) {
        throw new Error(`The sheet row for managed broadcast ${record.id} was removed or its start time changed. Review it before continuing.`)
      }
    }
    const plan = []
    const latest = new Date(now)
    latest.setUTCFullYear(latest.getUTCFullYear() + 3)
    const claimed = new Set([...records.values()].map(record => record.id))
    for (const row of rows) {
      const key = recordKey_(row.sheetId, row.start)
      const record = records.get(key)
      let broadcast = record ? byId.get(record.id) : null
      if (record) {
        const lifecycle = broadcast.status?.lifeCycleStatus
        if (['live', 'liveStarting', 'complete'].includes(lifecycle)) continue
        if (!['created', 'ready'].includes(lifecycle)) {
          throw new Error(`Managed broadcast ${record.id} is in the ${lifecycle || 'unknown'} state. Review it before continuing.`)
        }
        if (!row.title || !row.speaker) throw new Error(`Tab "${row.sheetName}", row ${row.row} became incomplete. Managed broadcast ${record.id} was left unchanged.`)
        broadcast = currentBroadcast_(record.id)
        if (Date.parse(broadcast.snippet.scheduledStartTime) !== Date.parse(row.start) || snapshot_(broadcast) !== record.snapshot) {
          throw new Error(`Managed broadcast ${record.id} changed outside this automation. Review it before continuing.`)
        }
      } else {
        if (!row.title || !row.speaker || Date.parse(row.start) <= now) continue
        if (Date.parse(row.start) > latest.getTime()) {
          Logger.log(`Row ${row.row} is more than three years away; it will be considered later.`)
          continue
        }
        const candidates = byStart.get(row.start) || []
        if (candidates.length) {
          if (candidates.length !== 1 || candidates[0].snippet?.title !== row.title ||
              !['created', 'ready'].includes(candidates[0].status?.lifeCycleStatus) || claimed.has(candidates[0].id)) {
            throw new Error(`Cannot safely match row ${row.row} to an existing broadcast at ${row.start}.`)
          }
          broadcast = currentBroadcast_(candidates[0].id)
          if (broadcast.snippet.title !== row.title || Date.parse(broadcast.snippet.scheduledStartTime) !== Date.parse(row.start) ||
              !['created', 'ready'].includes(broadcast.status.lifeCycleStatus)) {
            throw new Error(`The matching broadcast for row ${row.row} changed. Review it before continuing.`)
          }
          claimed.add(broadcast.id)
        }
      }
      if (broadcast?.contentDetails?.boundStreamId && broadcast.contentDetails.boundStreamId !== SETTINGS.streamId) {
        throw new Error(`Broadcast ${broadcast.id} is bound to another stream. Review it before continuing.`)
      }
      plan.push({ key, row, record, broadcast, action: record ? 'check' : broadcast ? 'adopt' : 'create' })
    }
    plan.sort((a, b) => a.row.start.localeCompare(b.row.start))
    return plan.map((item, index) => {
      const privacy = index === 0 ? 'public' : 'unlisted'
      const change = item.broadcast && (item.broadcast.snippet.title !== item.row.title ||
        (item.broadcast.snippet.description || '') !== item.row.description || item.broadcast.status.privacyStatus !== privacy)
      const action = change ? item.action === 'adopt' ? 'adopt and update' : 'update' : item.action
      return { ...item, action, privacy }
    })
  }

  function saveRecord_(properties, item, record) {
    properties.setProperty(item.key, JSON.stringify(record))
  }

  function assertStreamAvailable_(row) {
    const response = YouTube.LiveStreams.list('status', { id: SETTINGS.streamId })
    if (!Array.isArray(response.items) || response.items.length !== 1 ||
        response.items[0].id !== SETTINGS.streamId ||
        !['inactive', 'ready'].includes(response.items[0].status?.streamStatus)) {
      throw new Error(`The reusable stream is active or unavailable; cannot safely bind row ${row} now.`)
    }
  }

  function applyWeeklyItem_(properties, item) {
    let record = item.record
    let broadcast = item.broadcast
    if (!broadcast || !broadcast.contentDetails?.boundStreamId) assertStreamAvailable_(item.row.row)
    if (!record && broadcast) {
      record = { id: broadcast.id, start: item.row.start, title: item.row.title, snapshot: snapshot_(broadcast) }
      saveRecord_(properties, item, record)
    }
    if (!record) {
      const current = listAll_((part, options) => YouTube.LiveBroadcasts.list(part, options), 'snippet,status', { mine: true })
      if (current.some(candidate => Date.parse(candidate.snippet?.scheduledStartTime) === Date.parse(item.row.start))) {
        throw new Error(`A broadcast appeared at ${item.row.start}. Review a fresh preview before continuing.`)
      }
      record = { start: item.row.start, title: item.row.title, pending: 'create' }
      saveRecord_(properties, item, record)
      const created = YouTube.LiveBroadcasts.insert({
        snippet: { title: item.row.title, description: item.row.description, scheduledStartTime: item.row.start, categoryId: SETTINGS.categoryId },
        status: { privacyStatus: 'unlisted', selfDeclaredMadeForKids: SETTINGS.madeForKids },
        contentDetails: { enableAutoStart: true, enableAutoStop: true, monitorStream: { enableMonitorStream: false } }
      }, 'snippet,status,contentDetails')
      if (!created.id) throw new Error(`Creation outcome is uncertain for ${item.key}.`)
      record.id = created.id
      saveRecord_(properties, item, record)
      broadcast = currentBroadcast_(created.id)
      if (broadcast.snippet.title !== item.row.title || Date.parse(broadcast.snippet.scheduledStartTime) !== Date.parse(item.row.start) ||
          broadcast.status.privacyStatus !== 'unlisted' || broadcast.contentDetails?.enableAutoStart !== true ||
          broadcast.contentDetails?.enableAutoStop !== true) {
        throw new Error(`Could not verify the newly created broadcast for ${item.key}.`)
      }
      record.snapshot = snapshot_(broadcast)
      delete record.pending
      saveRecord_(properties, item, record)
    }
    broadcast = currentBroadcast_(record.id)
    if (!['created', 'ready'].includes(broadcast.status.lifeCycleStatus) || snapshot_(broadcast) !== record.snapshot) {
      throw new Error(`Broadcast ${record.id} changed during sync; review it before continuing.`)
    }
    if (!broadcast.contentDetails?.boundStreamId) {
      assertStreamAvailable_(item.row.row)
      record.pending = 'bind'
      saveRecord_(properties, item, record)
      YouTube.LiveBroadcasts.bind(record.id, 'id,contentDetails', { streamId: SETTINGS.streamId })
      broadcast = currentBroadcast_(record.id)
      if (broadcast.contentDetails?.boundStreamId !== SETTINGS.streamId) throw new Error(`Could not verify the stream binding for ${record.id}.`)
      record.snapshot = snapshot_(broadcast)
      delete record.pending
      saveRecord_(properties, item, record)
    }
    if (broadcast.snippet.title !== item.row.title || (broadcast.snippet.description || '') !== item.row.description ||
        broadcast.status.privacyStatus !== item.privacy) {
      record.pending = 'update'
      saveRecord_(properties, item, record)
      YouTube.LiveBroadcasts.update({
        id: record.id,
        snippet: { title: item.row.title, description: item.row.description, scheduledStartTime: item.row.start },
        status: { privacyStatus: item.privacy }
      }, 'snippet,status')
      broadcast = currentBroadcast_(record.id)
      if (broadcast.snippet.title !== item.row.title || broadcast.snippet.description !== item.row.description ||
          broadcast.status.privacyStatus !== item.privacy) throw new Error(`Could not verify the update for ${record.id}.`)
      record.title = item.row.title
      record.snapshot = snapshot_(broadcast)
      delete record.pending
      saveRecord_(properties, item, record)
    }
  }

  function withWeeklyPlan_(apply) {
    const lock = LockService.getScriptLock()
    if (!lock.tryLock(1000)) throw new Error('Another weekly sync is running. Try again later.')
    try {
      const setup = loadSetup_()
      checkAccount_()
      const properties = PropertiesService.getScriptProperties()
      const now = Date.now()
      const sheets = sheetsFor_(setup, properties, now)
      const plan = prepareWeeklyPlan_(setup, sheets, properties, now)
      for (const item of plan) {
        const current = item.broadcast?.status?.privacyStatus || 'new'
        const stream = item.broadcast?.contentDetails?.boundStreamId ? 'already bound' : 'bind reusable stream'
        Logger.log(`${item.action.toUpperCase()} ${item.row.start} ${item.row.title} (tab "${item.row.sheetName}", row ${item.row.row})\nVisibility: ${current} → ${item.privacy}; ${stream}\nDescription:\n${item.row.description}`)
      }
      Logger.log(`Checked timetable tabs: ${sheets.map(sheet => sheet.getName()).join(', ')}`)
      if (apply) {
        for (const item of plan) applyWeeklyItem_(properties, item)
      }
      return plan.length
    } finally { lock.releaseLock() }
  }

  function previewWeeklyServices() {
    const count = withWeeklyPlan_(false)
    SpreadsheetApp.getUi().alert(`Previewed ${count} upcoming services. Open the execution log to review each action; no broadcasts were changed.`)
  }

  function syncWeeklyServices() {
    const count = withWeeklyPlan_(true)
    Logger.log(`Weekly sync finished: ${count} upcoming services checked.`)
  }

  function resolvePendingWeeklyService() {
    const ui = SpreadsheetApp.getUi()
    const response = ui.prompt('Resolve uncertain operation',
      'After checking YouTube, enter the complete weekly/service/... key from the error log.', ui.ButtonSet.OK_CANCEL)
    if (response.getSelectedButton() !== ui.Button.OK) return
    const key = response.getResponseText().trim()
    const properties = PropertiesService.getScriptProperties()
    const raw = key.startsWith(RECORD_PREFIX) && properties.getProperty(key)
    const record = raw && JSON.parse(raw)
    if (!record?.pending) throw new Error('No uncertain operation was found for that key.')
    const answer = ui.prompt('Verify the broadcast',
      `Operation: ${record.pending}; start: ${record.start}; title: ${record.title}. Enter its YouTube video ID after verifying it, or type NOT CREATED only if you independently verified no broadcast was created.`,
      ui.ButtonSet.OK_CANCEL)
    if (answer.getSelectedButton() !== ui.Button.OK) return
    const id = answer.getResponseText().trim()
    const lock = LockService.getScriptLock()
    if (!lock.tryLock(1000)) throw new Error('Another weekly sync is running.')
    try {
      loadSetup_()
      checkAccount_()
      if (properties.getProperty(key) !== raw) throw new Error('The saved record changed. Start recovery again.')
      if (id === 'NOT CREATED') {
        if (record.pending !== 'create' || record.id) throw new Error('A known broadcast cannot be marked not created.')
        const all = listAll_((part, options) => YouTube.LiveBroadcasts.list(part, options), 'snippet,status', { mine: true })
        if (all.some(item => Date.parse(item.snippet?.scheduledStartTime) === Date.parse(record.start))) {
          throw new Error('A broadcast exists at that time. Verify it and provide its ID instead.')
        }
        properties.deleteProperty(key)
      } else {
        if (record.id && id !== record.id) throw new Error('The video ID does not match the saved record.')
        const broadcast = currentBroadcast_(id)
        if (Date.parse(broadcast.snippet.scheduledStartTime) !== Date.parse(record.start) ||
            (record.pending === 'create' && broadcast.snippet.title !== record.title)) {
          throw new Error('That broadcast does not match the uncertain operation.')
        }
        record.id = id
        record.snapshot = snapshot_(broadcast)
        delete record.pending
        properties.setProperty(key, JSON.stringify(record))
      }
    } finally { lock.releaseLock() }
    ui.alert('Record updated. Run a fresh preview before the next sync.')
  }

  return {
    listWeeklySetupOptions, configureWeeklyServices, previewWeeklyServices,
    installWeeklySync, stopWeeklySync, syncWeeklyServices, resolvePendingWeeklyService
  }
})()

function listWeeklySetupOptions() { return WeeklyServiceSync.listWeeklySetupOptions() }
function configureWeeklyServices() { return WeeklyServiceSync.configureWeeklyServices() }
function previewWeeklyServices() { return WeeklyServiceSync.previewWeeklyServices() }
function installWeeklySync() { return WeeklyServiceSync.installWeeklySync() }
function stopWeeklySync() { return WeeklyServiceSync.stopWeeklySync() }
function syncWeeklyServices() { return WeeklyServiceSync.syncWeeklyServices() }
function resolvePendingWeeklyService() { return WeeklyServiceSync.resolvePendingWeeklyService() }
