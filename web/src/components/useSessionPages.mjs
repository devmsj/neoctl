import { nextTick, ref } from 'vue'
import { sessionKey as key } from '../session-recency.mjs'

const PAGE_SIZE = 10
// Everything loaded comes back in one request when it fits the server's page size limit.
const MAX_PAGE_SIZE = 100

/**
 * One infinitely scrolled list of the sidebar (sessions or butlers). Pages are appended as the end comes into view
 * and refreshed in place: background titles and new sessions show without reopening the app, and refreshing keeps
 * the scroll and the pagination.
 * load({ page, pageSize, q, flag, signal }) -> { sessions, total, totalPages, page }; params() -> { q, flag };
 * merge(items) adds what only this page knows (the open session); viewport is the scrolling element's ref.
 */
export function useSessionPages({ load, params, merge = items => items, viewport }) {
  const rows = ref([]), loading = ref(false), error = ref(''), finished = ref(false)
  let page = 0, version = 0, controller, debounce, refreshing = false, refreshQueued = false, disposed = false

  function nearEnd() {
    const el = viewport.value
    return el && el.clientHeight > 0 && el.scrollHeight - el.clientHeight - el.scrollTop <= 4
  }
  function checkEnd() { if (nearEnd() && !error.value) void more() }
  async function more() {
    if (disposed || loading.value || refreshing || finished.value) return
    loading.value = true; error.value = ''
    const request = version, nextPage = page + 1
    controller = new AbortController()
    try {
      const result = await load({ page: nextPage, pageSize: PAGE_SIZE, ...params(), signal: controller.signal })
      if (disposed || request !== version) return
      const batch = Array.isArray(result.sessions) ? result.sessions : []
      const known = new Set(rows.value.map(key))
      rows.value = merge([...rows.value, ...batch.filter(item => { const id = key(item); if (known.has(id)) return false; known.add(id); return true })])
      page = nextPage
      finished.value = batch.length === 0 || (Number.isFinite(result.totalPages) ? nextPage >= result.totalPages : nextPage * PAGE_SIZE >= (result.total ?? batch.length)) || (result.page && result.page < nextPage)
    } catch (cause) {
      if (request === version && cause.name !== 'AbortError') error.value = '加载失败，重试'
    } finally {
      if (request === version && !disposed) { loading.value = false; await nextTick(); checkEnd() }
    }
  }
  async function refresh({ force = false } = {}) {
    if (disposed || !page || (!force && document.hidden)) return
    // Asked while busy (a deletion, a new session): run once more afterwards instead of dropping the request.
    if (loading.value || refreshing) { refreshQueued = refreshQueued || force; return }
    refreshing = true
    const request = version, loadedPages = page
    controller = new AbortController()
    try {
      const batches = []
      let last
      if (loadedPages * PAGE_SIZE <= MAX_PAGE_SIZE) {
        last = await load({ page: 1, pageSize: loadedPages * PAGE_SIZE, ...params(), signal: controller.signal })
        if (disposed || request !== version) return
        batches.push(...(last.sessions || []))
      } else {
        for (let n = 1; n <= loadedPages; n++) {
          last = await load({ page: n, pageSize: PAGE_SIZE, ...params(), signal: controller.signal })
          if (disposed || request !== version) return
          batches.push(...(last.sessions || []))
          if (last.totalPages && n >= last.totalPages) break
        }
      }
      const unique = [...new Map(batches.map(item => [key(item), item])).values()]
      rows.value = merge(unique)
      const total = Number.isFinite(last?.total) ? last.total : undefined
      page = Math.max(1, Math.min(loadedPages, Math.ceil(unique.length / PAGE_SIZE)))
      finished.value = total !== undefined ? unique.length >= total : unique.length < loadedPages * PAGE_SIZE
    } catch { /* Keep the last usable list on transient refresh failures. */ }
    finally {
      if (request === version) {
        refreshing = false
        if (refreshQueued) { refreshQueued = false; void refresh({ force: true }) }
        await nextTick(); checkEnd()
      }
    }
  }
  /** Start over from the first page (a different list: another filter or owner). */
  function reset() {
    version++; controller?.abort(); clearTimeout(debounce)
    rows.value = []; page = 0; finished.value = false; error.value = ''; loading.value = false; refreshing = false
    if (viewport.value) viewport.value.scrollTop = 0
    void more()
  }
  /** The search text changed: start over once typing pauses. */
  function search() {
    version++; controller?.abort(); clearTimeout(debounce)
    loading.value = true; error.value = ''
    debounce = setTimeout(reset, 250)
  }
  /** Another view of the data changed (new session, deletion, replacement): update in place, keep the scroll. */
  function changed() { if (page) void refresh({ force: true }); else reset() }
  /** A session is gone (deleted here): drop its row now; the next refresh confirms or restores it. */
  function forget(sessionId) { rows.value = rows.value.filter(item => item.sessionId !== sessionId) }
  function dispose() { disposed = true; version++; controller?.abort(); clearTimeout(debounce) }
  return { rows, loading, error, finished, more, refresh, reset, search, changed, forget, checkEnd, dispose }
}
