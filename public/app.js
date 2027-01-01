import { parseCSV } from './csv.mjs'

const $ = id => document.getElementById(id)
const csrf = document.querySelector('meta[name="tjc-token"]').content
let preparedEvent = null
let preferredStream = ''
let lastAccount = ''
let lastJobError = ''
let authPending = false
let managementBusy = false
let editingBroadcast = null
let deletingBroadcast = null
let connected = false
let signInInProgress = false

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
  const response = await fetch(path, {
    method: data === undefined ? 'GET' : 'POST',
    headers: { 'x-tjc-token': csrf, ...(data === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(data === undefined ? {} : { body: JSON.stringify(data) })
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status}).`)
  return result
}

function message(value) {
  $('message').textContent = value
  $('message-wrap').hidden = !value
}
$('dismiss-message').addEventListener('click', () => message(''))

function invalidate() {
  preparedEvent = null
  $('plan').hidden = true
}

function clearBroadcasts() {
  editingBroadcast = null
  $('broadcast-editor').hidden = true
  $('broadcast-list').replaceChildren()
  $('broadcast-count').textContent = lastAccount ? 'Load broadcasts to see your channel.' : 'Connect a channel in Settings, then load its broadcasts.'
}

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
  const cards = broadcasts.map(broadcast => {
    const card = document.createElement('article')
    card.className = 'broadcast-card'
    const info = document.createElement('div')
    const heading = document.createElement('h3')
    heading.textContent = broadcast.title
    const details = document.createElement('p')
    details.textContent = `${formatUtc(broadcast.start)} · ${broadcast.lifecycle} · ${broadcast.privacy || 'visibility unavailable'} · ID: ${broadcast.id}`
    info.append(heading, details)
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
    remove.addEventListener('click', () => {
      deletingBroadcast = broadcast
      $('delete-description').textContent = `"${broadcast.title}" · ${formatUtc(broadcast.start)} · ${broadcast.lifecycle} · ID: ${broadcast.id}`
      $('delete-confirmation').value = ''
      $('delete-error').hidden = true
      $('delete-dialog').showModal()
      $('delete-confirmation').focus()
    })
    actions.append(edit, remove)
    card.append(info, actions)
    return card
  })
  $('broadcast-list').replaceChildren(...cards)
  $('broadcast-count').textContent = broadcasts.length
    ? `${broadcasts.length} broadcast${broadcasts.length === 1 ? '' : 's'} on your channel.`
    : 'No broadcasts found on this channel.'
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
$('delete-dialog').addEventListener('close', () => { deletingBroadcast = null })
$('delete-form').addEventListener('submit', async event => {
  event.preventDefault()
  if (!deletingBroadcast || managementBusy) return
  if ($('delete-confirmation').value !== 'DELETE') {
    $('delete-error').textContent = 'Type DELETE to confirm deletion.'
    $('delete-error').hidden = false
    return
  }
  managementBusy = true
  const submit = event.currentTarget.querySelector('[type="submit"]')
  submit.disabled = true
  $('cancel-delete').disabled = true
  try {
    message('')
    const { id, revision } = deletingBroadcast
    invalidate()
    await api('/api/broadcasts/delete', { id, revision, confirmation: $('delete-confirmation').value })
    $('delete-dialog').close()
    $('broadcast-editor').hidden = true
    editingBroadcast = null
    try { await loadBroadcasts(); message('Broadcast deleted.') } catch (error) {
      clearBroadcasts()
      message(`Broadcast deleted, but the list could not be refreshed: ${error.message}`)
    }
  } catch (error) {
    $('delete-error').textContent = `Could not delete the broadcast. If the connection was interrupted, refresh before retrying. ${error.message}`
    $('delete-error').hidden = false
  } finally {
    managementBusy = false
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
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.className = 'secondary'
  remove.textContent = 'Remove'
  remove.addEventListener('click', () => { row.remove(); invalidate() })
  cell.append(remove)
  row.append(cell)
  return row
}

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
    sessions: [...$('sessions').rows].map(row => Object.fromEntries(
      [...row.querySelectorAll('input')].map(field => [field.dataset.field, field.value])
    ))
  }
}

async function readThumbnail() {
  const file = $('thumbnail').files[0]
  if (!file) return null
  if (file.size > 10 * 1024 * 1024) throw new Error('Thumbnail must be at most 10 MiB.')
  const url = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('Could not read the thumbnail.'))
    reader.readAsDataURL(file)
  })
  return { data: url.slice(url.indexOf(',') + 1) }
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
    $('signout').disabled = result.busy || authPending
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
    preferredStream = value.streamId
    if ([...$('stream').options].some(option => option.value === preferredStream && !option.disabled)) {
      $('stream').value = preferredStream
      preferredStream = ''
    }
    message('Event loaded. Select the thumbnail again if needed.')
  } catch (error) { message(error.message) } finally { event.target.value = '' }
})

$('review').addEventListener('click', async () => {
  try {
    message('')
    invalidate()
    const event = eventValues()
    const result = await api('/api/plan', { event, thumbnail: await readThumbnail() })
    const rows = result.sessions.map(session => {
      const row = document.createElement('tr')
      for (const value of [session.action, session.title, session.start, session.end]) {
        const cell = document.createElement('td')
        cell.textContent = value
        row.append(cell)
      }
      return row
    })
    $('plan-rows').replaceChildren(...rows)
    $('plan-summary').textContent = `Channel: ${result.channel}. Stream: ${result.stream}. Playlist: ${result.playlist ?? 'none'}. ${result.thumbnailsDeferred ? 'Custom thumbnails will not be uploaded.' : 'Custom thumbnails will be uploaded where needed.'}`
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
