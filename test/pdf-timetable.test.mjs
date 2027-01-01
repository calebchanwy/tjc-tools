import test from 'node:test'
import assert from 'node:assert/strict'
import { extractGridCandidates, extractPdfTimetable } from '../pdf-timetable.mjs'

const item = (text, x, y, width = text.length * 5) => ({ str: text, transform: [1, 0, 0, 1, x, y], width })
const page = [
  item('Conference 2027', 0, 120),
  item('3 Jan', 100, 100), item('4 Jan', 200, 100),
  item('09:00', 0, 80), item(' – 10:00', 25, 80),
  item('Lesson', 100, 80), item(' – S Shek', 130, 80), item('Prayer', 200, 80),
  item('10:00 – 11:00', 0, 60), item('Break', 100, 60)
]

test('extracts fragmented grid text and flags potentially merged cells', () => {
  const { candidates } = extractGridCandidates([page])
  assert.deepEqual(candidates.map(({ topic, start, end, ambiguous }) => ({ topic, start, end, ambiguous })), [
    { topic: 'Lesson – S Shek', start: '2027-01-03T09:00', end: '2027-01-03T10:00', ambiguous: true },
    { topic: 'Prayer', start: '2027-01-04T09:00', end: '2027-01-04T10:00', ambiguous: true },
    { topic: 'Break', start: '2027-01-03T10:00', end: '2027-01-03T11:00', ambiguous: true }
  ])
})

test('requires a clear year and rejects unsupported layouts and malformed PDFs', async () => {
  assert.throws(() => extractGridCandidates([page.slice(1)]), /Enter the timetable year/)
  assert.equal(extractGridCandidates([page.slice(1)], 2028).candidates[0].start, '2028-01-03T09:00')
  assert.throws(() => extractGridCandidates([[item('Conference 2027', 0, 120)]]), /No supported date-column/)
  assert.throws(() => extractGridCandidates([[...page, item('2028', 0, 130)]]), /Enter the timetable year/)
  await assert.rejects(extractPdfTimetable(new TextEncoder().encode('not a PDF'), 2027))
})
