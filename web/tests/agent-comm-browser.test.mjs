// Edge DOM regression: main agent / subagent communication folds like every other tool row; expanding a row
// shows the exchange (who, what, status), never tool parameters. Read-only fixture, no model.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

const longReport = Array.from({ length: 40 }, (_, i) => `- 第 ${i + 1} 项检查通过`).join('\n')
const tool = (id, toolName, extra) => ({ id, kind: 'tool', toolName, toolUseId: `c${id}`, messageId: `m${id}`, title: toolName, titleStatus: 'success', text: 'SUMMARY_SHOULD_NOT_SHOW', ...extra })
const lines = [
  { id: 1, kind: 'user', text: '请委派一个子代理核对接口' },
  tool(2, 'file_read', { toolDisplay: { purpose: '读取接口定义', previews: [], facts: [] } }),
  tool(3, 'subagent_run', {
    presentationLevel: 'primary',
    toolDisplay: { purpose: '委派接口核对', previews: [{ kind: 'code', content: 'PARAM_PREVIEW_SHOULD_NOT_SHOW' }], facts: [] },
    toolStream: { steps: [{ key: 's1', message: '读取路由', toolName: 'file_read', toolLabel: '读取文件', status: 'completed' }] },
    agentComm: { kind: 'delegate', direction: 'down', peer: '接口核对', taskId: 'task-a', text: '核对 **/api/users** 的返回结构', status: 'completed', reply: { text: '结构一致，**无问题**。', truncated: false, status: 'completed' } },
  }),
  tool(4, 'file_search', { toolDisplay: { purpose: '搜索调用点', previews: [], facts: [] } }),
  tool(5, 'subagent_message', { presentationLevel: 'primary', toolDisplay: { purpose: '补充检查要求', previews: [], facts: [] }, agentComm: { kind: 'message', direction: 'down', peer: '主题检查', taskId: 'task-b', text: '补充：同时检查暗色主题', status: 'queued' } }),
  tool(6, 'subagent_report', { presentationLevel: 'primary', toolPresentation: { family: 'subagent', action: 'report', label: '子任务报告', visibility: 'hidden' }, toolDisplay: { purpose: '汇报进度', previews: [], facts: [] }, agentComm: { kind: 'report', direction: 'up', text: '已完成一半，正在核对分页参数', status: 'draft' } }),
  tool(7, 'subagent_resume', { presentationLevel: 'primary', toolDisplay: { purpose: '续跑主题检查', previews: [], facts: [] }, agentComm: { kind: 'resume', direction: 'down', text: '改用方案 B 继续', status: 'resumed' } }),
  { id: 8, kind: 'meta', title: '子代理最终汇报', text: '', presentationLevel: 'primary', agentComm: { kind: 'final', direction: 'up', peer: '主题检查', taskId: 'task-b', text: longReport, status: 'completed', truncated: true } },
  { id: 9, kind: 'assistant', text: '已完成。' },
]

const fixture = await createObservabilityBrowser(observabilitySnapshot({ lines }))
const { page, errors } = fixture
const shots = process.env.AGENT_COMM_SHOTS
const row = (tool) => page.locator(`.tool-history-entry:not(.agent-comm-entry) .tool-activity-entry[data-tool="${tool}"] .tool-activity-row`)
const pinned = page.locator('.tool-observation.is-pinned')
try {
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') { await page.evaluate(() => localStorage.setItem('neoctl-web.theme', 'dark')); await page.reload() }
    await row('subagent_run').waitFor()
    // Folded like any tool: one row each (the hidden-by-default report included), no communication shown yet.
    for (const name of ['subagent_run', 'subagent_message', 'subagent_report', 'subagent_resume']) assert.equal(await row(name).count(), 1, `${name} row`)
    assert.equal(await page.locator('.agent-comm').count(), 0, 'communication is folded until expanded')
    const notice = page.locator('.agent-comm-entry .tool-activity-row')
    assert.equal(await notice.innerText(), '子代理汇报：主题检查')
    const transcript = await page.locator('.transcript').innerText()
    for (const hidden of ['SUMMARY_SHOULD_NOT_SHOW', 'PARAM_PREVIEW_SHOULD_NOT_SHOW', 'task_id', 'task-a']) assert.equal(transcript.includes(hidden), false, `${hidden} must not be shown`)

    // Expanding a delegation shows the assignment and the final report, named by the subagent.
    await row('subagent_run').click()
    const delegate = pinned.locator('.agent-comm')
    await delegate.waitFor()
    assert.match(await delegate.innerText(), /委派[\s\S]*主代理\s*→\s*接口核对[\s\S]*最终汇报[\s\S]*接口核对\s*→\s*主代理[\s\S]*已完成/)
    assert.equal(await delegate.locator('.agent-comm-part').count(), 2)
    assert.equal(await delegate.locator('.agent-comm-part').nth(1).locator('strong').innerText(), '无问题', 'reports render as markdown')
    const peer = delegate.locator('.agent-comm-peer.is-link').first()
    assert.equal(await peer.getAttribute('data-tooltip'), '查看子代理：接口核对')
    assert.equal(await peer.evaluate(el => getComputedStyle(el).fontWeight), '600')
    const metaHeights = await delegate.locator('.agent-comm-meta').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().height)))
    assert.ok(metaHeights.every(height => height <= 20), `meta lines stay one light row: ${metaHeights}`)
    assert.equal((await pinned.innerText()).includes('PARAM_PREVIEW_SHOULD_NOT_SHOW'), false)
    if (shots) await page.screenshot({ path: join(shots, `agent-comm-${theme}.png`) })

    // Another row: the progress report from the subagent.
    await row('subagent_report').click()
    await pinned.locator('.agent-comm', { hasText: '进度报告' }).waitFor()
    assert.match(await pinned.innerText(), /进度报告[\s\S]*子代理\s*→\s*主代理[\s\S]*已完成一半/)
    await row('subagent_report').click()
    await pinned.waitFor({ state: 'detached' })

    // A background completion folds the same way; expanded, the whole report scrolls inside the bounded view.
    await notice.click()
    const final = page.locator('.agent-comm-entry .agent-comm')
    await final.waitFor()
    assert.equal(await final.locator('.agent-comm-text.clamped').count(), 0)
    assert.equal(await final.locator('.agent-comm-peer.is-link').innerText(), '主题检查')
    assert.equal(await final.getByRole('button', { name: '完整内容' }).count(), 0, 'notifications have no tool detail to open')
    const viewport = await page.locator('.agent-comm-entry .tool-observation-viewport').evaluate(el => ({ height: el.clientHeight, scroll: el.scrollHeight }))
    assert.ok(viewport.height <= 362 && viewport.scroll > viewport.height, `long report scrolls in a bounded view: ${JSON.stringify(viewport)}`)
    if (shots) {
      await final.scrollIntoViewIfNeeded()
      await page.screenshot({ path: join(shots, `agent-comm-${theme}-final.png`) })
    }
    await notice.click()
    assert.equal(await page.locator('.agent-comm').count(), 0)
  }
  assert.deepEqual(errors, [])
  console.log('agent comm browser regression passed')
} finally {
  await fixture.close()
}
