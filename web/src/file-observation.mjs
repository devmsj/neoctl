// View models for file tool observations. Pure functions: the component only renders what is returned here.
// Shapes come from Core's observation projection (one shape per tool, older transcripts already normalized),
// plus the call input for content the model sent itself (edit strings, written content).
export const FILE_TOOLS = new Set(['file_read', 'file_list', 'file_search', 'file_edit', 'file_write'])
const MAX_ROWS = 400

export function splitPath(value) {
  const text = String(value || '')
  const index = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
  return index >= 0 ? { name: text.slice(index + 1) || text, dir: text.slice(0, index) } : { name: text, dir: '' }
}

/** `N<TAB>text` rows; unnumbered text keeps its lines without a gutter number. */
function numberedRows(content) {
  const rows = String(content).split('\n').slice(0, MAX_ROWS).map(line => {
    const match = /^(\d+)\t/.exec(line)
    return match ? { n: Number(match[1]), text: line.slice(match[0].length) } : { text: line }
  })
  // Trailing blank lines add height without information.
  while (rows.length && !rows.at(-1).text.trim()) rows.pop()
  return rows
}

function textRows(text, start, kind) {
  const lines = String(text ?? '').split(/\r\n|\r|\n/)
  if (lines.length > 1 && lines.at(-1) === '') lines.pop()
  return lines.map((line, index) => ({ n: start === undefined ? undefined : start + index, text: line, kind }))
}

const LCS_CELL_LIMIT = 40_000

/**
 * Line diff of oldString -> newString: unchanged lines are context, numbered in the updated file;
 * removed lines carry their old number. Larger inputs fall back to removing all, then adding all.
 */
function editRows(oldText, newText, start) {
  const before = typeof oldText === 'string' ? textRows(oldText).map(row => row.text) : []
  const after = typeof newText === 'string' ? textRows(newText).map(row => row.text) : []
  const at = offset => start === undefined ? undefined : start + offset
  if (!before.length || !after.length || before.length * after.length > LCS_CELL_LIMIT) {
    return [...before.map((text, i) => ({ n: at(i), text, kind: 'del' })), ...after.map((text, i) => ({ n: at(i), text, kind: 'add' }))]
  }
  // lengths[i][j] = LCS length of before[i:] and after[j:]
  const width = after.length + 1
  const lengths = new Uint16Array((before.length + 1) * width)
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      lengths[i * width + j] = before[i] === after[j] ? lengths[(i + 1) * width + j + 1] + 1 : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1])
    }
  }
  const rows = []
  let i = 0, j = 0
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) { rows.push({ n: at(j), text: after[j], kind: 'same' }); i++; j++ }
    else if (j < after.length && (i === before.length || lengths[i * width + j + 1] >= lengths[(i + 1) * width + j])) { rows.push({ n: at(j), text: after[j], kind: 'add' }); j++ }
    else { rows.push({ n: at(i), text: before[i], kind: 'del' }); i++ }
  }
  // Within each change block, show removals before additions.
  const ordered = []
  let block = []
  const flush = () => { ordered.push(...block.filter(row => row.kind === 'del'), ...block.filter(row => row.kind === 'add')); block = [] }
  for (const row of rows) { if (row.kind === 'same') { flush(); ordered.push(row) } else block.push(row) }
  flush()
  return ordered
}

function cap(rows) {
  return rows.length > MAX_ROWS ? { rows: rows.slice(0, MAX_ROWS), more: rows.length - MAX_ROWS } : { rows, more: 0 }
}

/** Search hits: `N:text` is a match, `N-text` is context; a jump in line numbers becomes a gap row. */
function searchFiles(result) {
  if (Array.isArray(result.files)) {
    return result.files.filter(item => item && typeof item.file === 'string').map(item => {
      const rows = []
      let last
      for (const raw of Array.isArray(item.lines) ? item.lines : []) {
        const match = /^(\d+)([:-])/.exec(String(raw))
        if (!match) { rows.push({ text: String(raw), kind: 'match' }); continue }
        const n = Number(match[1])
        if (last !== undefined && n > last + 1) rows.push({ kind: 'gap' })
        rows.push({ n, text: String(raw).slice(match[0].length), kind: match[2] === ':' ? 'match' : 'context' })
        last = n
      }
      return { ...splitPath(item.file), path: item.file, rows }
    })
  }
  // Fixtures and very old payloads: one object per match.
  const groups = []
  for (const item of Array.isArray(result.matches) ? result.matches : []) {
    const file = String(item?.file || '')
    let group = groups.at(-1)
    if (!group || group.path !== file) { group = { ...splitPath(file), path: file, rows: [] }; groups.push(group) }
    group.rows.push({ n: typeof item?.line === 'number' ? item.line : undefined, text: String(item?.text ?? ''), kind: 'match' })
  }
  return groups
}

