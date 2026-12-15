const choices = [
  { title: '暂停', hint: '可继续', path: '/api/run/pause' },
  { title: '停止', hint: '子代理继续', path: '/api/interrupt' },
  { title: '全部停止', hint: '含子代理', path: '/api/run/stop-all' },
]

export function runMenuItems(backgroundTasks) {
  // This snapshot list excludes terminal tasks; other task-store jobs can also have kind 'agent'.
  return backgroundTasks.some(task => task.kind === 'agent' && (!task.type || task.type === 'agent'))
    ? choices : choices.slice(0, 2)
}

// Horizontal slice of the triangle from the last button point to the menu's near edge: its bottom edge for a
// menu above the button, its top edge for one below.
export function inMenuTriangle(point, origin, menu) {
  if (!origin || !menu) return false
  const below = Number.isFinite(menu.top) && menu.top > origin.y
  const edge = below ? menu.top : menu.bottom
  if (!below && menu.bottom >= origin.y) return false
  const fraction = (point.y - origin.y) / (edge - origin.y)
  return fraction >= 0 && fraction <= 1
    && point.x >= origin.x + fraction * (menu.left - origin.x)
    && point.x <= origin.x + fraction * (menu.right - origin.x)
}
