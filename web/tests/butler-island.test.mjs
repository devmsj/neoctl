import test from 'node:test'
import assert from 'node:assert/strict'
import { butlerIslandModel, formatSpan, formatWhen, islandSummaryText } from '../src/butler-island.mjs'
import { mainAgentLabel } from '../src/agent-names.mjs'

const now = new Date(2026, 11, 6, 10, 0).getTime()
const at = (days, hours, minutes = 0) => { const date = new Date(now); date.setDate(date.getDate() + days); date.setHours(hours, minutes, 0, 0); return date.toISOString() }
const alarm = (wakeId, dueAt, note = '') => ({ wakeId, note, dueAt, status: 'scheduled' })
const duty = (id, status, extra = {}) => ({ id, title: `任务 ${id}`, cadence: '', status, result: null, history: [], updatedAt: at(0, 9), alarms: [], ...extra })
const texts = model => model.summary.parts.map(part => part.text)

test('nothing to show: no duties, reminders or attention hides the island', () => {
  for (const overview of [null, {}, { duties: [], upcoming: [], attention: [] }]) assert.equal(butlerIslandModel(overview, { now }).visible, false)
  assert.equal(butlerIslandModel({ duties: [duty('a', 'done')] }, { now }).visible, true)
  assert.equal(butlerIslandModel({ upcoming: [alarm('w', at(0, 12))] }, { now }).visible, true)
  assert.equal(butlerIslandModel({ attention: [{ kind: 'user_paused', reason: 'x' }] }, { now }).visible, true)
})

test('collapsed line: attention outranks needs-you, which outranks the duty count and next wake', () => {
  const duties = [
    duty('blog', 'needs_user', { title: '博客站可用性', result: { text: '证书过期，续期需要你授权。', at: at(0, 9) } }),
    duty('cert', 'active', { title: '证书到期检查', alarms: [alarm('w2', at(1, 9))] }),
    duty('feed', 'active', { title: '框架反馈整理', alarms: [alarm('w3', at(0, 11, 30))] }),
    duty('nas', 'paused', { title: 'NAS 备份检查' }),
    duty('dns', 'done', { title: '迁移 DNS 解析' }),
  ]
  const calm = butlerIslandModel({ duties: duties.filter(item => item.status !== 'needs_user') }, { now })
  assert.equal(calm.tone, 'calm')
  assert.deepEqual(texts(calm), ['3 项值守', '下次 11:30'])
  assert.equal(calm.summary.more, '')

  const needs = butlerIslandModel({ duties }, { now })
  assert.equal(needs.tone, 'attn')
  assert.deepEqual(texts(needs), ['需要你', '博客站可用性'])
  assert.equal(needs.summary.parts[0].strong, true)

  const two = butlerIslandModel({ duties: [...duties, duty('x', 'needs_user', { title: '另一件' })] }, { now })
  assert.equal(two.summary.more, '+1')
  assert.equal(islandSummaryText(two), '需要你，博客站可用性，+1')

  const paused = butlerIslandModel({ duties, attention: [{ kind: 'user_paused', reason: 'Automatic wakes wait.' }] }, { now })
  assert.equal(paused.tone, 'warn')
  assert.deepEqual(texts(paused), ['已暂停'])
  const errors = butlerIslandModel({ duties, attention: [{ kind: 'persistent_error', since: new Date(now - 42 * 60_000).toISOString(), reason: 'HTTP 401' }] }, { now })
  assert.deepEqual(texts(errors), ['唤醒连续出错'])
  assert.equal(errors.attention[0].text, '唤醒连续出错 42 分钟')
  assert.equal(errors.attention[0].reason, 'HTTP 401')
  assert.equal(errors.attention[0].action, 'configure')
  // No "·" and no dot marks: parts are separate segments the island divides with a hairline.
  for (const model of [calm, needs, paused, errors]) assert.ok(model.summary.parts.every(part => !part.text.includes('·')))
})

test('only reminders or only finished duties still say what the island holds', () => {
  assert.deepEqual(texts(butlerIslandModel({ upcoming: [alarm('w', at(1, 8, 5), '看周报')] }, { now })), ['1 项提醒', '下次 明天 08:05'])
  assert.deepEqual(texts(butlerIslandModel({ duties: [duty('a', 'done'), duty('b', 'done')] }, { now })), ['已结束 2'])
})

