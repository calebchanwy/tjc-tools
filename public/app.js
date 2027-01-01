import { parseCSV } from './csv.mjs'
import { createActivity } from './activity.mjs'

const $ = id => document.getElementById(id)
const csrf = document.querySelector('meta[name="tjc-token"]').content
let preparedEvent = null
let preferredStream = ''
let lastAccount = ''
let lastJobError = ''
let authPending = false
let managementBusy = false
let editingBroadcast = null
let deletingBroadcasts = []
let listedBroadcasts = []
const selectedBroadcasts = new Set()
let connected = false
let signInInProgress = false
let formRevision = 0
let previewUrls = []
let defaultPreviewUrl
let editingSession = null
let pdfCandidates = []
const sessionOptions = new WeakMap()
const sessionImages = new WeakMap()
let activityVisible = false
let activityScheduling = false

function renderActivity(visible = activityVisible, scheduling = activityScheduling) {
  activityVisible = visible
  activityScheduling = scheduling
  const activeDialog = document.querySelector('dialog[open] .dialog-activity')
  document.querySelectorAll('.activity-indicator').forEach(indicator => {
    const active = indicator === (activeDialog ?? $('activity-indicator'))
    indicator.hidden = !visible || !active
    const text = scheduling ? 'Scheduling broadcasts…' : 'Working… Please wait.'
    if (indicator.querySelector('.activity-text').textContent !== text) indicator.querySelector('.activity-text').textContent = text
  })
}
const activity = createActivity(renderActivity)
document.querySelectorAll('dialog').forEach(dialog => dialog.addEventListener('close', () => renderActivity()))

