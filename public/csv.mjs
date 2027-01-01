export function parseCSV(input) {
  const rows = []
  let row = [], field = '', quoted = false, closed = false, start = true
  for (let i = 0; i < input.length; i++) {
    const char = input[i]
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { field += '"'; i++ } else if (char === '"') { quoted = false; closed = true } else { field += char }
    } else if (char === ',' || char === '\n' || char === '\r') {
      row.push(field)
      field = ''
      closed = false
      start = true
      if (char !== ',') {
        rows.push(row)
        row = []
        if (char === '\r' && input[i + 1] === '\n') i++
      }
    } else if (char === '"' && start) {
      quoted = true
      start = false
    } else {
      if (closed || char === '"') throw new Error('Invalid CSV quoting.')
      field += char
      start = false
    }
  }
  if (quoted) throw new Error('Unclosed quoted CSV field.')
  if (field || row.length || closed) { row.push(field); rows.push(row) }
  const nonempty = rows.filter(items => items.some(item => item.trim()))
  if (!nonempty.length) throw new Error('CSV file is empty.')
  nonempty[0][0] = nonempty[0][0].replace(/^\uFEFF/, '')
  const header = nonempty.shift().map(item => item.trim().toLowerCase())
  if (new Set(header).size !== header.length || !['topic', 'start', 'end'].every(name => header.includes(name)) ||
      header.some(name => !['topic', 'start', 'end', 'speaker'].includes(name))) {
    throw new Error('CSV headers must be topic,start,end and optionally speaker.')
  }
  const sessions = nonempty.map((items, index) => {
    if (items.length !== header.length) throw new Error(`CSV row ${index + 2} has the wrong number of columns.`)
    const entry = Object.fromEntries(header.map((name, i) => [name, items[i].trim()]))
    entry.speaker ??= ''
    for (const key of ['start', 'end']) {
      entry[key] = entry[key].replace(' ', 'T')
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(entry[key])) {
        throw new Error(`CSV row ${index + 2}: ${key} must be YYYY-MM-DD HH:mm.`)
      }
    }
    if (!entry.topic) throw new Error(`CSV row ${index + 2} needs a topic.`)
    return entry
  })
  if (!sessions.length) throw new Error('CSV has no sessions.')
  return sessions
}
