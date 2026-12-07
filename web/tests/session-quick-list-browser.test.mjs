import test from 'node:test'
import { openSessionManager } from './session-manager-entry.mjs'
import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

test('administrator quick switch uses the selected owner rather than the previously viewed owner', async () => {
  const owners=[]
  const f=await createObservabilityBrowser(observabilitySnapshot(),async route=>{
    const url=new URL(route.request().url())
    if(url.pathname==='/api/auth/status'){await route.fulfill({json:{isolation:true,user:{username:'Admin',role:'admin'}}});return true}
    if(url.pathname==='/api/admin/sessions'){await route.fulfill({json:{sessions:[{sessionId:'a',ownerUsername:'Alice',title:'Alice session'},{sessionId:'b',ownerUsername:'Bob',title:'Bob session'}],page:1,total:2,totalPages:1}});return true}
    if(url.pathname==='/api/state' && url.searchParams.has('ownerUsername')){
      owners.push(url.searchParams.get('ownerUsername'))
      const id=url.searchParams.get('sessionId');await route.fulfill({json:observabilitySnapshot({session:{sessionId:id,title:id==='a'?'Alice session':'Bob session'}})});return true
    }
    return false
  },{viewport:{width:1180,height:560}})
  try{
    await f.page.locator('.quick-session').filter({hasText:'Alice session'}).click()
    await f.page.waitForFunction(()=>document.querySelector('.quick-session[aria-current="true"]')?.textContent.includes('Alice'))
    await f.page.locator('.quick-session').filter({hasText:'Bob session'}).click()
    await f.page.waitForFunction(()=>document.querySelector('.quick-session[aria-current="true"]')?.textContent.includes('Bob'))
    assert.equal(await f.page.locator('.quick-actions').getByRole('button', { name: '新建会话', exact: true }).count(), 0)
    assert.equal(await f.page.locator('.sidebar-top').getByRole('button', { name: '用户管理', exact: true }).count(), 1)
    assert.deepEqual(owners,['Alice','Bob']);assert.deepEqual(f.errors,[])
  }finally{await f.close()}
})