function showView() {
  const view = ['scheduler', 'broadcasts', 'settings'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'overview'
  $('tool-home').hidden = view !== 'overview'
  $('scheduler-tool').hidden = view === 'overview'
  $('connection').hidden = view !== 'settings'
  $('connection-reminder').hidden = connected || !['scheduler', 'broadcasts'].includes(view)
  for (const id of ['event', 'session-section', 'review-section']) $(id).hidden = view !== 'scheduler'
  $('broadcast-section').hidden = view !== 'broadcasts'
  const headings = {
    scheduler: ['YouTube live', 'Scheduler', 'Bring your sessions together and get ready to go live.'],
    broadcasts: ['YouTube live', 'Manage broadcasts', 'Review and manage broadcasts on your channel.'],
    settings: ['Your workspace', 'Settings', 'Manage connections for your tools.']
  }
  if (headings[view]) {
    const [label, title, description] = headings[view]
    $('workspace-label').textContent = label
    $('workspace-title').textContent = title
    $('workspace-description').textContent = description
  }
  document.querySelectorAll('[data-view]').forEach(link => {
    if (link.dataset.view === view) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  })
}
window.addEventListener('hashchange', showView)
showView()

async function api(path, data) {
  const request = async () => {
    const response = await fetch(path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { 'x-tjc-token': csrf, ...(data === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(data === undefined ? {} : { body: JSON.stringify(data) })
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status}).`)
    if (path === '/api/run') activity.setScheduling(true)
    return result
  }
  return activity.run(request)
}

function message(value) {
  $('message').textContent = value
  $('message-wrap').hidden = !value
}
$('dismiss-message').addEventListener('click', () => message(''))

function invalidate() {
  formRevision++
  preparedEvent = null
  $('plan').hidden = true
  for (const url of previewUrls) URL.revokeObjectURL(url)
  previewUrls = []
}

function clearBroadcasts() {
  editingBroadcast = null
  $('broadcast-editor').hidden = true
  $('broadcast-list').replaceChildren()
  listedBroadcasts = []
  selectedBroadcasts.clear()
  updateBroadcastSelection()
  $('broadcast-count').textContent = lastAccount ? 'Load broadcasts to see your channel.' : 'Connect a channel in Settings, then load its broadcasts.'
}

function updateBroadcastSelection() {
  const count = selectedBroadcasts.size
  const all = $('select-all-broadcasts')
  all.disabled = !listedBroadcasts.length
  all.checked = count > 0 && count === listedBroadcasts.length
  all.indeterminate = count > 0 && count < listedBroadcasts.length
  $('broadcast-selection-count').textContent = `${count} selected`
  $('delete-selected').disabled = count === 0 || managementBusy
}

$('select-all-broadcasts').addEventListener('change', event => {
  selectedBroadcasts.clear()
  if (event.target.checked) listedBroadcasts.forEach(broadcast => selectedBroadcasts.add(broadcast.id))
  $('broadcast-list').querySelectorAll('input[type="checkbox"]').forEach(checkbox => { checkbox.checked = event.target.checked })
  updateBroadcastSelection()
})
$('delete-selected').addEventListener('click', () => {
  openDeleteDialog(listedBroadcasts.filter(broadcast => selectedBroadcasts.has(broadcast.id)))
})

function utcInput(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return ''
  return new Date(value).toISOString().slice(0, 19)
}

function fromUtcInput(value, original) {
  if (value === utcInput(original) || value === utcInput(original).replace(/:00$/, '')) return original
  if (!value) return ''
  const date = new Date(`${value}Z`)
  if (!Number.isFinite(date.getTime())) throw new Error('Enter a valid UTC date and time.')
  return date.toISOString()
}

function formatUtc(value) {
  return utcInput(value) && Date.parse(value) !== 0 ? `${utcInput(value).replace('T', ' ')} UTC` : 'Not scheduled'
}

function renderBroadcasts(broadcasts) {
  listedBroadcasts = broadcasts
  selectedBroadcasts.clear()
  const cards = broadcasts.map(broadcast => {
    const card = document.createElement('article')
    card.className = 'broadcast-card'
    const info = document.createElement('div')
    info.className = 'broadcast-info'
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.setAttribute('aria-label', `Select ${broadcast.title}, ID ${broadcast.id}`)
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selectedBroadcasts.add(broadcast.id)
      else selectedBroadcasts.delete(broadcast.id)
      updateBroadcastSelection()
    })
    const copy = document.createElement('div')
    const heading = document.createElement('h3')
    heading.textContent = broadcast.title
    const details = document.createElement('p')
    details.textContent = `${formatUtc(broadcast.start)} · ${broadcast.lifecycle} · ${broadcast.privacy || 'visibility unavailable'} · ID: ${broadcast.id}`
    copy.append(heading, details)
    info.append(checkbox, copy)
    const actions = document.createElement('div')
    actions.className = 'broadcast-actions'
    const edit = document.createElement('button')
    edit.type = 'button'
    edit.className = 'secondary'
    edit.textContent = 'Edit'
    edit.setAttribute('aria-label', `Edit ${broadcast.title}`)
    edit.disabled = !utcInput(broadcast.start) || !['public', 'private', 'unlisted'].includes(broadcast.privacy)
    edit.addEventListener('click', () => editBroadcast(broadcast))
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'secondary'
    remove.textContent = 'Delete'
    remove.setAttribute('aria-label', `Delete ${broadcast.title}`)
    remove.addEventListener('click', () => openDeleteDialog([broadcast]))
    actions.append(edit, remove)
    card.append(info, actions)
    return card
  })
  $('broadcast-list').replaceChildren(...cards)
  updateBroadcastSelection()
  $('broadcast-count').textContent = broadcasts.length
    ? `${broadcasts.length} broadcast${broadcasts.length === 1 ? '' : 's'} on your channel.`
    : 'No broadcasts found on this channel.'
}

function openDeleteDialog(broadcasts) {
  if (!broadcasts.length || managementBusy) return
  deletingBroadcasts = broadcasts
  const count = broadcasts.length
  $('delete-title').textContent = `Delete ${count} broadcast${count === 1 ? '' : 's'}`
  $('delete-description').textContent = 'Review the broadcasts selected for permanent deletion:'
  $('confirm-delete').textContent = `Delete ${count} broadcast${count === 1 ? '' : 's'}`
  $('delete-broadcasts').replaceChildren(...broadcasts.map(broadcast => {
    const item = document.createElement('li')
    item.textContent = `${broadcast.title} · ${formatUtc(broadcast.start)} · ${broadcast.lifecycle} · ID: ${broadcast.id}`
    return item
  }))
  $('delete-confirmation').value = ''
  $('delete-error').hidden = true
  $('delete-dialog').showModal()
  renderActivity()
  $('delete-confirmation').focus()
}

async function loadBroadcasts() {
  const result = await api('/api/broadcasts/list', {})
  renderBroadcasts(result.broadcasts)
}

function editBroadcast(broadcast) {
  editingBroadcast = broadcast
  $('editor-heading').textContent = broadcast.title
  $('edit-title').value = broadcast.title
  $('edit-description').value = broadcast.description
  $('edit-privacy').value = broadcast.privacy
  $('edit-start').value = utcInput(broadcast.start)
  $('edit-end').value = utcInput(broadcast.end)
  const canSchedule = ['created', 'ready'].includes(broadcast.lifecycle) && Date.parse(broadcast.start) !== 0
  $('edit-start').disabled = !canSchedule
  $('edit-end').disabled = !canSchedule
  $('broadcast-editor').hidden = false
  $('broadcast-editor').scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  $('edit-title').focus()
}

$('refresh-broadcasts').addEventListener('click', async () => {
  managementBusy = true
  $('refresh-broadcasts').disabled = true
  try {
    message('')
    await loadBroadcasts()
    editingBroadcast = null
    $('broadcast-editor').hidden = true
  } catch (error) { message(error.message) } finally {
    managementBusy = false
    $('refresh-broadcasts').disabled = !lastAccount
  }
})

$('cancel-edit').addEventListener('click', () => {
  editingBroadcast = null
  $('broadcast-editor').hidden = true
})
$('broadcast-editor').addEventListener('submit', async event => {
  event.preventDefault()
  if (!editingBroadcast || managementBusy) return
  managementBusy = true
  const submit = event.currentTarget.querySelector('[type="submit"]')
  submit.disabled = true
  try {
    message('')
    const broadcast = editingBroadcast
    const data = {
      id: broadcast.id, revision: broadcast.revision,
      title: $('edit-title').value, description: $('edit-description').value, privacy: $('edit-privacy').value,
      start: fromUtcInput($('edit-start').value, broadcast.start), end: fromUtcInput($('edit-end').value, broadcast.end)
    }
    invalidate()
    await api('/api/broadcasts/update', data)
    editingBroadcast = null
    $('broadcast-editor').hidden = true
    try { await loadBroadcasts(); message('Broadcast updated.') } catch (error) {
      clearBroadcasts()
      message(`Broadcast updated, but the list could not be refreshed: ${error.message}`)
    }
  } catch (error) { message(`Could not save the broadcast. If the connection was interrupted, refresh before retrying. ${error.message}`) } finally {
    managementBusy = false
    submit.disabled = false
  }
})

$('cancel-delete').addEventListener('click', () => $('delete-dialog').close())
$('delete-dialog').addEventListener('cancel', event => { if (managementBusy) event.preventDefault() })
$('delete-dialog').addEventListener('close', () => { deletingBroadcasts = [] })
$('delete-form').addEventListener('submit', async event => {
  event.preventDefault()
  if (!deletingBroadcasts.length || managementBusy) return
  if ($('delete-confirmation').value !== 'DELETE') {
    $('delete-error').textContent = 'Type DELETE to confirm deletion.'
    $('delete-error').hidden = false
    return
  }
  managementBusy = true
  const submit = event.currentTarget.querySelector('[type="submit"]')
  submit.disabled = true
  $('cancel-delete').disabled = true
  const broadcasts = deletingBroadcasts
  let outcome
  try {
    message('')
    invalidate()
    const result = await api('/api/broadcasts/delete-bulk', {
      broadcasts: broadcasts.map(({ id, revision }) => ({ id, revision })),
      confirmation: $('delete-confirmation').value
    })
    const count = result.deleted.length
    if (result.stopped) {
      const stopped = broadcasts.find(broadcast => broadcast.id === result.stopped.id)
      const remaining = broadcasts.length - count - 1
      outcome = `${count} deletion${count === 1 ? '' : 's'} confirmed. Stopped at "${stopped.title}" (ID: ${stopped.id}): ${result.stopped.error}. ${remaining} remaining not attempted. Verify the stopped broadcast on YouTube before retrying.`
    } else {
      outcome = `${count} broadcast${count === 1 ? '' : 's'} deleted.`
    }
  } catch (error) {
    outcome = `Deletion outcome is uncertain: ${error.message}. Check YouTube before retrying.`
  } finally {
    $('delete-dialog').close()
    $('broadcast-editor').hidden = true
    editingBroadcast = null
    try { await loadBroadcasts() } catch (error) {
      clearBroadcasts()
      outcome += ` The broadcast list could not be refreshed: ${error.message}`
    }
    message(outcome)
    managementBusy = false
    updateBroadcastSelection()
    submit.disabled = false
    $('cancel-delete').disabled = false
  }
})

function input(type, label, value = '') {
  const element = document.createElement('input')
  element.type = type
  element.setAttribute('aria-label', label)
  element.value = value
  if (value && !element.value) throw new Error(`Invalid ${label.toLowerCase()}: ${value}.`)
  return element
}

function makeRow(session = {}) {
  const row = document.createElement('tr')
  if (session.overrides !== undefined && (!session.overrides || typeof session.overrides !== 'object' || Array.isArray(session.overrides))) {
    throw new Error('Invalid session settings in event file.')
  }
  sessionOptions.set(row, { ...(session.overrides ?? {}) })
  for (const [type, name] of [['text', 'topic'], ['datetime-local', 'start'], ['datetime-local', 'end'], ['text', 'speaker']]) {
    const cell = document.createElement('td')
    cell.dataset.label = name[0].toUpperCase() + name.slice(1)
    const field = input(type, name, session[name] ?? '')
    field.dataset.field = name
    if (name !== 'speaker') field.required = true
    cell.append(field)
    row.append(cell)
  }
  const cell = document.createElement('td')
  const actions = document.createElement('div')
  actions.className = 'session-actions'
  const options = document.createElement('button')
  options.type = 'button'
  options.className = 'secondary'
  options.dataset.action = 'options'
  options.addEventListener('click', () => openSessionOptions(row))
  actions.append(options)
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.className = 'secondary'
  remove.textContent = 'Remove'
  remove.addEventListener('click', () => { row.remove(); invalidate() })
  actions.append(remove)
  cell.append(actions)
  row.append(cell)
  updateOptionsLabel(row)
  return row
}

function updateOptionsLabel(row) {
  const count = Object.keys(sessionOptions.get(row)).length
  const button = row.querySelector('[data-action="options"]')
  button.textContent = count ? `Settings (${count})` : 'Settings'
  button.setAttribute('aria-label', `Session settings${count ? `, ${count} overrides` : ', using defaults'}`)
}

function openSessionOptions(row) {
  editingSession = row
  const options = sessionOptions.get(row)
  $('session-options-title').textContent = `Session settings: ${row.querySelector('[data-field="topic"]').value || 'Untitled'}`
  $('override-title-on').checked = Object.hasOwn(options, 'title')
  $('override-title').value = options.title ?? ''
  $('override-description-on').checked = Object.hasOwn(options, 'description')
  $('override-description').value = options.description ?? ''
  $('override-visibility').value = options.visibility ?? ''
  $('override-category').replaceChildren(new Option('Use default', ''), ...[...$('category').options].map(option => new Option(option.textContent, option.value)))
  $('override-category').value = options.category ?? ''
  $('override-audience').value = options.madeForKids === undefined ? '' : String(options.madeForKids)
  $('override-stream').replaceChildren(new Option('Use default', ''), ...[...$('stream').options].filter(option => option.value).map(option => {
    const copy = new Option(option.textContent, option.value)
    copy.disabled = option.disabled
    return copy
  }))
  if (options.streamId && ![...$('override-stream').options].some(option => option.value === options.streamId)) {
    $('override-stream').add(new Option(`${options.streamId} (not available)`, options.streamId))
  }
  $('override-stream').value = options.streamId ?? ''
  $('override-playlist-mode').value = options.playlist === undefined ? 'inherit' : options.playlist ? 'custom' : 'none'
  $('override-playlist').value = options.playlist ?? ''
  $('override-auto').value = options.autoStart === undefined ? '' : String(options.autoStart)
  $('override-defer').value = options.deferThumbnails === undefined ? '' : String(options.deferThumbnails)
  $('override-thumbnail-mode').value = options.thumbnailMode ?? 'inherit'
  $('override-thumbnail').value = ''
  $('override-thumbnail-name').textContent = sessionImages.get(row)?.name ?? 'Select a PNG or JPEG if using a different image.'
  $('session-options-error').hidden = true
  syncSessionOptions()
  $('session-dialog').showModal()
  renderActivity()
}

function syncSessionOptions() {
  $('override-title').disabled = !$('override-title-on').checked
  $('override-description').disabled = !$('override-description-on').checked
  $('override-playlist').disabled = $('override-playlist-mode').value !== 'custom'
  $('override-thumbnail').disabled = $('override-thumbnail-mode').value !== 'custom'
}
for (const id of ['override-title-on', 'override-description-on', 'override-playlist-mode', 'override-thumbnail-mode']) {
  $(id).addEventListener('change', syncSessionOptions)
}
$('cancel-session-options').addEventListener('click', () => $('session-dialog').close())
$('session-dialog').addEventListener('close', () => { editingSession = null })
$('session-options-form').addEventListener('submit', event => {
  event.preventDefault()
  try {
    if (!editingSession) throw new Error('Select a session first.')
    const result = {}
    if ($('override-title-on').checked) {
      if (!$('override-title').value.trim()) throw new Error('Enter a custom title or use the default.')
      result.title = $('override-title').value
    }
    if ($('override-description-on').checked) result.description = $('override-description').value
    for (const [id, key] of [['override-visibility', 'visibility'], ['override-category', 'category'], ['override-stream', 'streamId']]) {
      if ($(id).value) result[key] = $(id).value
    }
    for (const [id, key] of [['override-audience', 'madeForKids'], ['override-auto', 'autoStart'], ['override-defer', 'deferThumbnails']]) {
      if ($(id).value) result[key] = $(id).value === 'true'
    }
    if ($('override-playlist-mode').value === 'none') result.playlist = ''
    if ($('override-playlist-mode').value === 'custom') {
      if (!$('override-playlist').value.trim()) throw new Error('Enter a playlist URL or ID.')
      result.playlist = $('override-playlist').value
    }
    const mode = $('override-thumbnail-mode').value
    if (mode !== 'inherit') result.thumbnailMode = mode
    if (mode === 'custom') {
      const file = $('override-thumbnail').files[0] ?? sessionImages.get(editingSession)
      if (!file) throw new Error('Choose a custom thumbnail, or use the default thumbnail.')
      if (file.size > 10 * 1024 * 1024) throw new Error('Thumbnail must be at most 10 MiB.')
      sessionImages.set(editingSession, file)
    } else sessionImages.delete(editingSession)
    sessionOptions.set(editingSession, result)
    updateOptionsLabel(editingSession)
    invalidate()
    $('session-dialog').close()
  } catch (error) {
    $('session-options-error').textContent = error.message
    $('session-options-error').hidden = false
  }
})

function replaceRows(sessions) {
  if (!Array.isArray(sessions) || sessions.length > 200) throw new Error('Provide at most 200 sessions.')
  const rows = sessions.map(makeRow)
  $('sessions').replaceChildren(...rows)
  invalidate()
}

function eventValues() {
  return {
    name: $('name').value,
    description: $('description').value,
    timezone: $('timezone').value,
    streamId: $('stream').value,
    playlist: $('playlist').value,
    visibility: $('visibility').value,
    category: $('category').value,
    madeForKids: $('audience').value === 'yes',
    autoStart: $('autoStart').checked,
    deferThumbnails: $('defer').checked,
    confirmMissing: $('confirmMissing').checked,
    sessions: [...$('sessions').rows].map(row => ({
      ...Object.fromEntries([...row.querySelectorAll('input')].map(field => [field.dataset.field, field.value])),
      overrides: { ...sessionOptions.get(row) }
    }))
  }
}

async function fileData(file) {
  const url = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`))
    reader.readAsDataURL(file)
  })
  return url.slice(url.indexOf(',') + 1)
}

