// Session tools grouped by the family the core reports (tool.group), and the mode changes one tap makes.
// A tool switched back to what the global setting says follows the global setting again instead of pinning it.

/** Groups in catalog order: { key, label, tools, on, total, state: 'on' | 'off' | 'mixed' | 'unavailable', custom }. */
export function groupTools(items = []) {
  const groups = new Map()
  for (const tool of items) {
    const key = tool.group?.key || 'other'
    if (!groups.has(key)) groups.set(key, { key, label: tool.group?.label || '其他', tools: [] })
    groups.get(key).tools.push(tool)
  }
  return [...groups.values()].map(group => {
    const usable = group.tools.filter(tool => tool.available !== false)
    const on = usable.filter(tool => tool.effectiveEnabled).length
    const state = !usable.length ? 'unavailable' : on === usable.length ? 'on' : on === 0 ? 'off' : 'mixed'
    return { ...group, on, total: usable.length, state, custom: group.tools.some(tool => tool.mode && tool.mode !== 'inherit') }
  })
}

const modeFor = (tool, enabled) => enabled === Boolean(tool.globallyEnabled) ? 'inherit' : enabled ? 'enabled' : 'disabled'

/** One tool flipped. */
export function toggleToolChanges(tool) {
  return tool.available === false ? {} : { [tool.name]: modeFor(tool, !tool.effectiveEnabled) }
}

/** A whole group: all on unless every usable tool already is, then all off. */
export function toggleGroupChanges(group) {
  const enable = group.state !== 'on'
  return Object.fromEntries(group.tools.filter(tool => tool.available !== false).map(tool => [tool.name, modeFor(tool, enable)]))
}

/** Back to the global settings: every listed tool follows them again. */
export function resetChanges(tools) {
  return Object.fromEntries(tools.filter(tool => tool.mode && tool.mode !== 'inherit').map(tool => [tool.name, 'inherit']))
}

/** The full override map the API takes, with changes applied. */
export function withChanges(items, changes) {
  return Object.fromEntries(items.map(tool => [tool.name, changes[tool.name] ?? tool.mode ?? 'inherit']))
}

/** The state the list shows at once, before the server answers. */
export function previewItems(items, changes) {
  return items.map(tool => {
    const mode = changes[tool.name]
    if (!mode) return tool
    const enabled = mode === 'inherit' ? Boolean(tool.globallyEnabled) : mode === 'enabled'
    return { ...tool, mode, effectiveEnabled: tool.available !== false && enabled }
  })
}
