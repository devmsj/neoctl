import { createBlockScanner } from './incremental-markdown.mjs'

// Only the selected page is parsed and laid out. Pack whole safe blocks first. A very long
// indivisible construct is paged as literal text rather than inventing broken lists/fences.
export function checkpointPages(value, limit = 1800) {
  const text = String(value ?? '')
  if (!Number.isSafeInteger(limit) || limit < 16) throw new RangeError('limit must be an integer >= 16')
  if (!text) return []
  if (text.length <= limit) return [{ text, literal: false }]
  const pages = []
  let pageStart = 0, previous = 0
  function boundary(end) {
    if (end <= previous) return
    if (end - pageStart > limit) {
      if (previous > pageStart) pages.push({ text: text.slice(pageStart, previous), literal: false })
      pageStart = previous
      if (end - previous > limit) {
        while (pageStart < end) {
          let stop = Math.min(pageStart + limit, end)
          if (stop < end) {
            // Prefer complete lines. Keep Unicode surrogate pairs and CRLF together.
            const offset = text.slice(pageStart, stop).lastIndexOf('\n')
            if (offset >= Math.floor(limit / 2)) stop = pageStart + offset + 1
            else if (/[\uD800-\uDBFF]/.test(text[stop - 1]) || (text[stop - 1] === '\r' && text[stop] === '\n')) stop--
          }
          pages.push({ text: text.slice(pageStart, stop), literal: true })
          pageStart = stop
        }
      }
    }
    previous = end
  }
  createBlockScanner(boundary).scan(text)
  boundary(text.length)
  if (pageStart < text.length) pages.push({ text: text.slice(pageStart), literal: false })
  return pages
}