function setStreams(account) {
  const chosen = preferredStream || $('stream').value
  const options = [new Option('Choose a reusable stream', '')]
  for (const stream of account.streams) {
    const option = new Option(`${stream.title} (${stream.status ?? 'unknown'})`, stream.id)
    if (!['ready', 'inactive'].includes(stream.status)) option.disabled = true
    options.push(option)
  }
  $('stream').replaceChildren(...options)
  if (account.streams.some(stream => stream.id === chosen && ['ready', 'inactive'].includes(stream.status))) $('stream').value = chosen
  preferredStream = ''
}

async function poll() {
  try {
    const result = await api('/api/status')
    activity.setScheduling(result.job.status === 'running')
    connected = !!result.account
    if (connected || result.job.status === 'error') signInInProgress = false
    showView()
    const id = result.account?.channel.id ?? ''
    if (id !== lastAccount) {
      lastAccount = id
      clearBroadcasts()
      if (result.account) {
        setStreams(result.account)
        $('account').textContent = `Connected: ${result.account.channel.title}`
      } else {
        $('stream').replaceChildren(new Option('Connect an account first', ''))
        $('account').textContent = 'Not connected.'
      }
    }
    $('progress').textContent = result.job.messages.join('\n')
    if (result.restoring) $('account').textContent = 'Restoring your sign-in...'
    else if (!result.account && !authPending) $('account').textContent = signInInProgress ? 'Finish signing in in your browser.' : 'Not connected.'
    $('session-notice').textContent = result.sessionNotice ?? ''
    $('connect').textContent = connected ? 'Switch Google account' : 'Sign in with Google'
    $('connect').disabled = result.busy || authPending
    $('configure').disabled = result.busy || authPending
    $('signout').disabled = result.busy || authPending || managementBusy
    $('review').disabled = result.busy
    $('run').disabled = result.busy
    $('refresh-broadcasts').disabled = result.busy || managementBusy || !result.account
    const jobError = result.job.status === 'error' ? result.job.messages.at(-1) : ''
    if (jobError && jobError !== lastJobError) {
      message(jobError)
      if (!result.account) $('account').textContent = 'Not connected.'
    }
    lastJobError = jobError
  } catch (error) {
    activity.setScheduling(false)
    message(`Cannot reach the local scheduler: ${error.message}`)
  } finally {
    setTimeout(poll, 2000)
  }
}

