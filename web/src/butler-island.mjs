// The duty island of a butler session: what GET /api/butler/overview says, in the order a person reads it.
// Collapsed it says one thing (the most important); open, every duty is one line with one value on the right, and
// only a duty that needs the user speaks without being asked. Duty text is the butler's own words, shown verbatim.

const DAY = 86_400_000
const pad = value => String(value).padStart(2, '0')
const timeOf = value => typeof value === 'number' ? value : Date.parse(value || '')

/** A moment as a person says it: 09:30 today, 明天 09:30, 昨天 23:50, otherwise 12-8 09:30. */
export function formatWhen(value, now = Date.now()) {
  const time = timeOf(value)
  if (!Number.isFinite(time)) return ''
  const date = new Date(time)
  const day = Math.round((new Date(time).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / DAY)
  const prefix = day === 0 ? '' : day === 1 ? '明天 ' : day === -1 ? '昨天 ' : `${date.getMonth() + 1}-${date.getDate()} `
  return `${prefix}${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** How long something has lasted, in whole units. */
export function formatSpan(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 1) return '不到 1 分钟'
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours} 小时` : `${Math.floor(hours / 24)} 天`
}

const STATUSES = new Set(['active', 'needs_user', 'paused', 'done'])
const earliest = alarms => [...(Array.isArray(alarms) ? alarms : [])]
  .filter(alarm => Number.isFinite(timeOf(alarm?.dueAt)))
  .sort((a, b) => timeOf(a.dueAt) - timeOf(b.dueAt))[0] || null

function dutyItem(duty, now) {
  const status = STATUSES.has(duty?.status) ? duty.status : 'active'
  const next = earliest(duty?.alarms)
  const result = duty?.result?.text ? duty.result : null
  // History starts with the current result; the detail shows it once, above the history.
  const history = (Array.isArray(duty?.history) ? duty.history : [])
    .filter(entry => entry?.text && !(result && entry.at === result.at && entry.text === result.text))
    .slice(0, 2).map(entry => ({ when: formatWhen(entry.at, now), text: entry.text }))
  const value = status === 'needs_user' ? '需要你' : status === 'paused' ? '已暂停'
    : status === 'done' ? formatWhen(duty.updatedAt, now) : next ? formatWhen(next.dueAt, now) : '—'
  // The value shows the next wake only for an active duty; the others say it in their detail.
  const meta = [duty?.cadence?.trim(), next && status !== 'active' && status !== 'done' ? `下次唤醒 ${formatWhen(next.dueAt, now)}` : ''].filter(Boolean).join('，')
  return {
    key: `duty:${duty?.id}`, kind: 'duty', id: duty?.id, title: duty?.title || duty?.id || '', status, value,
    nextAt: next ? timeOf(next.dueAt) : Infinity, endedAt: timeOf(duty?.updatedAt) || 0,
    ask: status === 'needs_user' ? result?.text || '' : '',
    result: status === 'needs_user' ? '' : result?.text || '',
    meta, history, reply: true,
    cancel: status !== 'done' && next ? { wakeId: next.wakeId, label: '取消下次唤醒' } : null,
  }
}

function reminderItem(alarm, now) {
  const when = formatWhen(alarm?.dueAt, now)
  return {
    key: `alarm:${alarm?.wakeId}`, kind: 'reminder', id: alarm?.wakeId, title: alarm?.note?.trim() || '提醒', status: 'reminder',
    value: alarm?.status === 'queued' ? '即将唤醒' : when, nextAt: timeOf(alarm?.dueAt), endedAt: 0,
    ask: '', result: '', meta: `提醒，${when}`, history: [], reply: false,
    cancel: alarm?.wakeId ? { wakeId: alarm.wakeId, label: '取消提醒' } : null,
  }
}

function attentionItem(entry, now, canResume) {
  if (entry?.kind === 'user_paused') return {
    kind: entry.kind, label: '已暂停',
    // Continue lifts a pause; after a stop the next message does.
    text: canResume ? '已暂停，唤醒不会触发' : '已停止，发消息后唤醒才会继续', action: 'resume', actionLabel: canResume ? '恢复' : '写消息',
  }
  if (entry?.kind === 'persistent_error') {
    const since = timeOf(entry.since)
    const span = Number.isFinite(since) ? ` ${formatSpan(now - since)}` : ''
    return { kind: entry.kind, label: '唤醒连续出错', text: `唤醒连续出错${span}`, reason: entry.reason || '', action: 'configure', actionLabel: '模型配置' }
  }
  // Kinds added later (decisions waiting for the user) still show, with what the server said.
  return { kind: String(entry?.kind || 'attention'), label: '需要处理', text: entry?.reason || '需要处理', action: null, actionLabel: '' }
}

const byNext = (a, b) => a.nextAt - b.nextAt

/**
 * @param {{ duties?: object[], upcoming?: object[], attention?: object[] } | null} overview
 * @param {{ now?: number, canResume?: boolean }} [options]
 */
export function butlerIslandModel(overview, { now = Date.now(), canResume = false } = {}) {
  const duties = (Array.isArray(overview?.duties) ? overview.duties : []).map(duty => dutyItem(duty, now))
  const reminders = (Array.isArray(overview?.upcoming) ? overview.upcoming : []).map(alarm => reminderItem(alarm, now)).sort(byNext)
  const attention = (Array.isArray(overview?.attention) ? overview.attention : []).map(entry => attentionItem(entry, now, canResume))
  const status = value => duties.filter(item => item.status === value).sort(byNext)
  const needs = status('needs_user')
  // Groups are told apart by their order and a hairline: needs you, on duty, paused, other reminders.
  const groups = [needs, status('active'), status('paused'), reminders].filter(group => group.length)
  const done = status('done').sort((a, b) => b.endedAt - a.endedAt)
  const visible = duties.length + reminders.length + attention.length > 0

  let tone = 'calm', parts, more = ''
  if (attention.length) {
    tone = 'warn'
    parts = [{ text: attention[0].label, strong: true }]
  } else if (needs.length) {
    tone = 'attn'
    parts = [{ text: '需要你', strong: true }, { text: needs[0].title, title: true }]
    if (needs.length > 1) more = `+${needs.length - 1}`
  } else {
    const open = duties.length - done.length
    // The next wake of the session: any alarm still set (a finished duty's alarm also wakes the butler).
    const nextAt = Math.min(...duties.flatMap(item => Number.isFinite(item.nextAt) ? [item.nextAt] : []), ...reminders.map(item => item.nextAt).filter(Number.isFinite))
    parts = [{ text: open ? `${open} 项值守` : reminders.length ? `${reminders.length} 项提醒` : `已结束 ${done.length}` }]
    if (Number.isFinite(nextAt)) parts.push({ text: `下次 ${formatWhen(nextAt, now)}`, numeric: true })
  }
  return { visible, tone, summary: { parts, more }, attention, groups, done }
}

/** One line for a screen reader: what the collapsed island shows. */
export function islandSummaryText(model) {
  return [...model.summary.parts.map(part => part.text), model.summary.more].filter(Boolean).join('，')
}
