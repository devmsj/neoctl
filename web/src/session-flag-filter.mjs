// The session list can show only flagged sessions: one flag, or any flag. The server filters the pages
// (/api/sessions?flag=); the client applies the same rule to flags changed since the page was loaded.
import { authStorageSuffix } from './auth-state.mjs'
import { flagName, isSessionFlag } from './session-flags.mjs'

export const FLAG_FILTER_ANY = 'any'
export const isFlagFilter = value => value === FLAG_FILTER_ANY || isSessionFlag(value)
/** '' (no filter) or a valid filter. */
export const normalizeFlagFilter = value => isFlagFilter(value) ? value : ''
export function matchesFlagFilter(flag, filter) {
  if (!filter) return true
  return filter === FLAG_FILTER_ANY ? isSessionFlag(flag) : flag === filter
}
export const flagFilterLabel = filter => filter === FLAG_FILTER_ANY ? '已标记' : flagName(filter) || '全部'

const STORAGE_KEY = 'neoctl-web.sessionFlagFilter.v1'
/** Per user when accounts are isolated, like the other view preferences. */
export function loadFlagFilter(storage = globalThis.localStorage) {
  try { return normalizeFlagFilter(storage?.getItem(STORAGE_KEY + authStorageSuffix())) } catch { return '' }
}
export function saveFlagFilter(filter, storage = globalThis.localStorage) {
  try {
    const key = STORAGE_KEY + authStorageSuffix()
    if (normalizeFlagFilter(filter)) storage?.setItem(key, filter)
    else storage?.removeItem(key)
  } catch { /* Private mode or full storage: the choice lasts for this page only. */ }
}
