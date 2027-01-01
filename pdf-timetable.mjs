import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const timeRange = /^(\d{1,2}):(\d{2})\s*[-–—]\s*(\d{1,2}):(\d{2})$/

function linesFromItems(items) {
  const lines = []
  for (const item of items) {
    if (typeof item.str !== 'string' || !item.transform) continue
    const [x, y] = item.transform.slice(4)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    let line = lines.find(entry => Math.abs(entry.y - y) < 2)
    if (!line) { line = { y, items: [] }; lines.push(line) }
    line.items.push({ x, width: item.width ?? 0, text: item.str })
  }
  return lines.sort((a, b) => b.y - a.y).map(line => {
    const runs = []
    let run
    for (const item of line.items.sort((a, b) => a.x - b.x)) {
      if (!item.text.trim()) {
        if (item.width > 8) run = null
        else if (run) run.text += item.text
        continue
      }
      if (!run || item.x - run.end > 8) {
        run = { x: item.x, end: item.x + item.width, text: item.text }
        runs.push(run)
      } else {
        if (item.x - run.end > 1) run.text += ' '
        run.text += item.text
        run.end = Math.max(run.end, item.x + item.width)
      }
    }
    return { y: line.y, runs: runs.map(value => ({ ...value, text: value.text.trim() })).filter(value => value.text) }
  })
}

function dateFor(day, month, year) {
  const value = new Date(Date.UTC(year, month - 1, day))
  if (value.getUTCFullYear() !== year || value.getUTCMonth() !== month - 1 || value.getUTCDate() !== day) return ''
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function timeFor(hour, minute) {
  if (hour > 23 || minute > 59) return ''
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

export function extractGridCandidates(pages, requestedYear) {
  const allLines = pages.map(linesFromItems)
  const years = new Set(allLines.flatMap(lines => lines.flatMap(line =>
    line.runs.flatMap(run => [...run.text.matchAll(/\b20\d{2}\b/g)].map(match => Number(match[0]))))))
  const year = requestedYear || (years.size === 1 ? [...years][0] : 0)
  if (!Number.isInteger(year) || year < 2000 || year > 9999) {
    throw new Error('Enter the timetable year; it could not be determined unambiguously from the PDF.')
  }
  const candidates = []
  let gridPages = 0
  for (const [pageIndex, lines] of allLines.entries()) {
    const headers = lines.map((line, index) => {
      const dates = line.runs.flatMap(run => {
        const match = /^(\d{1,2})\s+([A-Za-z]{3,9})\b/.exec(run.text)
        const month = match ? months.indexOf(match[2].slice(0, 3).toLowerCase()) + 1 : 0
        const date = month ? dateFor(Number(match[1]), month, year) : ''
        return date ? [{ date, center: (run.x + run.end) / 2 }] : []
      })
      return { index, dates }
    }).filter(header => header.dates.length >= 2)
    if (headers.length !== 1) continue
    gridPages++
    const { index, dates } = headers[0]
    dates.sort((a, b) => a.center - b.center)
    const firstBoundary = dates[0].center - (dates[1].center - dates[0].center) / 2
    const columnFor = run => {
      const center = (run.x + run.end) / 2
      return dates.reduce((best, date, i) =>
        Math.abs(date.center - center) < Math.abs(dates[best].center - center) ? i : best, 0)
    }
    const consumed = new Set()
    const timeRows = lines.slice(index + 1).flatMap(line => {
      const item = line.runs.find(run => run.x < firstBoundary && timeRange.test(run.text))
      if (!item) return []
      const match = timeRange.exec(item.text)
      const start = timeFor(Number(match[1]), Number(match[2]))
      const end = timeFor(Number(match[3]), Number(match[4]))
      return start && end ? [{ y: line.y, start, end }] : []
    })
    for (const [rowIndex, row] of timeRows.entries()) {
      const upper = rowIndex ? (timeRows[rowIndex - 1].y + row.y) / 2 : (lines[index].y + row.y) / 2
      const lower = rowIndex + 1 < timeRows.length ? (row.y + timeRows[rowIndex + 1].y) / 2 : row.y - 7
      const cells = dates.map(() => [])
      for (const line of lines) {
        if (line.y > upper || line.y <= lower) continue
        for (const run of line.runs) {
          if (run.x < firstBoundary || consumed.has(run)) continue
          cells[columnFor(run)].push(run)
        }
      }
      const populated = cells.filter(cell => cell.length).length
      for (const [column, parts] of cells.entries()) {
        if (!parts.length) continue
        const innerTime = parts.find(part => timeRange.test(part.text))
        let topic = parts.filter(part => part !== innerTime).map(part => part.text).join(' ').trim()
        if (innerTime && !topic) {
          const next = lines.filter(line => line.y < row.y && line.y >= row.y - 16)
            .flatMap(line => line.runs)
            .find(run => run.x >= firstBoundary && columnFor(run) === column && !timeRange.test(run.text))
          if (next) { topic = next.text; consumed.add(next) }
        }
        if (!topic) continue
        const explicit = innerTime && timeRange.exec(innerTime.text)
        const start = explicit ? timeFor(Number(explicit[1]), Number(explicit[2])) : row.start
        const end = explicit ? timeFor(Number(explicit[3]), Number(explicit[4])) : row.end
        const ambiguous = populated <= 2 || Boolean(innerTime) || !start || !end || end <= start
        candidates.push({
          topic, speaker: '', start: `${dates[column].date}T${start}`, end: `${dates[column].date}T${end}`,
          page: pageIndex + 1, ambiguous
        })
      }
    }
  }
  if (!gridPages || !candidates.length) {
    throw new Error('No supported date-column timetable was found. Use an editable CSV or enter sessions manually; scanned PDFs require text recognition first.')
  }
  if (candidates.length > 500) throw new Error('The PDF contains too many timetable candidates. Split it into smaller files.')
  return {
    candidates,
    warning: 'PDF layouts can be ambiguous. Check every date, time and topic against the original; merged cells and overnight sessions may need manual correction.'
  }
}

export async function extractPdfTimetable(data, year) {
  if (!(data instanceof Uint8Array) || !data.length || data.length > 8 * 1024 * 1024) throw new Error('PDF must be at most 8 MiB.')
  const task = getDocument({ data, isEvalSupported: false, enableXfa: false, verbosity: 0 })
  try {
    const document = await task.promise
    if (document.numPages > 20) throw new Error('PDF must have at most 20 pages.')
    const pages = []
    for (let i = 1; i <= document.numPages; i++) {
      const page = await document.getPage(i)
      const content = await page.getTextContent()
      if (content.items.length > 10000) throw new Error(`Page ${i} contains too much text to import safely.`)
      pages.push(content.items)
    }
    return extractGridCandidates(pages, year)
  } finally { await task.destroy() }
}
