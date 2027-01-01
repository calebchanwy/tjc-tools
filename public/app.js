import { parseCSV } from './csv.mjs'

const $ = id => document.getElementById(id)
const csrf = document.querySelector('meta[name="tjc-token"]').content
let preparedEvent = null
let preferredStream = ''
let lastAccount = ''
let lastJobError = ''
let authPending = false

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
    const id = result.account?.channel.id ?? ''
    if (id !== lastAccount) {
      lastAccount = id
      if (result.account) {
        setStreams(result.account)
        $('account').textContent = `Connected: ${result.account.channel.title}`
      } else {
        $('stream').replaceChildren(new Option('Connect an account first', ''))
        $('account').textContent = 'Not connected.'
      }
    }
    if (result.job.messages.length) $('progress').textContent = result.job.messages.join('\n')
    $('connect').disabled = result.busy || authPending
    $('configure').disabled = result.busy || authPending
    $('review').disabled = result.busy
    $('run').disabled = result.busy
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
    const result = await api('/api/auth', {})
    if (result.url) window.open(result.url, '_blank', 'noopener,noreferrer')
    $('account').textContent = 'Finish signing in in your browser.'
    lastAccount = ''
    invalidate()
  } catch (error) { message(error.message) } finally {
    authPending = false
    $('connect').disabled = false
    $('configure').disabled = false
  }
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
