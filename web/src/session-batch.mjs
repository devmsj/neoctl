// Session manager batch deletion: time ranges and the wording of confirmations and results.
const DAY_MS = 86_400_000

export const SESSION_BATCH_RANGES = Object.freeze([
  { value: '7', label: '7 天前', days: 7 },
  { value: '30', label: '30 天前', days: 30 },
  { value: '90', label: '90 天前', days: 90 },
])

/** `YYYY-MM-DD` of a local date, for date inputs. */
export function localDateValue(date = new Date()) {
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Sessions last updated before this instant (epoch ms): a preset age, or the start (local midnight) of a chosen date. */
export function sessionBatchBefore(range, date, now = Date.now()) {
  const preset = SESSION_BATCH_RANGES.find(item => item.value === range)
  if (preset) return now - preset.days * DAY_MS
  if (range !== 'date') return undefined
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''))
  if (!match) return undefined
  const value = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime()
  return Number.isFinite(value) ? value : undefined
}

/** Sessions that will be left alone, as a clause: "运行中 1 个、已打开 2 个". */
export function sessionBatchSkips({ skippedRunning = 0, skippedOpen = 0 } = {}) {
  return [skippedRunning ? `运行中 ${skippedRunning} 个` : '', skippedOpen ? `已打开 ${skippedOpen} 个` : ''].filter(Boolean).join('、')
}

export function sessionBatchConfirmation(preview) {
  const skips = sessionBatchSkips(preview)
  return {
    title: `删除 ${preview.deletable} 个会话？`,
    message: `删除后无法恢复。${skips ? `将跳过${skips}。` : ''}`,
    confirmLabel: '确认删除',
    tone: 'danger',
  }
}

/** Nothing deletable: say why instead of asking. */
export function sessionBatchNothingMessage(preview) {
  const skips = sessionBatchSkips(preview)
  return preview.matched && skips ? `没有可删除的会话，已跳过${skips}` : '没有可删除的会话'
}

export function sessionBatchResultMessage(result) {
  const skipped = (result.skippedRunning || 0) + (result.skippedOpen || 0)
  return [
    `已删除 ${result.deleted || 0} 个会话`,
    skipped ? `跳过 ${skipped} 个` : '',
    result.failed ? `失败 ${result.failed} 个` : '',
  ].filter(Boolean).join('，')
}
