import test from 'node:test'
import assert from 'node:assert/strict'
import { SESSION_BATCH_RANGES, localDateValue, sessionBatchBefore, sessionBatchConfirmation, sessionBatchNothingMessage, sessionBatchResultMessage, sessionBatchSkips } from '../src/session-batch.mjs'

const DAY = 86_400_000

test('batch ranges: preset ages from a fixed anchor, or the local start of a chosen date', () => {
  const now = Date.UTC(2026, 11, 4, 7, 0, 0)
  assert.deepEqual(SESSION_BATCH_RANGES.map(range => range.value), ['7', '30', '90'])
  assert.equal(sessionBatchBefore('7', '', now), now - 7 * DAY)
  assert.equal(sessionBatchBefore('90', '2026-01-01', now), now - 90 * DAY)
  assert.equal(sessionBatchBefore('date', '2026-11-01', now), new Date(2026, 10, 1).getTime())
  for (const [range, date] of [['date', ''], ['date', '2026/11/01'], ['date', 'garbage'], ['other', '2026-11-01'], [undefined, undefined]]) assert.equal(sessionBatchBefore(range, date, now), undefined)
  assert.equal(localDateValue(new Date(2026, 0, 5)), '2026-01-05')
})

test('batch wording: confirmation counts, skipped sessions and results stay short', () => {
  assert.equal(sessionBatchSkips({ skippedRunning: 1, skippedOpen: 2 }), '运行中 1 个、已打开 2 个')
  assert.equal(sessionBatchSkips({}), '')
  assert.deepEqual(sessionBatchConfirmation({ deletable: 12, skippedRunning: 1, skippedOpen: 0 }), { title: '删除 12 个会话？', message: '删除后无法恢复。将跳过运行中 1 个。', confirmLabel: '确认删除', tone: 'danger' })
  assert.equal(sessionBatchConfirmation({ deletable: 3 }).message, '删除后无法恢复。')
  assert.equal(sessionBatchNothingMessage({ matched: 2, skippedOpen: 2 }), '没有可删除的会话，已跳过已打开 2 个')
  assert.equal(sessionBatchNothingMessage({ matched: 0 }), '没有可删除的会话')
  assert.equal(sessionBatchResultMessage({ deleted: 5 }), '已删除 5 个会话')
  assert.equal(sessionBatchResultMessage({ deleted: 5, skippedRunning: 1, skippedOpen: 1, failed: 2 }), '已删除 5 个会话，跳过 2 个，失败 2 个')
})