test('sidebar paginates independently, preserves manager navigation and switches only after loading', async () => {
  const requests = [], errors = [], listedAt = Date.now()
  let release, delay = false
  const gate = new Promise(resolve => { release = resolve })
  const snapshot = id => observabilitySnapshot({session:{sessionId:id,title:id==='obs-session'?'Current':'Session '+id},lines:[{id:1,kind:'user',text:'Content '+id}],runningSessionIds:['s2']})
  const f = await createObservabilityBrowser(snapshot('obs-session'), async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/sessions') {
      const page = Number(url.searchParams.get('page')), size = Number(url.searchParams.get('pageSize')), q = url.searchParams.get('q') || ''
      requests.push({page,size,q})
      const all=Array.from({length:25},(_,i)=>({sessionId:i?'s'+i:'obs-session',title:i?'Session s'+i:'Current',updatedAt:new Date(listedAt-i*1000).toISOString()}))
      const matches=all.filter(item=>!q||item.title.includes(q))
      await route.fulfill({json:{sessions:matches.slice((page-1)*size,page*size),total:matches.length,totalCount:25,totalPages:Math.max(1,Math.ceil(matches.length/size)),page}});return true
    }
    if (url.pathname === '/api/state' && url.searchParams.get('sessionId') === 's1') {
      delay = true;await gate;await route.fulfill({json:snapshot('s1')});return true
    }
    if (url.pathname === '/api/state' && /^s\d+$/.test(url.searchParams.get('sessionId') || '')) {
      if(url.searchParams.get('sessionId')==='s4') await route.fulfill({status:500,json:{error:'test failure'}})
      else await route.fulfill({json:snapshot(url.searchParams.get('sessionId'))});return true
    }
    return false
  }, {viewport:{width:1180,height:560}})
  try {
    const {page}=f
    await page.setViewportSize({width:1180,height:560})
    await page.locator('.quick-session').nth(9).waitFor()
    assert.deepEqual(requests,[{page:1,size:10,q:''}])
    assert.equal(await page.locator('.quick-session').count(),10)
    assert.equal(await page.locator('.quick-check').count(),0)
    // One selection block for the whole list sits under the current row (no per-row frame).
    const selection = page.locator('.quick-selection')
    const placed = () => page.evaluate(() => {
      const sel = document.querySelector('.quick-selection'), row = document.querySelector('.quick-session[aria-current="true"]')
      return { hidden: sel.classList.contains('is-hidden'), top: new DOMMatrix(getComputedStyle(sel).transform).m42, height: sel.getBoundingClientRect().height, rowTop: row.offsetTop, rowHeight: row.offsetHeight }
    })
    await page.waitForFunction(() => {
      const sel = document.querySelector('.quick-selection'), row = document.querySelector('.quick-session[aria-current="true"]')
      return !sel.classList.contains('is-hidden') && Math.abs(new DOMMatrix(getComputedStyle(sel).transform).m42 - row.offsetTop) < 1
    })
    const first = await placed()
    assert.equal(first.hidden, false); assert.equal(first.height, first.rowHeight)
    assert.equal(await page.locator('.quick-selection-frame').count(), 0)
    assert.equal(await selection.count(), 1)
    assert.equal(await page.locator('.quick-scroll').evaluate(el=>getComputedStyle(el).scrollbarWidth),'none')
    await page.locator('.quick-scroll').evaluate(el=>el.scrollTop=el.scrollHeight)
    await page.locator('.quick-session').nth(19).waitFor()
    assert.deepEqual(requests.map(r=>r.page),[1,2])
    await page.locator('.quick-session').filter({hasText:'Session s12'}).scrollIntoViewIfNeeded()
    const position=await page.locator('.quick-scroll').evaluate(el=>el.scrollTop)
    await page.locator('.quick-session').filter({hasText:'Session s12'}).click()
    await page.waitForFunction(()=>document.querySelector('.quick-session[aria-current="true"]')?.textContent.includes('s12'))
    assert.ok(Math.abs(await page.locator('.quick-scroll').evaluate(el=>el.scrollTop)-position)<3)
    await page.locator('.quick-scroll').evaluate(el=>el.scrollTop=0)
    await page.locator('.quick-session').filter({hasText:/^Session s1$/}).click()
    await page.locator('.quick-session[aria-busy="true"]').waitFor()
    // The selection moves to the row being opened at once; a slow open shows the opening loader over the kept, dimmed transcript.
    await page.waitForFunction(() => {
      const sel = document.querySelector('.quick-selection'), row = document.querySelector('.quick-session[aria-busy="true"]')
      return row && Math.abs(new DOMMatrix(getComputedStyle(sel).transform).m42 - row.offsetTop) < 1
    })
    await page.locator('.session-opening.is-visible.has-backdrop[data-kind="cold"]').waitFor()
    await page.locator('.transcript.is-opening-dimmed').waitFor()
    assert.equal(await page.locator('.session-opening [data-for="cold"]:not([aria-hidden])').textContent(), '会话预热中')
    assert.equal(await page.locator('.message-loading').count(), 0)
    assert.equal(await page.locator('.quick-session[aria-busy="true"] .loading-ring').count(), 0)
    assert.ok(delay)
    assert.ok((await page.locator('.virtual-message-list').textContent()).includes('Content s12'))
    // New selection cancels the slow fetch; stale data must never replace it.
    await page.locator('.quick-session').filter({hasText:/^Session s3$/}).click()
    await page.waitForFunction(()=>document.querySelector('.quick-session[aria-current="true"]')?.textContent.includes('s3'))
    release();await page.waitForTimeout(100)
    assert.equal(await page.locator('.quick-session[aria-busy="true"]').count(),0)
    await page.locator('.quick-session').filter({hasText:/^Session s4$/}).click()
    await page.waitForFunction(()=>!document.querySelector('.quick-session[aria-busy="true"]'))
    assert.ok((await page.locator('.quick-session[aria-current="true"]').textContent()).includes('s3'))
    await openSessionManager(page)
    await page.locator('.sessions-page .session-card').nth(9).waitFor()
    assert.equal(await page.locator('.session-card').count(),10)
    assert.equal(await page.locator('.quick-session').count(),20)
    // The manager is a dialog over the chat: closing it returns to the list underneath, its pages kept.
    await page.locator('.page-modal-close').click(); await page.locator('.page-modal').waitFor({state:'detached'})
    assert.equal(await page.locator('.quick-session').count(),20)
    await page.getByRole('button',{name:'搜索最近会话',exact:true}).click()
    await page.getByRole('searchbox',{name:'搜索最近会话标题'}).fill('s24')
    await page.waitForFunction(()=>document.querySelectorAll('.quick-session').length===1)
    assert.ok((await page.locator('.quick-session').textContent()).includes('s24'))
    assert.deepEqual(requests.at(-1),{page:1,size:10,q:'s24'})
    assert.equal(await page.locator('.quick-heading').count(),0)
    const searchStyle=await page.locator('.quick-search input').evaluate(el=>({border:getComputedStyle(el).borderTopWidth,bg:getComputedStyle(el).backgroundColor}))
    assert.equal(searchStyle.border,'0px');assert.equal(searchStyle.bg,'rgba(0, 0, 0, 0)')
    await page.getByRole('searchbox',{name:'搜索最近会话标题'}).press('Escape')
    await page.locator('.quick-search').waitFor({state:'detached'})
    await page.getByRole('button',{name:'搜索最近会话',exact:true}).click()
    await page.getByRole('searchbox',{name:'搜索最近会话标题'}).waitFor()
    assert.equal(await page.getByRole('searchbox',{name:'搜索最近会话标题'}).inputValue(),'')
    const reveal=await page.locator('.quick-search').evaluate(el=>({duration:getComputedStyle(el).transitionDuration,origin:getComputedStyle(el,'::after').transformOrigin}))
    assert.ok(reveal.origin.startsWith('0px'))
    await page.getByRole('searchbox',{name:'搜索最近会话标题'}).press('Escape')
    await page.locator('.quick-search').waitFor({state:'detached'})
    await page.getByRole('button',{name:'搜索最近会话',exact:true}).click()
    await page.getByRole('searchbox',{name:'搜索最近会话标题'}).fill('s24')
    await page.waitForFunction(()=>document.querySelectorAll('.quick-session').length===1)
    await page.screenshot({path:new URL('../../desktop/.cache/quick-list-implemented.png',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')})
    for (const theme of ['dark','light']) {
      await page.evaluate(value=>document.documentElement.dataset.theme=value,theme)
      const style=await page.locator('.quick-session').evaluate(el=>{const s=getComputedStyle(el);return {border:s.borderTopWidth,height:el.getBoundingClientRect().height,overflow:el.scrollWidth>el.clientWidth}})
      assert.equal(style.border,'0px');assert.equal(style.height,42);assert.equal(style.overflow,false)
    }
    assert.deepEqual(f.errors,errors)
  } finally {release();await f.close()}
})

test('deleting a session removes its row at once and keeps the list, its pages and scroll position', async () => {
  let items = Array.from({ length: 30 }, (_, i) => ({ sessionId: i ? 'd' + i : 'obs-session', title: i ? 'Row ' + i : 'Current', updatedAt: new Date(Date.now() - i * 60000).toISOString() }))
  const requests = []
  let release
  const f = await createObservabilityBrowser(observabilitySnapshot(), async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/sessions') {
      const page = Number(url.searchParams.get('page')), size = Number(url.searchParams.get('pageSize'))
      requests.push(`${page}x${size}`)
      await route.fulfill({ json: { sessions: items.slice((page - 1) * size, page * size), total: items.length, totalPages: Math.ceil(items.length / size), page } }); return true
    }
    if (url.pathname === '/api/sessions/delete') {
      const id = route.request().postDataJSON().sessionId
      await new Promise(resolve => { release = resolve })
      items = items.filter(item => item.sessionId !== id)
      await route.fulfill({ json: { ok: true } }); return true
    }
    return false
  }, { viewport: { width: 1180, height: 560 } })
  try {
    const { page } = f
    await page.locator('.quick-session').nth(9).waitFor()
    for (let n = 19; n <= 29; n += 10) {
      await page.locator('.quick-scroll').evaluate(el => { el.scrollTop = el.scrollHeight })
      await page.locator('.quick-session').nth(n).waitFor({ state: 'attached' })
    }
    const target = page.locator('.quick-session').filter({ hasText: /^Row 27$/ })
    await target.scrollIntoViewIfNeeded()
    const scroll = await page.locator('.quick-scroll').evaluate(el => el.scrollTop)
    requests.length = 0
    await target.click({ button: 'right' })
    await page.getByRole('menuitem', { name: '删除', exact: true }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: '确认删除', exact: true }).click()
    // Gone before the server answers; nothing else moves.
    await page.waitForFunction(() => ![...document.querySelectorAll('.quick-session')].some(el => el.textContent.trim() === 'Row 27'))
    assert.equal(await page.locator('.quick-session').count(), 29)
    release()
    await page.waitForFunction(() => document.querySelector('.toast')?.textContent.includes('会话已删除'))
    await page.waitForTimeout(300)
    assert.equal(await page.locator('.quick-session').count(), 29, 'loaded pages stay loaded')
    assert.ok(Math.abs(await page.locator('.quick-scroll').evaluate(el => el.scrollTop) - scroll) < 60, 'scroll position is kept')
    assert.deepEqual(requests, ['1x30'], 'one in-place refresh, no reload from page 1')
    assert.deepEqual(f.errors, [])
  } finally { release?.(); await f.close() }
})

