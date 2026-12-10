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

/** An interval as a person says it: 每 30 秒 / 每 5 分钟 / 每 2 小时. */
const formatEvery = seconds => seconds < 60 ? `每 ${seconds} 秒` : seconds < 3600 ? `每 ${Math.round(seconds / 60)} 分钟` : `每 ${Math.round(seconds / 3600)} 小时`

/** How a repeating alarm runs: its interval, window end and probe command, in one short line. */
function scheduleText(alarm, now) {
  if (!alarm || !Number.isFinite(alarm.every) || alarm.every <= 0) return ''
  const until = alarm.until ? `至 ${formatWhen(alarm.until, now)}` : ''
  const probe = alarm.probe?.cmd ? `探测 ${alarm.probe.cmd}` : ''
  return [formatEvery(alarm.every), until, probe].filter(Boolean).join('，')
}

/** A result's first line is the conclusion for the list; the rest is detail. */
function splitResult(text) {
  const lines = String(text || '').split('\n').map(line => line.trim()).filter(Boolean)
  return { conclusion: lines[0] || '', detail: lines.slice(1).join('\n') }
}

function dutyItem(duty, now) {
  const status = STATUSES.has(duty?.status) ? duty.status : 'active'
  const next = earliest(duty?.alarms)
  const result = duty?.result?.text ? duty.result : null
  const { conclusion, detail } = splitResult(result?.text)
  // History starts with the current result; the detail shows it once, above the history.
  const history = (Array.isArray(duty?.history) ? duty.history : [])
    .filter(entry => entry?.text && !(result && entry.at === result.at && entry.text === result.text))
    .map(entry => ({ when: formatWhen(entry.at, now), text: entry.text }))
  const working = duty?.working === true, stale = !!duty?.stale, unscheduled = duty?.unscheduled === true
  // Right side: what the runtime knows for sure. A time when there is one; otherwise the fact that stands in for it.
  const value = stale ? '待更新' : working ? '进行中'
    : status === 'done' ? formatWhen(duty.updatedAt, now)
    : status === 'needs_user' ? formatWhen(result?.at || duty?.updatedAt, now)
    : next ? formatWhen(next.dueAt, now) : status === 'active' && unscheduled ? '未安排' : ''
  const valueTone = stale ? 'warn' : working ? 'live' : unscheduled && !next && status === 'active' ? 'faint' : ''
  // Second line: when the butler last recorded something, and its one-line conclusion. A duty that needs the user
  // puts that line in the ask block with the reply button instead; the rest of the result waits in the detail.
  const sub = status !== 'needs_user' && result ? { when: formatWhen(result.at, now), text: conclusion } : null
  const meta = [duty?.cadence?.trim(), scheduleText(next, now)].filter(Boolean)
  return {
    key: `duty:${duty?.id}`, kind: 'duty', id: duty?.id, title: duty?.title || duty?.id || '', status, value, valueTone, working,
    nextAt: next ? timeOf(next.dueAt) : Infinity, endedAt: timeOf(duty?.updatedAt) || 0,
    ask: status === 'needs_user' ? conclusion : '',
    sub, detail,
    meta, history, reply: true,
    requestLabel: status !== 'done' && duty?.id ? '停止托管' : '',
  }
}

function reminderItem(alarm, now) {
  const when = formatWhen(alarm?.dueAt, now)
  return {
    key: `alarm:${alarm?.wakeId}`, kind: 'reminder', id: alarm?.wakeId, title: alarm?.note?.trim() || '提醒', status: 'reminder',
    value: alarm?.status === 'queued' ? '即将唤醒' : when, valueTone: '', working: false, nextAt: timeOf(alarm?.dueAt), endedAt: 0,
    ask: '', sub: null, detail: '', meta: [`提醒 ${when}`, scheduleText(alarm, now)].filter(Boolean), history: [], reply: false,
    requestLabel: alarm?.wakeId ? '取消提醒' : '',
  }
}

function attentionItem(entry, now, canResume) {
  if (entry?.kind === 'user_paused') return {
    kind: entry.kind, label: '已暂停',
    // Continue lifts a pause; after a stop the next message does.
    text: canResume ? '已暂停，唤醒不会触发' : '已停止，发消息后唤醒才会继续', action: canResume ? 'resume' : 'compose', actionLabel: canResume ? '继续运行' : '写消息',
  }
  if (entry?.kind === 'persistent_error') {
    const since = timeOf(entry.since)
    const span = Number.isFinite(since) ? ` ${formatSpan(now - since)}` : ''
    return { kind: entry.kind, label: '唤醒连续出错', text: `唤醒连续出错${span}`, reason: entry.reason || '', action: 'configure', actionLabel: '打开模型设置' }
  }
  if (entry?.kind === 'wake_budget') return { kind: entry.kind, label: '唤醒已达上限', text: '一小时内唤醒已达上限，提醒会在额度恢复后继续', action: null, actionLabel: '' }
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
    const working = duties.filter(item => item.working && item.status !== 'done').length
    const stale = duties.filter(item => item.valueTone === 'warn').length
    if (working) parts.push({ text: `进行中 ${working}`, numeric: true })
    if (stale) parts.push({ text: `待更新 ${stale}`, numeric: true })
    if (Number.isFinite(nextAt)) parts.push({ text: `下次 ${formatWhen(nextAt, now)}`, numeric: true })
  }
  return { visible, tone, summary: { parts, more }, attention, groups, done }
}

/** One line for a screen reader: what the collapsed island shows. */
export function islandSummaryText(model) {
  return [...model.summary.parts.map(part => part.text), model.summary.more].filter(Boolean).join('，')
}