$('connect').addEventListener('click', async () => {
  if (authPending) return
  authPending = true
  $('connect').disabled = true
  $('configure').disabled = true
  try {
    message('')
    clearBroadcasts()
    const result = await api('/api/auth', {})
    if (result.url) window.open(result.url, '_blank', 'noopener,noreferrer')
    signInInProgress = true
    $('account').textContent = 'Finish signing in in your browser.'
    lastAccount = ''
    invalidate()
  } catch (error) { message(error.message) } finally {
    authPending = false
    $('connect').disabled = false
    $('configure').disabled = false
  }
})

$('signout').addEventListener('click', async () => {
  if (authPending) return
  authPending = true
  try {
    message('')
    await api('/api/signout', {})
    connected = false
    signInInProgress = false
    lastAccount = ''
    $('account').textContent = 'Not connected.'
    $('session-notice').textContent = 'Signed out on this device.'
    $('stream').replaceChildren(new Option('Connect an account first', ''))
    clearBroadcasts()
    invalidate()
    showView()
  } catch (error) { message(error.message) } finally { authPending = false }
})

$('configure').addEventListener('click', async () => {
  if (authPending) return
  authPending = true
  $('connect').disabled = true
  $('configure').disabled = true
  try {
    message('')
    await api('/api/oauth/configure', {})
    message('Google app setup saved. You can now sign in.')
  } catch (error) { message(error.message) } finally {
    authPending = false
    $('connect').disabled = false
    $('configure').disabled = false
  }
})

