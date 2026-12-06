import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activityPurpose, activityContent } from '../src/tool-activity.mjs'
import { withButlerContext } from '../src/butler-observation.mjs'
import { toolIcons } from '../src/tool-icons.mjs'

const call = (id, toolName, input, observation) => ({ id, toolName, activity: { input }, titleStatus: 'success', observation, text: 'ok\n{"wakeId":"opaque-wake"}' })
const view = (line, lines = []) => activityContent(withButlerContext(line, lines))
const key = 'opaque-duty', wakeId = 'opaque-wake'
const started = call(1, 'duty_set', { id: key, title: '花园', result: '已浇水' }, { id: key, status: 'active' })
const wake = call(2, 'wake_me', { after: 600, note: 'Review flowers.', duty: key }, { wakeId, taskKey: key, dueAt: '2026-12-10T18:15:00Z' })
const cancel = call(3, 'cancel_wake', { wakeId }, { wakeId, dueAt: wake.observation.dueAt })
const removed = call(4, 'duty_remove', { id: key }, { id: key, removed: true, remaining: 2 })
const calls = [started, wake, cancel, removed]
test('descriptions win over safe Chinese fallback labels and opaque result subjects', () => {
  for (const [toolName, label] of Object.entries({ wake_me: '设定唤醒', cancel_wake: '取消唤醒', list_wakes: '查看唤醒', duty_set: '更新值守', duty_list: '查看值守', duty_remove: '删除值守' })) {
    for (const phase of ['generating', 'running', 'completed', 'failed']) {
      const line = { toolName, toolDisplay: { subject: key }, activity: { input: {}, phase } }
      assert.equal(activityPurpose(line), label)
      line.activity.input.description = '查看今天的花园'
      assert.equal(activityPurpose(line), '查看今天的花园')
    }
    assert.ok(toolIcons[toolName])
  }
})
test('scalar observations recover titles and notes as of that call, not from future, failed or removed records', () => {
  const failed = { ...started, id: 0, titleStatus: 'failure', activity: { input: { id: key, title: '错误标题' } } }
  const history = [started, failed, ...calls.slice(1)]
  assert.equal(view(started, history).rows[0].detail, '已浇水')
  const patch = call(8, 'duty_set', { id: key, status: 'done' }, { id: key, status: 'done' })
  assert.deepEqual(view(patch, [started, patch]).rows, [{ title: '花园', status: '已结束', detail: '已浇水' }])
  assert.equal(view(wake, history).rows[0].detail, '关联值守：花园')
  assert.match(view(wake, history).rows[0].meta, /设定后10 分钟/)
  const absolute = call(9, 'wake_me', { at: '2020-01-01T08:45:00Z' }, { dueAt: '2020-01-01T08:45:00Z' })
  assert.match(view({ ...absolute, timing: { startedAt: '2020-01-01T08:00:00Z' } }).rows[0].meta, /设定后45 分钟/)
  assert.match(view(absolute).rows[0].meta, /天前/)
  assert.equal(view(cancel, history).rows[0].title, 'Review flowers.')
  assert.equal(view(removed, history).rows[0].title, '花园')
  assert.match(view(removed, history).footer, /2 个关联唤醒仍会触发/)
  for (const l of calls) assert.doesNotMatch(JSON.stringify(view(l, calls)), /opaque-|wakeId|taskKey|sessionId/)
  assert.equal(view(wake, [wake, started]).rows[0].detail, '')
  assert.equal(view(wake, [started, removed, wake]).rows[0].detail, '')
  assert.equal(view(cancel, [cancel]).rows[0].title, '唤醒提醒')
})
test('list snapshots can supply previous titles/notes; lists distinguish unavailable results from empty collections', () => {
  const list = call(5, 'duty_list', {}, { duties: ['active', 'needs_user', 'paused', 'done'].map(status => ({ id: key, title: '花园', status, result: '已浇水' })) })
  assert.deepEqual(view(list).rows.map(x => x.status), ['值守中', '需要你', '已暂停', '已结束'])
  assert.equal(view(removed, [list, removed]).rows[0].title, '花园')
  const alarms = call(6, 'list_wakes', {}, { wakes: [{ wakeId, note: 'Review flowers.', status: 'pending' }, { worker: true, status: 'fired' }], more: 1 })
  assert.deepEqual(view(alarms).rows.map(x => [x.title,x.status]), [['Review flowers.', '等待送达'], ['检查子任务进展', '已唤醒']])
  assert.equal(view(cancel, [alarms, cancel]).rows[0].title, 'Review flowers.')
  assert.match(view(alarms).footer, /还有 1 条/)
  for (const [tool, field] of [['duty_list', 'duties'], ['list_wakes', 'wakes']]) {
    assert.match(view(call(7, tool, {}, { [field]: [] })).footer, /暂无/)
    assert.match(view(call(7, tool, {}, undefined)).footer, /未记录/)
  }
})
test('failed and pending actions do not claim success or expose raw records', () => {
  assert.deepEqual(activityContent({ ...removed, kind: 'error', titleStatus: 'failure', toolError: 'No duty with that ID in this session.' }), { mode: 'text', text: 'No duty with that ID in this session.' })
  assert.deepEqual(activityContent({ ...removed, titleStatus: undefined, activity: { phase: 'running', input: { id: key } } }), { mode: 'text', text: '' })
})
