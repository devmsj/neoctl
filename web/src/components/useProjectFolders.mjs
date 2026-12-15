import { reactive, ref, watch } from 'vue'
import { PROJECT_PREVIEW, loadOpenProjects, saveOpenProjects } from '../session-projects.mjs'
import { sessionKey as key } from '../session-recency.mjs'

const MAX_PAGE_SIZE = 100

/**
 * The project folders of the session list: which are open (kept per user), and each open folder's sessions
 * (/api/sessions?project=<path>): the first PROJECT_PREVIEW, all of them after 更多. While a search or flag filter
 * is active every folder loads (filtered), so the list can show just the folders with matches.
 * load({ page, pageSize, q, flag, project, signal }) -> list page; params() -> { q, flag };
 * projects() -> [{ path }]; enabled() -> whether folders are shown; filtering() -> whether a filter is active.
 */
export function useProjectFolders({ load, params, projects, enabled, filtering }) {
  const open = ref(new Set(loadOpenProjects()))
  /** path -> { rows, total, wanted, loaded, loading, version } */
  const bodies = reactive({})
  let generation = 0
  // Always the reactive entry (not the plain object assigned), so loading updates the list.
  function body(path) {
    if (!bodies[path]) bodies[path] = { rows: [], total: 0, wanted: PROJECT_PREVIEW, loaded: false, loading: false, version: 0 }
    return bodies[path]
  }

  async function fetchBody(path, wanted) {
    const state = body(path)
    if (wanted !== undefined) state.wanted = Math.max(PROJECT_PREVIEW, wanted)
    const version = ++state.version, run = generation
    state.loading = true
    try {
      const rows = [], seen = new Set(), size = Math.min(MAX_PAGE_SIZE, state.wanted)
      let total = 0
      for (let page = 1; rows.length < state.wanted; page++) {
        const result = await load({ page, pageSize: size, ...params(), project: path })
        if (version !== state.version || run !== generation) return
        const batch = Array.isArray(result?.sessions) ? result.sessions : []
        for (const item of batch) { const id = key(item); if (!seen.has(id)) { seen.add(id); rows.push(item) } }
        total = Number.isFinite(result?.total) ? result.total : rows.length
        if (!batch.length || rows.length >= total || (result?.totalPages && page >= result.totalPages)) break
      }
      Object.assign(state, { rows, total: Math.max(total, rows.length), loaded: true })
    } catch { /* Keep the last rows on a transient failure; the next refresh tries again. */ }
    finally { if (version === state.version) state.loading = false }
  }

  const isOpen = path => filtering() || open.value.has(path)
  const wanted = () => enabled() ? projects().map(project => project.path).filter(isOpen) : []
  function setOpen(path, value) {
    const next = new Set(open.value)
    if (value) next.add(path); else next.delete(path)
    open.value = next
    saveOpenProjects([...next])
    if (value && !bodies[path]?.loaded) void fetchBody(path)
  }
  /** Click on a folder: open or close it (a filter keeps folders with matches open). */
  function toggle(path) { if (!filtering()) setOpen(path, !open.value.has(path)) }
  function expand(path) { if (!open.value.has(path)) setOpen(path, true) }
  /** 更多 n 个: the rest of the folder. */
  function showAll(path) { void fetchBody(path, body(path).total) }
  /** Reload what is shown, keeping each folder's length. */
  function refresh() { for (const path of wanted()) void fetchBody(path) }
  /** The filter changed: every folder starts over. */
  function reset() {
    generation++
    for (const path of Object.keys(bodies)) delete bodies[path]
    refresh()
  }
  function forget(sessionId) {
    for (const state of Object.values(bodies)) state.rows = state.rows.filter(item => item.sessionId !== sessionId)
  }
  // Folders appearing (projects loaded, a folder opened elsewhere, a filter) load once.
  watch(() => wanted().join('\n'), () => {
    for (const path of wanted()) if (!bodies[path]?.loaded && !bodies[path]?.loading) void fetchBody(path)
  }, { immediate: true })
  return { open, bodies, isOpen, toggle, expand, showAll, refresh, reset, forget }
}