$('add').addEventListener('click', () => {
  try {
    if ($('sessions').rows.length >= 200) throw new Error('A maximum of 200 sessions is supported.')
    $('sessions').append(makeRow())
    invalidate()
  } catch (error) { message(error.message) }
})

$('csv').addEventListener('change', async event => {
  try {
    message('')
    const file = event.target.files[0]
    if (!file) return
    if (file.size > 1024 * 1024) throw new Error('CSV must be at most 1 MiB.')
    replaceRows(parseCSV(await file.text()))
    message('CSV imported. Review the sessions and time zone before scheduling.')
  } catch (error) { message(error.message) } finally { event.target.value = '' }
})

$('pdf').addEventListener('change', async event => {
  const field = event.target
  const file = field.files[0]
  if (!file) return
  field.disabled = true
  $('pdf-review').hidden = true
  pdfCandidates = []
  try {
    message('')
    if (file.size > 8 * 1024 * 1024) throw new Error('PDF must be at most 8 MiB.')
    const value = $('pdf-year').value
    const year = value ? Number(value) : undefined
    if (year !== undefined && (!Number.isInteger(year) || year < 2000 || year > 9999)) throw new Error('Enter a valid timetable year.')
    const result = await api('/api/timetable/pdf', { data: await fileData(file), ...(year ? { year } : {}) })
    pdfCandidates = result.candidates
    $('pdf-warning').textContent = result.warning
    const labels = pdfCandidates.map((candidate, index) => {
      const label = document.createElement('label')
      label.className = 'pdf-candidate'
      const check = document.createElement('input')
      check.type = 'checkbox'
      check.dataset.index = index
      const text = document.createElement('span')
      text.textContent = `${candidate.start.replace('T', ' ')} – ${candidate.end.replace('T', ' ')} · ${candidate.topic} · page ${candidate.page}${candidate.ambiguous ? ' · check layout' : ''}`
      label.append(check, text)
      return label
    })
    $('pdf-candidates').replaceChildren(...labels)
    $('pdf-review').hidden = false
    updatePdfSelection()
  } catch (error) { message(error.message) } finally {
    field.value = ''
    field.disabled = false
  }
})

