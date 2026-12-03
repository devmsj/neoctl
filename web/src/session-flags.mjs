// Session flags: one per session, from a fixed set the server also validates. Colors are CSS variables
// (split.css) with day and night values; names appear only in tooltips and accessible labels.
export const SESSION_FLAGS = Object.freeze([
  { id: 'red', name: '紧急' },
  { id: 'orange', name: '待跟进' },
  { id: 'green', name: '已完成' },
  { id: 'blue', name: '参考' },
  { id: 'purple', name: '想法' },
  { id: 'gray', name: '稍后' },
])
export const isSessionFlag = value => SESSION_FLAGS.some(flag => flag.id === value)
export const flagColor = id => isSessionFlag(id) ? `var(--session-flag-${id})` : 'transparent'
export const flagName = id => SESSION_FLAGS.find(flag => flag.id === id)?.name || ''