function listEntries(result) {
  if (result.type === 'file') return [{ name: splitPath(result.path).name, type: 'file', depth: 0 }]
  return (Array.isArray(result.entries) ? result.entries : []).slice(0, MAX_ROWS).map(entry => {
    if (entry && typeof entry === 'object') return { name: entry.name || splitPath(entry.path).name, type: entry.type === 'directory' ? 'directory' : 'file', depth: Number(entry.depth) || 0 }
    const match = /^( *)(.*?)(\/)?(?: {2}(\S+))?$/.exec(String(entry))
    return { name: match[2], type: match[3] ? 'directory' : 'file', depth: Math.floor(match[1].length / 2), size: match[4] }
  })
}

/** A content key that changes only when what is shown changes. */
function keyOf(view) {
  const size = view.rows?.length ?? view.entries?.length ?? view.files?.reduce((sum, file) => sum + file.rows.length, 0) ?? 0
  const last = view.rows?.at(-1)?.text ?? view.entries?.at(-1)?.name ?? view.files?.at(-1)?.rows.at(-1)?.text ?? ''
  return [view.mode, view.path || view.query || '', size, last, view.pending ? 1 : 0, view.draft ? 1 : 0, view.error || ''].join('\u0001')
}

/** Observation content for a file tool line, or undefined for other tools. */
export function fileObservation(line, phase) {
  const tool = line?.toolName
  if (!FILE_TOOLS.has(tool)) return undefined
  const input = line.activity?.input || {}
  const result = line.observation || {}
  const settled = !!line.titleStatus || phase === 'completed' || phase === 'failed' || phase === 'interrupted'
  const failed = line.kind === 'error' || line.titleStatus === 'failure' || phase === 'failed'
  const error = failed ? String(line.toolError || '').trim() || undefined : undefined
  const pending = !settled
  const base = { file: true, pending, error }
  let view
  if (tool === 'file_read') {
    const hasContent = typeof result.content === 'string'
    const range = typeof result.startLine === 'number' ? { start: result.startLine, end: result.endLine, total: result.totalLines } : undefined
    view = { ...base, mode: 'read', path: result.path || input.path || '', range, rows: hasContent ? numberedRows(result.content) : [], text: hasContent ? result.content : '' }
  } else if (tool === 'file_list') {
    const entries = listEntries(result)
    view = { ...base, mode: 'entries', path: result.path || input.path || '', entries, counts: typeof result.files === 'number' ? { files: result.files, dirs: result.dirs ?? 0 } : undefined }
  } else if (tool === 'file_search') {
    const files = searchFiles(result)
    view = { ...base, mode: 'matches', query: result.query || input.query || '', path: result.path || input.path || '', files, count: typeof result.matches === 'number' ? result.matches : undefined, truncated: result.truncated === true, matches: files.flatMap(file => file.rows.filter(row => row.kind === 'match')) }
  } else if (tool === 'file_edit') {
    const start = Array.isArray(result.startLines) ? result.startLines[0] : undefined
    if (input.oldString === '' && typeof input.newString === 'string') {
      view = { ...base, mode: 'write', path: result.path || input.path || '', created: true, ...cap(textRows(input.newString, 1, 'add')) }
    } else {
      const rows = typeof input.oldString === 'string' || typeof input.newString === 'string' ? editRows(input.oldString, input.newString, start) : []
      view = { ...base, mode: 'diff', path: result.path || input.path || '', draft: pending, replacements: result.replacements, ...cap(rows) }
    }
  } else {
    const content = typeof input.content === 'string' ? input.content : ''
    view = { ...base, mode: 'write', path: result.path || input.path || '', draft: pending, created: result.created, ...cap(content ? textRows(content, 1, 'add') : []) }
  }
  view.key = keyOf(view)
  return view
}

/** Count of visible rows; an observation with none (and no error) adds nothing to the preview feed. */
export function fileObservationSize(view) {
  if (!view) return 0
  return (view.rows?.length || 0) + (view.entries?.length || 0) + (view.files?.reduce((sum, file) => sum + file.rows.length, 0) || 0) + (view.error ? 1 : 0)
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Highlight ripgrep hits client-side from the call input (ripgrep byte offsets do not map to JS strings).
 * Returns null when the pattern is not valid JavaScript regex syntax; lines then render unhighlighted.
 */
export function searchHighlighter(query, { fixedStrings = false, caseMode = 'smart' } = {}) {
  const source = String(query || '')
  if (!source) return null
  const insensitive = caseMode === 'insensitive' || (caseMode !== 'sensitive' && source === source.toLowerCase())
  let pattern
  try { pattern = new RegExp(fixedStrings ? escapeRegExp(source) : source, insensitive ? 'gi' : 'g') } catch { return null }
  return text => {
    const value = String(text ?? '')
    const parts = []
    let cursor = 0
    pattern.lastIndex = 0
    for (let guard = 0; guard < 200; guard++) {
      const match = pattern.exec(value)
      if (!match) break
      if (!match[0].length) { pattern.lastIndex += 1; continue }
      if (match.index > cursor) parts.push({ text: value.slice(cursor, match.index) })
      parts.push({ text: match[0], hit: true })
      cursor = match.index + match[0].length
    }
    if (cursor < value.length) parts.push({ text: value.slice(cursor) })
    return parts.length ? parts : [{ text: value }]
  }
}