test('live activity moves yesterday conversation to today without list reload or visual changes', async () => {
  const yesterday = new Date(Date.now() - 86400000).toISOString()
  const now = new Date().toISOString()
  let listRequests = 0
  const snapshot = observabilitySnapshot({ session: { sessionId: 'old', title: 'Continued conversation', updatedAt: yesterday } })
  const f = await createObservabilityBrowser(snapshot, async route => {
    if (new URL(route.request().url()).pathname !== '/api/sessions') return false
    listRequests++
    await route.fulfill({ json: { sessions: [
      { sessionId: 'newer', title: 'Already today', updatedAt: new Date(Date.now() - 10000).toISOString() },
      { sessionId: 'old', title: 'Continued conversation', updatedAt: yesterday },
    ], page: 1, totalPages: 1, total: 2 } })
    return true
  }, { viewport: { width: 1180, height: 760 } })
  try {
    const { page } = f
    const row = page.locator('.quick-session').filter({ hasText: 'Continued conversation' })
    await row.waitFor()
    const before = await row.evaluate(el => ({ height: el.getBoundingClientRect().height, padding: getComputedStyle(el).padding, radius: getComputedStyle(el).borderRadius }))
    assert.equal(await row.evaluate(el => el.previousElementSibling.textContent), '昨天')
    await page.addInitScript(() => {
      window.EventSource = class {
        constructor() { this.listeners = {}; window.recencyStream = this }
        addEventListener(name, listener) { this.listeners[name] = listener }
        close() {}
      }
    })
    await page.reload()
    await row.waitFor()
    const requests = listRequests
    await page.evaluate(payload => window.recencyStream.listeners.sync({ data: JSON.stringify(payload) }), { ...snapshot, session: { ...snapshot.session, updatedAt: now }, busy: true, runningSessionIds: ['old'] })
    await page.waitForFunction(() => document.querySelector('.quick-session')?.textContent.includes('Continued conversation'))
    assert.equal(await row.evaluate(el => el.previousElementSibling.textContent), '今天')
    assert.equal(listRequests, requests, 'activity patches the local row; no extra page fetch')
    assert.equal(await page.locator('.quick-session').count(), 2)
    const after = await row.evaluate(el => ({ height: el.getBoundingClientRect().height, padding: getComputedStyle(el).padding, radius: getComputedStyle(el).borderRadius }))
    assert.deepEqual(after, before)
    assert.deepEqual(f.errors, [])
  } finally { await f.close() }
})
