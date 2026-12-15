// Project folders of the session list. A project is a directory; a session belongs to the one equal to its primary
// working directory. The list shows the folders (expanded ones with their sessions), then the sessions in no
// project (/api/sessions?project=__none__). Which folders are open is kept per user, like the flag filter.
import { authStorageSuffix } from './auth-state.mjs'

/** /api/sessions?project= value for the sessions in no project. */
export const PROJECT_NONE = '__none__'
/** Sessions an expanded folder shows before its 更多 row. */
export const PROJECT_PREVIEW = 5

/** The last segment of a directory path: the default project name. */
export function projectBaseName(path) {
  const raw = String(path || '').trim(), trimmed = raw.replace(/[\\/]+$/, '')
  return trimmed.split(/[\\/]/).filter(Boolean).at(-1) || raw
}

const STORAGE_KEY = 'neoctl-web.sessionProjectsOpen.v1'
export function loadOpenProjects(storage = globalThis.localStorage) {
  try {
    const value = JSON.parse(storage?.getItem(STORAGE_KEY + authStorageSuffix()) || '[]')
    return Array.isArray(value) ? value.filter(item => typeof item === 'string' && item) : []
  } catch { return [] }
}
export function saveOpenProjects(paths, storage = globalThis.localStorage) {
  try {
    const key = STORAGE_KEY + authStorageSuffix(), list = [...new Set(paths)].filter(Boolean)
    if (list.length) storage?.setItem(key, JSON.stringify(list))
    else storage?.removeItem(key)
  } catch { /* Private mode or full storage: the folders stay open for this page only. */ }
}

/**
 * Where a dragged session can land: a project folder other than its own (`path`), or the ungrouped area
 * (PROJECT_NONE) when it is in a project. '' when nothing under the pointer takes it.
 */
export function projectDropTarget(element, fromProject) {
  const folder = element?.closest?.('[data-drop-project]')
  if (folder) return folder.dataset.dropProject === fromProject ? '' : folder.dataset.dropProject
  return fromProject && element?.closest?.('[data-drop-loose]') ? PROJECT_NONE : ''
}
