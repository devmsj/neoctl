import { marked } from './markdown.mjs'

const opener = /^ {0,3}(`{3,}|~{3,})[ \t]*neo(?:[ \t]+(left|right))?[ \t]*$/i
const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const maxSource = 96 * 1024
const maxBlocks = 8

// A parser belongs to one visible reply. Only scan newly completed lines, and
// consult Markdown at candidate openings (never on each streamed HTML token).
export function createVisualParser() {
  let previous = '', offset = 0, start = 0, open, parts = [], count = 0
  return (text, live) => {
    if (!text.startsWith(previous) || (offset > previous.length && previous !== text)) {
      offset = start = count = 0
      parts = []; open = undefined
    }
    previous = text
    if (!live && !offset && !/(```|~~~)[ \t]*neo/i.test(text)) return [{ text, key: 0, live }]
    while (offset < text.length) {
      const newline = text.indexOf('\n', offset)
      if (newline < 0 && live) break
      const end = newline < 0 ? text.length : newline
      const at = offset
      offset = end + 1
      const line = text.slice(at, end).replace(/\r$/, '')
      if (open) {
        const fence = closer.exec(line)?.[1]
        if (!fence || !fence.startsWith(open.fence)) continue
        const source = text.slice(open.body, at).trim()
        const error = ++count > maxBlocks || source.length > maxSource ? '超出展示限制' : !source ? '没有可展示的内容' : ''
        parts.push({ ...open, source, error })
        open = undefined
        start = offset
        continue
      }
      const match = opener.exec(line)
      if (!match) continue
      // A quoted example, nested code fence, list or raw HTML is not executable.
      const token = marked.lexer(text.slice(start, offset)).at(-1)
      if (token?.type !== 'code' || token.raw.trimEnd() !== line.trimEnd()) continue
      const prose = text.slice(start, at)
      if (prose.trim()) parts.push({ text: prose, key: start })
      open = { key: at, body: offset, fence: match[1], placement: match[2]?.toLowerCase() || 'block' }
    }
    if (open) {
      const limit = count >= maxBlocks || text.length - open.body > maxSource + open.fence.length + 2
      // A preview is inert. Never interpret the partial closing fence as markup.
      const end = live && !limit ? text.lastIndexOf('>') + 1 : 0
      const preview = end > open.body ? text.slice(open.body, end) : ''
      return [...parts, { ...open, pending: live, preview, error: limit ? '超出展示限制' : live ? '' : '图示未完成' }]
    }
    return start < text.length || !parts.length ? [...parts, { text: text.slice(start), key: start, live }] : parts
  }
}