function updatePdfSelection() {
  const count = $('pdf-candidates').querySelectorAll('input:checked').length
  $('pdf-selection').textContent = `${count} selected of ${pdfCandidates.length}`
  $('pdf-apply').disabled = count === 0 || count > 200
}
$('pdf-candidates').addEventListener('change', updatePdfSelection)
for (const [id, checked] of [['pdf-select-all', true], ['pdf-select-none', false]]) {
  $(id).addEventListener('click', () => {
    $('pdf-candidates').querySelectorAll('input').forEach(input => { input.checked = checked })
    updatePdfSelection()
  })
}
$('pdf-apply').addEventListener('click', () => {
  try {
    const selected = [...$('pdf-candidates').querySelectorAll('input:checked')].map(input => pdfCandidates[Number(input.dataset.index)])
    if (!selected.length || selected.length > 200) throw new Error('Select between 1 and 200 timetable entries.')
    replaceRows(selected)
    $('pdf-review').hidden = true
    message('Timetable entries imported. Check each topic, speaker, date and time against the PDF.')
  } catch (error) { message(error.message) }
})

$('thumbnail').addEventListener('change', () => {
  if (defaultPreviewUrl) URL.revokeObjectURL(defaultPreviewUrl)
  defaultPreviewUrl = undefined
  const file = $('thumbnail').files[0]
  $('default-thumbnail-preview').replaceChildren()
  $('default-thumbnail-preview').hidden = !file
  if (!file) return
  defaultPreviewUrl = URL.createObjectURL(file)
  const image = document.createElement('img')
  image.src = defaultPreviewUrl
  image.alt = 'Selected default thumbnail'
  const text = document.createElement('span')
  text.textContent = `${file.name} — upload depends on the thumbnail settings below.`
  $('default-thumbnail-preview').append(image, text)
})

