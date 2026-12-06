import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'
import { restoreWebHistoryLines } from '../../engine/dist/web/index.js'
import { createToolResultMessage } from '../../engine/dist/types/messages.js'

const id = 'internal-duty-17', wakeId = 'internal-wake-24', dueAt = '2026-10-12T07:30:00Z'
const duty = { id, title: '温室温度巡检', status: 'active', result: { text: '温度在正常范围内' } }
const alarm = { wakeId, taskKey: id, kind: 'alarm', dueAt, status: 'scheduled', note: 'Check the greenhouse temperature.', sessionId: 'internal-session-32' }
const cases = [
  ['duty_set', '记录本轮温室巡检结果', { ...duty, result: duty.result.text }, { id, status: duty.status }, [duty.title, '值守中', duty.result.text]],
  ['wake_me', '安排下一轮巡检', { after: 1800, note: alarm.note, duty: id }, { wakeId, dueAt, taskKey: id }, ['15:30', '30 分钟', alarm.note, `关联值守：${duty.title}`]],
  ['list_wakes', '核对巡检提醒', {}, [alarm, { wakeId: 'internal-worker-58', taskKey: 'internal-job-72', dueAt, status: 'fired', note: 'Review subagent internal-agent-43.' }], ['15:30', alarm.note, '待唤醒', '检查子任务进展', '已唤醒']],
  ['cancel_wake', '取消重复的巡检提醒', { wakeId }, { wakeId, dueAt }, ['已取消', alarm.note, '15:30']],
  ['duty_list', '查看温室值守进度', {}, [duty, { id: 'internal-duty-02', title: '校准湿度计', status: 'needs_user', result: { text: '请确认校准时间' } }], [duty.title, duty.result.text, '校准湿度计', '需要你', '请确认校准时间']],
  ['duty_remove', '移除已交接的巡检事项', { id }, { id, removed: true, warning: 'Linked alarms remain active.', alarms: [{ ...alarm, wakeId: 'internal-wake-25' }] }, [duty.title, '已删除', '还有 1 个关联唤醒仍会触发']],
  // Legacy/error rows with no purpose should have a useful fallback, not the name or a result ID.
  ['cancel_wake', null, { wakeId }, { error: 'No active alarm with that ID in this session.' }, ['No active alarm with that ID in this session.']],
]

function transcript() {
  const entries = cases.flatMap(([name, description, args, output], i) => {
    const request = { id: `internal-call-${i}`, name, input: { ...args, ...(description ? { description } : {}) } }
    const call = { id: `m${i}`, role: 'assistant', createdAt: dueAt, blocks: [{ type: 'tool_use', ...request }],
      ...(i % 2 === 0 ? { isMeta: true, metadata: { syntheticToolUse: true } } : {}) }
    return [call, createToolResultMessage(request, !output.error, output)].map(message => ({ type: 'message', message }))
  })
  return restoreWebHistoryLines({ engine: { getDisplayEntries: () => entries } }).map((line, index) => ({ ...line, id: index + 1 }))
}

test('butler transcript labels, observations and errors read the same in light and dark', async () => {
  const shots = process.env.BUTLER_SCREENSHOTS
  if (shots) await mkdir(shots, { recursive: true })
  const f = await createObservabilityBrowser(observabilitySnapshot({ lines: transcript() }), undefined, { page: { timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' } })
  try {
    const { page } = f
    const transcript = page.locator('.transcript'), pinned = transcript.locator('.tool-observation.is-pinned')
    for (const theme of ['light', 'dark']) {
      // The running page may write its current theme back while unloading, so choose the theme in a
      // pre-load script (first run of this test registers it) rather than in the page being replaced.
      await page.emulateMedia({ colorScheme: theme })
      await page.evaluate(theme => sessionStorage.setItem('butler-test-theme', theme), theme)
      if (theme === 'light') await page.addInitScript(() => {
        const wanted = sessionStorage.getItem('butler-test-theme')
        if (wanted) { localStorage.clear(); localStorage.setItem('neoctl-web.theme', wanted) }
      })
      await page.reload()
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme)
      for (const [i, [name, purpose, , output, expected]] of cases.entries()) {
        const entry = transcript.locator(`[data-line-id="${i + 1}"] [data-tool="${name}"]`)
        assert.equal(await entry.locator('.activity-purpose').innerText(), purpose || '取消唤醒')
        assert.equal(await entry.getAttribute('data-phase'), output.error ? 'failed' : 'completed')
        assert.notEqual(await entry.locator('.activity-icon').getAttribute('aria-label'), '插件')
        await entry.locator('.tool-activity-row').click()
        await pinned.getByText(expected[0], { exact: false }).first().waitFor()
        const body = await pinned.innerText()
        for (const fact of expected) assert.ok(body.includes(fact), `${name} should display ${fact}: ${body}`)
        assert.doesNotMatch(await transcript.innerText(), /wakeId|taskKey|sessionId|internal-|"removed"|Linked alarms/)
        if (shots) await transcript.screenshot({ path: join(shots, `${theme}-${output.error ? 'error' : name}.png`) })
      }
    }
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})
