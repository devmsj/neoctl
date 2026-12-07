// The agent-switch button's badge: how many subagents are still working (running or queued).
export const activeAgentCount = agents => agents.filter(task => task.status === 'running' || task.status === 'pending').length
export const agentCountText = count => count > 9 ? '9+' : String(count)
export const agentCountLabel = count => count > 0 ? `，${count} 个子代理运行中` : ''

// Badge box in CSS px relative to the 28px button: left edge fixed at x=20 so "9+" widens outward.
export const agentBadgeBox = count => ({ x: 20, y: -3, width: count > 9 ? 16 : 12, height: 12 })
// The notch cut into the 17px icon (viewBox 20, centred in the button): the badge grown by 1.5px,
// or a zero-size rect at the badge centre while closed so it opens and closes from there.
const SCALE = 20 / 17, ICON_OFFSET = (28 - 17) / 2, GAP = 1.5
const round = value => Math.round(value * 1000) / 1000
export function agentBadgeNotch(box, open) {
  const rect = open
    ? { x: box.x - GAP, y: box.y - GAP, width: box.width + GAP * 2, height: box.height + GAP * 2 }
    : { x: box.x + box.width / 2, y: box.y + box.height / 2, width: 0, height: 0 }
  return { x: round((rect.x - ICON_OFFSET) * SCALE), y: round((rect.y - ICON_OFFSET) * SCALE), width: round(rect.width * SCALE), height: round(rect.height * SCALE) }
}