$('save-project').addEventListener('click', () => {
  const saved = eventValues()
  delete saved.confirmMissing
  const project = { version: 1, event: saved }
  const url = URL.createObjectURL(new Blob([JSON.stringify(project, null, 2) + '\n'], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'tjc-event.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  message('Choose where to save the event. Credentials and thumbnails are not included.')
})

$('load-project').addEventListener('change', async event => {
  try {
    message('')
    const file = event.target.files[0]
    if (!file) return
    if (file.size > 1024 * 1024) throw new Error('Event file must be at most 1 MiB.')
    const project = JSON.parse(await file.text())
    const value = project?.event
    if (project?.version !== 1 || !value || !Array.isArray(value.sessions) ||
        !['name', 'description', 'timezone', 'streamId', 'playlist', 'visibility', 'category'].every(key => typeof value[key] === 'string') ||
        !['madeForKids', 'autoStart', 'deferThumbnails'].every(key => typeof value[key] === 'boolean')) {
      throw new Error('Invalid event file.')
    }
    replaceRows(value.sessions)
    for (const key of ['name', 'description', 'timezone', 'playlist', 'visibility', 'category']) $(key).value = value[key]
    $('audience').value = value.madeForKids ? 'yes' : 'no'
    $('autoStart').checked = value.autoStart
    $('defer').checked = value.deferThumbnails
    $('confirmMissing').checked = false
    $('thumbnail').value = ''
    $('thumbnail').dispatchEvent(new Event('change'))
    preferredStream = value.streamId
    if ([...$('stream').options].some(option => option.value === preferredStream && !option.disabled)) {
      $('stream').value = preferredStream
      preferredStream = ''
    }
    message('Event loaded. Select default and custom thumbnails again if needed.')
  } catch (error) { message(error.message) } finally { event.target.value = '' }
})

$('review').addEventListener('click', async () => {
  try {
    message('')
    invalidate()
    const revision = formRevision
    const event = eventValues()
    const rows = [...$('sessions').rows]
    const shared = $('thumbnail').files[0]
    const selected = rows.flatMap((row, index) => {
      if (sessionOptions.get(row).thumbnailMode !== 'custom') return []
      const file = sessionImages.get(row)
      if (!file) throw new Error(`Choose the custom thumbnail for session ${index + 1} again.`)
      return [{ index, file }]
    })
    const files = [shared, ...selected.map(item => item.file)].filter(Boolean)
    if (files.some(file => file.size > 10 * 1024 * 1024) || files.reduce((total, file) => total + file.size, 0) > 10 * 1024 * 1024) {
      throw new Error('Selected thumbnails must total at most 10 MiB. Use smaller images or fewer custom thumbnails.')
    }
    const thumbnail = shared ? { data: await fileData(shared) } : null
    const sessionThumbnails = await Promise.all(selected.map(async ({ index, file }) => ({ index, data: await fileData(file) })))
    if (formRevision !== revision) throw new Error('Settings changed. Review the plan again.')
    const result = await api('/api/plan', { event, thumbnail, sessionThumbnails })
    if (formRevision !== revision) throw new Error('Settings changed. Review the plan again.')
    const urls = new Map()
    const cards = result.sessions.map(session => {
      const card = document.createElement('article')
      card.className = 'plan-card'
      const heading = document.createElement('h4')
      heading.textContent = `${session.action}: ${session.title}`
      card.append(heading)
      const add = (label, value, className = '') => {
        const paragraph = document.createElement('p')
        paragraph.className = className
        const strong = document.createElement('strong')
        strong.textContent = `${label}: `
        paragraph.append(strong, document.createTextNode(value))
        card.append(paragraph)
      }
      const source = event.sessions[session.sourceIndex]
      add('When', `${source.start.replace('T', ' ')} – ${source.end.replace('T', ' ')} (${event.timezone}); ${session.start} – ${session.end} UTC`)
      add('Description', session.description || '(empty)', 'plan-description')
      const category = [...$('category').options].find(option => option.value === session.category)?.textContent ?? session.category
      add('Visibility and audience', `${session.visibility} · ${category} · ${session.madeForKids ? 'made for kids' : 'not made for kids'}`)
      add('Stream and playlist', `${session.stream} · ${session.playlistAction}`)
      add('Auto-start', session.autoStart)
      if (session.videoId) add('Existing broadcast ID', session.videoId)
      const thumb = document.createElement('div')
      thumb.className = 'plan-thumbnail'
      const file = session.thumbnailMode === 'custom' ? sessionImages.get(rows[session.sourceIndex])
        : session.thumbnailMode === 'none' ? null : shared
      if (file) {
        if (!urls.has(file)) { const url = URL.createObjectURL(file); urls.set(file, url); previewUrls.push(url) }
        const image = document.createElement('img')
        image.src = urls.get(file)
        image.alt = `Selected thumbnail for ${session.title}`
        thumb.append(image)
      }
      const explanation = document.createElement('p')
      explanation.textContent = `${session.thumbnailAction}${file ? ` (${file.name})` : ''}. ${session.action === 'Update' ? 'The current YouTube thumbnail is not shown.' : ''}`
      thumb.append(explanation)
      card.append(thumb)
      return card
    })
    $('plan-rows').replaceChildren(...cards)
    const creates = result.sessions.filter(session => session.action === 'Create').length
    $('plan-summary').textContent = `Channel: ${result.channel}. ${creates} to create, ${result.sessions.length - creates} to update. New broadcasts have auto-stop and monitor disabled. Existing playlist memberships are not removed. Review every setting before confirming.`
    preparedEvent = event
    $('plan').hidden = false
  } catch (error) { message(error.message) }
})

$('run').addEventListener('click', async () => {
  try {
    if (!preparedEvent) throw new Error('Review the plan first.')
    message('')
    await api('/api/run', { event: preparedEvent })
    invalidate()
    $('progress').textContent = 'Starting...'
  } catch (error) { message(error.message) }
})

document.querySelectorAll('#name, #description, #timezone, #stream, #playlist, #visibility, #category, #audience, #autoStart, #defer, #confirmMissing, #thumbnail, #sessions').forEach(element => {
  element.addEventListener('input', invalidate)
  element.addEventListener('change', invalidate)
})
replaceRows([{}])
poll()