test('pausing is resumed by Continue; a stopped run waits for the next message', () => {
  const overview = { attention: [{ kind: 'user_paused', reason: '' }] }
  const resumable = butlerIslandModel(overview, { now, canResume: true }).attention[0]
  assert.equal(resumable.action, 'resume'); assert.equal(resumable.actionLabel, '继续运行')
  assert.equal(resumable.text, '已暂停，唤醒不会触发')
  const stopped = butlerIslandModel(overview, { now, canResume: false }).attention[0]
  assert.equal(stopped.action, 'compose'); assert.equal(stopped.actionLabel, '写消息')
  const later = butlerIslandModel({ attention: [{ kind: 'decision', reason: '要不要升级？' }] }, { now }).attention[0]
  assert.equal(later.text, '要不要升级？'); assert.equal(later.action, null)
})

test('open sheet: groups in order needs you, on duty, paused, reminders; finished duties fold away', () => {
  const model = butlerIslandModel({
    duties: [
      duty('later', 'active', { alarms: [alarm('l', at(1, 9))] }),
      duty('done1', 'done', { updatedAt: at(-3, 11, 5) }),
      duty('pause', 'paused', { cadence: '每天 04:00', alarms: [alarm('p', at(1, 4))] }),
      duty('soon', 'active', { alarms: [alarm('s2', at(0, 12)), alarm('s1', at(0, 10, 30))] }),
      duty('ask', 'needs_user'),
      duty('done2', 'done', { updatedAt: at(-1, 16, 40) }),
      duty('none', 'active'),
      duty('odd', 'mystery'),
    ],
    upcoming: [alarm('r2', at(0, 15), '提醒你看周报'), alarm('r1', at(0, 12, 15), '')],
  }, { now })
  assert.deepEqual(model.groups.map(group => group.map(item => item.id)), [['ask'], ['soon', 'later', 'none', 'odd'], ['pause'], ['r1', 'r2']])
  assert.deepEqual(model.done.map(item => item.id), ['done2', 'done1'])
  const [soon, later, none] = model.groups[1]
  // The right side is a time whenever there is one; the group already says the status.
  assert.equal(soon.value, '10:30'); assert.equal(later.value, '明天 09:00'); assert.equal(none.value, '')
  assert.equal(model.groups[0][0].value, '09:00')
  assert.equal(model.groups[2][0].value, '明天 04:00', 'a paused duty with an alarm still wakes then')
  assert.deepEqual(model.groups[2][0].meta, ['每天 04:00'])
  assert.equal(model.done[0].value, '昨天 16:40'); assert.equal(model.done[1].value, '12-3 11:05')
  // Stopping refers to the duty, even without an alarm; it never directly cancels a wake.
  assert.equal(soon.requestLabel, '停止托管'); assert.equal(soon.id, 'soon')
  assert.equal(none.requestLabel, '停止托管'); assert.equal(model.groups[2][0].requestLabel, '停止托管')
  assert.ok(model.done.every(item => !item.requestLabel && item.reply))
  const [first, second] = model.groups[3]
  assert.equal(first.title, '提醒'); assert.equal(second.title, '提醒你看周报')
  assert.equal(second.requestLabel, '取消提醒'); assert.equal(second.id, 'r2')
  assert.equal(second.reply, false)
})

test('a duty that needs the user says its result; the detail shows the result once and the earlier entries', () => {
  const current = { text: '证书已于 03:38 过期，续期需要你授权。', at: at(0, 3, 40) }
  const history = [current, { text: '正常', at: at(0, 3, 30) }, { text: '正常', at: at(-1, 23, 50) }, { text: '正常', at: at(-2, 23, 50) }]
  const [ask] = butlerIslandModel({ duties: [duty('blog', 'needs_user', { result: current, history })] }, { now }).groups[0]
  assert.equal(ask.ask, current.text)
  assert.equal(ask.sub, null); assert.equal(ask.detail, '')
  assert.equal(ask.value, '03:40')
  assert.deepEqual(ask.history, [{ when: '03:30', text: '正常' }, { when: '昨天 23:50', text: '正常' }, { when: '12-4 23:50', text: '正常' }])
  const [active] = butlerIslandModel({ duties: [duty('blog', 'active', { result: current, history })] }, { now }).groups[0]
  assert.equal(active.ask, '')
  assert.deepEqual(active.sub, { when: '03:40', text: current.text })
  const [silent] = butlerIslandModel({ duties: [duty('new', 'needs_user')] }, { now }).groups[0]
  assert.equal(silent.ask, ''); assert.equal(silent.value, '09:00')
})

