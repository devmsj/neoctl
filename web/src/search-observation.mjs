// A web search reads like a results page: the query on top, then one entry per source with its title, where it
// lives and what it says. Works for current results and older records (highlights/text) alike.

function host(url) {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return '' }
}

/** The site and a short path, enough to recognise the page without the full URL. */
export function urlParts(url) {
  try {
    const parsed = new URL(url)
    const segments = parsed.pathname.split('/').filter(Boolean).map(segment => { try { return decodeURIComponent(segment) } catch { return segment } })
    const path = segments.length > 3 ? `…/${segments.slice(-2).join('/')}` : segments.join('/')
    return { host: parsed.hostname.replace(/^www\./, ''), path }
  } catch {
    return { host: '', path: '' }
  }
}

function legacySnippet(item) {
  const highlights = Array.isArray(item.highlights) ? item.highlights.filter(value => typeof value === 'string') : []
  const text = highlights.length ? highlights.join(' ') : typeof item.text === 'string' ? item.text : ''
  return text.replace(/\(\s*\[[^\]]*\]\([^)]*\)\s*\)/g, '').replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim()
}

export function searchView(line, phase) {
  if (line?.toolName !== 'web_search') return null
  const input = line.activity?.input || {}, result = line.observation || {}
  const query = typeof input.query === 'string' ? input.query : typeof result.query === 'string' ? result.query : ''
  const finished = !!line.titleStatus || phase === 'completed' || phase === 'failed'
  const results = (Array.isArray(result.results) ? result.results : []).filter(item => item && typeof item === 'object' && typeof item.url === 'string' && item.url).map(item => {
    const { host: site, path } = urlParts(item.url)
    return { title: (typeof item.title === 'string' && item.title.trim()) || site || item.url, url: item.url, host: site, path, snippet: typeof item.snippet === 'string' ? item.snippet : legacySnippet(item), published: typeof item.published === 'string' ? item.published.slice(0, 10) : '' }
  })
  const summary = typeof result.summary === 'string' ? result.summary : ''
  const error = !finished ? '' : (line.toolError || (typeof result.error === 'string' ? result.error : ''))
  return {
    mode: 'search', search: true, query, results, summary, error,
    pending: !finished && phase !== 'interrupted', draft: phase === 'generating', truncated: result.truncated === true,
    key: [line.id, phase, finished ? 1 : 0, results.length, summary.length, error.length].join(':'),
  }
}

export function searchViewSize(view) {
  return view?.search ? view.results.length + (view.summary ? 1 : 0) + (view.error ? 1 : 0) + (view.pending ? 1 : 0) : 0
}

export { host as searchHost }
