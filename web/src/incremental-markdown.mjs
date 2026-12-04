// Incremental Markdown for long streamed text (context-compaction summaries).
// Completed top-level blocks are parsed once and appended; only the trailing,
// still-growing block is re-parsed on each (throttled) update.

const FENCE = /^ *(`{3,}|~{3,})/
const LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/
const HEADING = /^#{1,6}(?:[ \t]|$)/
// A wrapper such as <compact_state> or <summary> on its own line would open a raw
// HTML block that swallows the Markdown after it; it carries no visible meaning.
const WRAPPER_TAG = /^[ \t]*<\/?[A-Za-z][\w-]*>[ \t]*$/

/**
 * Scans complete lines once (state persists between calls) and reports the offset
 * of the latest boundary between top-level blocks that is safe to split at: never
 * inside a fence or display formula, never between items of one (loose) list.
 */
export function createBlockScanner(onBoundary) {
  let offset = 0, boundary = 0, fence = null, math = false, blank = false, inList = false
  return {
    get boundary() { return boundary },
    scan(text) {
      for (let end = text.indexOf('\n', offset); end !== -1; end = text.indexOf('\n', offset)) {
        const start = offset
        const line = text.slice(start, end).replace(/\r$/, '')
        offset = end + 1
        if (fence) {
          const close = FENCE.exec(line)
          if (close && close[1][0] === fence[0] && close[1].length >= fence.length && !line.slice(close[0].length).trim()) fence = null
          continue
        }
        if (math) {
          if ((line.match(/\$\$/g) || []).length % 2) math = false
          continue
        }
        if (!line.trim()) { blank = true; continue }
        const indented = /^[ \t]/.test(line)
        const wrapper = WRAPPER_TAG.test(line)
        if (!indented && start > 0) {
          const listItem = LIST_ITEM.test(line)
          if (HEADING.test(line) || wrapper || (blank && !(listItem && inList))) {
            boundary = start
            onBoundary?.(start)
          }
        }
        if (!indented) {
          if (LIST_ITEM.test(line)) inList = true
          else if (blank || HEADING.test(line) || wrapper) inList = false
        }
        blank = wrapper
        const open = FENCE.exec(line)
        if (open && !(open[1][0] === '`' && line.slice(open[0].length).includes('`'))) fence = open[1]
        else if (/^ {0,3}\$\$/.test(line) && (line.match(/\$\$/g) || []).length % 2) math = true
      }
      return boundary
    },
  }
}

/** Drops standalone wrapper-tag lines outside code fences; everything else stays literal. */
export function normalizeBlockMarkdown(text) {
  if (!text.includes('<')) return text
  let fence = null
  return text.split('\n').map(line => {
    const marker = FENCE.exec(line)
    if (fence) { if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null; return line }
    if (marker) { fence = marker[1]; return line }
    return WRAPPER_TAG.test(line) ? '' : line
  }).join('\n')
}

/**
 * The model-visible checkpoint wraps the summary: a short preamble, then
 * <compact_state>…</compact_state>. Returns the parts so the summary can be shown
 * as Markdown; text without the wrapper is returned unchanged as `body`.
 */
export function splitContinuationState(text) {
  const source = String(text || '')
  const match = /<compact_state>\s*([\s\S]*?)\s*<\/compact_state>/i.exec(source)
  if (!match) return { preamble: '', body: source, after: '' }
  return { preamble: source.slice(0, match.index).trim(), body: match[1], after: source.slice(match.index + match[0].length).trim() }
}

/**
 * render(markdown) -> sanitized html. update(text) returns what changed:
 * { reset, append, tail } — `append` is html for newly completed blocks (append once),
 * `tail` replaces the trailing block. Non-append edits start over.
 */
export function createIncrementalMarkdown(render, { liveWindow = false } = {}) {
  // Only the inert live preview may discard offscreen text. A restored snapshot or coalesced
  // update can contain a whole long summary: do not parse all its invisible blocks first.
  const recent = []
  const scan = () => createBlockScanner(liveWindow ? at => {
    recent.push(at)
    if (recent.length > 13) recent.shift()
  } : undefined)
  let source = '', committed = 0, scanner = scan()
  const metrics = { updates: 0, resets: 0, parsedChars: 0, stableChars: 0 }
  const parse = text => {
    // An unclosed fence or one very long list/line has no safe Markdown split. Show its last
    // few lines as literal text in the live window; the checkpoint retains the original in full.
    if (liveWindow && text.length > 4096) {
      const end = text.slice(-1536)
      metrics.parsedChars += end.length
      return '<pre>' + end.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</pre>'
    }
    metrics.parsedChars += text.length
    return text.trim() ? render(normalizeBlockMarkdown(text)) : ''
  }
  return {
    metrics,
    get committed() { return committed },
    update(next) {
      const text = String(next || '')
      metrics.updates++
      let reset = false
      if (!text.startsWith(source)) {
        reset = true; metrics.resets++
        committed = 0; recent.length = 0; scanner = scan()
      }
      source = text
      const boundary = scanner.scan(text)
      let append = ''
      if (boundary > committed) {
        const from = liveWindow && recent.length === 13 ? Math.max(committed, recent[0]) : committed
        append = parse(text.slice(from, boundary))
        metrics.stableChars += boundary - committed
        committed = boundary
      }
      return { reset, append, tail: parse(text.slice(committed)) }
    },
  }
}

/**
 * Trailing throttle: the first call runs at once, later calls coalesce into one run
 * per interval. The interval stretches when a run is slow (up to maxInterval).
 */
export function createRenderThrottle(run, { interval = 120, maxInterval = 600, now = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let timer, last = -Infinity, wait = interval, disposed = false
  function fire() {
    timer = undefined
    if (disposed) return
    const started = now()
    last = started
    run()
    wait = Math.min(maxInterval, Math.max(interval, (now() - started) * 4))
  }
  return {
    request() {
      if (disposed || timer !== undefined) return
      const delay = last + wait - now()
      if (delay <= 0) fire()
      else timer = setTimer(fire, delay)
    },
    flush() {
      if (timer === undefined || disposed) return
      clearTimer(timer)
      fire()
    },
    dispose() {
      disposed = true
      if (timer !== undefined) clearTimer(timer)
      timer = undefined
    },
    get pending() { return timer !== undefined },
  }
}