test('the first line of a result is the conclusion on the row; the rest waits in the detail', () => {
  const result = { text: '全部通过，无需处理\n检查了 12 个依赖\n其中 2 个有次要版本更新', at: at(-1, 23, 50) }
  const [item] = butlerIslandModel({ duties: [duty('deps', 'active', { result, alarms: [alarm('w', at(0, 10, 30))] })] }, { now }).groups[0]
  assert.deepEqual(item.sub, { when: '昨天 23:50', text: '全部通过，无需处理' })
  assert.equal(item.detail, '检查了 12 个依赖\n其中 2 个有次要版本更新')
  assert.equal(item.value, '10:30')
  const [plain] = butlerIslandModel({ duties: [duty('x', 'active', { result: { text: '  一行  ', at: at(0, 9) } })] }, { now }).groups[0]
  assert.deepEqual(plain.sub, { when: '09:00', text: '一行' }); assert.equal(plain.detail, '')
  const [none] = butlerIslandModel({ duties: [duty('y', 'active')] }, { now }).groups[0]
  assert.equal(none.sub, null)
  // A duty that needs the user asks with its first line only; the rest waits in the detail too.
  const [ask] = butlerIslandModel({ duties: [duty('z', 'needs_user', { result: { text: '需要你授权续期\n费用约 ¥120/年', at: at(0, 9) } })] }, { now }).groups[0]
  assert.equal(ask.ask, '需要你授权续期'); assert.equal(ask.detail, '费用约 ¥120/年'); assert.equal(ask.sub, null)
})

test('runtime facts take the right side: a worker on it, left unrecorded, nothing scheduled', () => {
  const working = duty('a', 'active', { working: true, alarms: [alarm('w', at(0, 12))] })
  const stale = duty('b', 'active', { stale: { since: at(0, 9), reason: 'x' }, working: true })
  const unscheduled = duty('c', 'active', { cadence: '每天', unscheduled: true })
  const model = butlerIslandModel({ duties: [working, stale, unscheduled, duty('d', 'done', { stale: { since: at(0, 9), reason: 'x' } })] }, { now })
  const [a, b, c] = model.groups[0]
  assert.equal(a.value, '进行中'); assert.equal(a.valueTone, 'live'); assert.equal(a.working, true)
  assert.equal(b.value, '待更新'); assert.equal(b.valueTone, 'warn')
  assert.equal(c.value, '未安排'); assert.equal(c.valueTone, 'faint')
  assert.deepEqual(texts(model), ['3 项值守', '进行中 2', '待更新 2', '下次 12:00'])
  // A paused duty with a worker still shows the worker; stale beats everything.
  assert.equal(butlerIslandModel({ duties: [duty('p', 'paused', { working: true })] }, { now }).groups[0][0].value, '进行中')
})

test('times and spans read as a person says them', () => {
  assert.equal(formatWhen(at(0, 9, 5), now), '09:05')
  assert.equal(formatWhen(at(1, 0, 0), now), '明天 00:00')
  assert.equal(formatWhen(at(-1, 23, 59), now), '昨天 23:59')
  assert.equal(formatWhen(at(30, 7, 0), now), '1-5 07:00')
  assert.equal(formatWhen('not a time', now), '')
  assert.equal(formatSpan(20_000), '不到 1 分钟')
  assert.equal(formatSpan(3 * 3_600_000 + 5), '3 小时')
  assert.equal(formatSpan(50 * 3_600_000), '2 天')
})

test('repeats and probes show as one short meta line; an exhausted wake budget is attention without an action', () => {
  const probe = { ...alarm('w1', at(0, 10, 5), '盯构建'), every: 30, until: at(0, 11), probe: { cmd: 'git status --short', when: 'changed' } }
  const model = butlerIslandModel({
    duties: [duty('cert', 'active', { cadence: '每天', alarms: [{ ...alarm('w2', at(1, 9)), every: 86_400 }] })],
    upcoming: [probe, alarm('w3', at(0, 12))],
    attention: [{ kind: 'wake_budget', reason: '12 alarm wakes in the last hour; alarms wait until the hour passes.' }],
  }, { now })
  assert.deepEqual(model.groups[0][0].meta, ['每天', '每 24 小时'])
  assert.deepEqual(model.groups[1][0].meta, ['提醒 10:05', '每 30 秒，至 11:00，探测 git status --short'])
  assert.deepEqual(model.groups[1][1].meta, ['提醒 12:00'])
  assert.equal(model.tone, 'warn')
  assert.deepEqual(model.attention.map(item => [item.label, item.action]), [['唤醒已达上限', null]])
})

test('the main agent is called the butler only in a butler session', () => {
  assert.equal(mainAgentLabel({ mode: 'butler' }), '管家')
  assert.equal(mainAgentLabel({ sessionId: 'a' }), '主代理')
  assert.equal(mainAgentLabel(null), '主代理')
})
