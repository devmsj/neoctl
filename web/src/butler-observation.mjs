import { formatSpan, formatWhen } from './butler-island.mjs'

const tools = new Set(['wake_me', 'cancel_wake', 'list_wakes', 'duty_set', 'duty_list', 'duty_remove'])
const dutyStates = new Map(Object.entries({ active: '值守中', needs_user: '需要你', paused: '已暂停', done: '已结束' }))
const wakeStates = new Map(Object.entries({ scheduled: '待唤醒', pending: '等待送达', fired: '已唤醒', missed: '已错过', cancelled: '已取消' }))
const text = value => typeof value === 'string' ? value.trim() : ''

// Scalar results deliberately contain keys instead of repeating titles/notes. Join against successful calls
// earlier in *this* transcript, never current island state or a later incarnation of a removed duty.
export function withButlerContext(line, lines) {
  if (!['wake_me', 'cancel_wake', 'duty_set', 'duty_remove'].includes(line?.toolName)) return line
  const r = line.observation || {}, p = line.activity?.input || {}
  const dutyId = line.toolName === 'wake_me' ? r.taskKey || p.duty : p.id || r.id
  const wakeId = line.toolName === 'cancel_wake' ? p.wakeId || r.wakeId : null
  let title = text(p.title), note = text(p.note), resultText = text(p.result)
  const needsDuty = () => dutyId && (!title || (line.toolName === 'duty_set' && !resultText))
  if (!needsDuty() && !wakeId) return line
  for (let i = lines.findIndex(item => item.id === line.id) - 1; i >= 0; i--) {
    const old = lines[i]
    if (old.titleStatus !== 'success') continue
    const result = old.observation || {}, input = old.activity?.input || {}
    if (dutyId) {
      if (old.toolName === 'duty_remove' && (result.id || input.id) === dutyId) break
      if (old.toolName === 'duty_list' && Array.isArray(result.duties)) {
        const duty = result.duties.find(d => d.id === dutyId)
        title ||= text(duty?.title)
        resultText ||= text(duty?.result)
        break
      }
      if (old.toolName === 'duty_set' && (result.id || input.id) === dutyId) {
        title ||= text(input.title)
        resultText ||= text(input.result)
      }
    }
    if (wakeId) {
      if (old.toolName === 'wake_me' && result.wakeId === wakeId) note = text(input.note)
      if (old.toolName === 'list_wakes') note = text(result.wakes?.find(w => w.wakeId === wakeId)?.note)
    }
    if (!needsDuty() && (!wakeId || note)) break
  }
  return title || note || resultText ? { ...line, butlerContext: { title, note, resultText } } : line
}

function warning(count) {
  return count > 0 ? `还有 ${count} 个关联唤醒仍会触发，如不再需要，请另行取消。` : ''
}
function scheduleTime(line, p, r) {
  const due = r.dueAt || p.at, time = formatWhen(due)
  const delay = p.after > 0 ? p.after * 1000 : Date.parse(due) - Date.parse(line.timing?.startedAt)
  if (delay > 0) return [time, `设定后${formatSpan(delay)}`].filter(Boolean).join('，')
  const delta = Date.parse(due) - Date.now()
  return Number.isFinite(delta) ? `${time}（${formatSpan(Math.abs(delta))}${delta >= 0 ? '后' : '前'}）` : time
}
const dutyRow = (r, title) => ({ title: title || '值守事项', status: dutyStates.get(r.status), detail: text(r.result) })

export function butlerView(line, phase) {
  if (!tools.has(line.toolName)) return null
  // A failed, interrupted or still-streaming action must not read like a successful state change.
  const p = line.activity?.input || {}, r = line.observation || {}, ctx = line.butlerContext || {}
  if (phase === 'failed' || line.kind === 'error') return { mode: 'text', text: line.toolError || '工具执行失败' }
  if (phase !== 'completed') return { mode: 'text', text: text(p.title) || text(p.note) }
  let rows = [], footer = ''
  switch (line.toolName) {
    case 'wake_me':
      rows = [{ title: text(p.note) || '唤醒提醒', meta: scheduleTime(line, p, r), detail: ctx.title ? `关联值守：${ctx.title}` : '' }]; break
    case 'cancel_wake':
      rows = [{ title: ctx.note || '唤醒提醒', status: '已取消', meta: formatWhen(r.dueAt) }]; break
    case 'list_wakes':
      if (Array.isArray(r.wakes)) {
        rows = r.wakes.map(w => ({ title: w.worker ? '检查子任务进展' : text(w.note) || '唤醒提醒', status: wakeStates.get(w.status), meta: formatWhen(w.dueAt) }))
        footer = r.more > 0 ? `还有 ${r.more} 条较早的唤醒记录` : rows.length ? '' : '暂无唤醒记录'
      }
      break
    case 'duty_set':
      rows = [dutyRow({ status: r.status || p.status, result: p.result || ctx.resultText }, text(p.title) || ctx.title)]
      footer = warning(r.remaining); break
    case 'duty_list':
      if (Array.isArray(r.duties)) {
        rows = r.duties.map(d => dutyRow(d, text(d.title)))
        if (!rows.length) footer = '暂无值守事项'
      }
      break
    case 'duty_remove':
      rows = [{ title: ctx.title || '值守事项', status: '已删除' }]; footer = warning(r.remaining); break
  }
  if (!rows.length && !footer) footer = '未记录可显示的摘要'
  return { mode: 'butler', rows, footer, key: JSON.stringify([rows, footer]) }
}
