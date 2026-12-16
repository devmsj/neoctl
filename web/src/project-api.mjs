// Projects on the runtime: list, create, rename, remove (ungroup), and moving a session into one. The host passes
// its runtime-scoped helpers: get(path) -> parsed JSON body, post(path, body) -> parsed JSON body; both throw on
// failure ({ ok: false, errorCode, error }), so callers show error.message.

function project(value) {
  if (!value || typeof value.path !== 'string' || !value.path) return null
  return {
    path: value.path,
    name: String(value.name || '').trim() || value.path,
    sessionCount: Math.max(0, Number(value.sessionCount) || 0),
    updatedAt: value.updatedAt || null,
  }
}

export function createProjectApi({ get, post }) {
  return {
    /** { projects: [{ path, name, sessionCount, updatedAt }] by recent activity, ungroupedCount }; null from a runtime without projects. */
    async list() {
      const body = await get('/api/projects')
      if (!Array.isArray(body?.projects)) return null
      return {
        projects: body.projects.map(project).filter(Boolean),
        ungroupedCount: Math.max(0, Number(body?.ungroupedCount) || 0),
      }
    },
    /** name is optional: the server defaults it to the folder's name. */
    async create({ path, name = '' }) {
      const trimmed = String(name || '').trim()
      const body = await post('/api/projects', trimmed ? { path, name: trimmed } : { path })
      return project(body?.project)
    },
    async rename(path, name) {
      const body = await post('/api/projects/rename', { path, name })
      return project(body?.project)
    },
    /** Ungroups only: the folder and its sessions stay. */
    async remove(path) {
      await post('/api/projects/remove', { path })
      return true
    },
    /** -> { sessionId, project } (the session may get a new id). A running session moves at once in the list; its directory switches when idle. */
    async move(sessionId, projectPath) {
      const body = await post('/api/sessions/move', { sessionId, project: projectPath })
      return { sessionId: body?.sessionId || sessionId, project: body?.project ?? projectPath }
    },
  }
}
