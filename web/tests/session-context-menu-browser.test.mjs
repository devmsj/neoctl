import test from 'node:test'
import { openSessionManager } from './session-manager-entry.mjs'
import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'

test('session context menu confirms deletion without navigation; a running session is stopped and deleted after confirmation', async () => {
  let items=[{sessionId:'obs-session',title:'Current'},{sessionId:'running',title:'Running'},{sessionId:'delete-me',title:'Delete me'},{sessionId:'keep',title:'Keep'}]
  const deleted=[]
  const f=await createObservabilityBrowser(observabilitySnapshot({runningSessionIds:['running']}),async route=>{
    const url=new URL(route.request().url())
    if(url.pathname==='/api/sessions'){await route.fulfill({json:{sessions:items,total:items.length,page:1,totalPages:1,runningSessionIds:['running']}});return true}
    if(url.pathname==='/api/sessions/delete'){const body=route.request().postDataJSON();assert.equal(body.stop,true,'the confirmed delete asks the server to stop the session first');deleted.push(body.sessionId);items=items.filter(i=>i.sessionId!==body.sessionId);await route.fulfill({json:{ok:true}});return true}
    return false
  },{viewport:{width:1180,height:760}})
  try{
    const p=f.page, menu=p.getByRole('menu',{name:'会话操作'}),remove=p.getByRole('menuitem',{name:'删除',exact:true})
    await p.locator('.quick-session').nth(3).waitFor()
    const nativePrevented=()=>p.evaluate(()=>{const event=new MouseEvent('contextmenu',{bubbles:true,cancelable:true});document.body.dispatchEvent(event);return event.defaultPrevented})
    assert.equal(await nativePrevented(),false,'ordinary web context menu is unchanged')
    await p.evaluate(()=>{window.__TAURI__={core:{invoke:async()=>{}}}})
    assert.equal(await nativePrevented(),true,'desktop default Edge menu is prevented')
    await p.locator('.quick-session[aria-current="true"]').click({button:'right'})
    await menu.waitFor();assert.equal(await remove.getAttribute('aria-disabled'),'false')
    await p.keyboard.press('Escape');await menu.waitFor({state:'detached'})
    await p.locator('.quick-session').filter({hasText:'Running'}).click({button:'right'})
    assert.equal(await remove.getAttribute('aria-disabled'),'false')
    await remove.click();const runningDialog=p.getByRole('alertdialog');await runningDialog.waitFor()
    assert.match(await runningDialog.textContent(),/会先停止它正在运行的工作/)
    await runningDialog.getByRole('button',{name:'停止并删除',exact:true}).click()
    await p.waitForFunction(()=>document.querySelectorAll('.quick-session').length===3)
    assert.deepEqual(deleted,['running'])
    await p.locator('.quick-session').filter({hasText:'Delete me'}).click({button:'right'})
    assert.equal(await remove.getAttribute('aria-disabled'),'false')
    await remove.click();const dialog=p.getByRole('alertdialog');await dialog.waitFor()
    await dialog.getByRole('button',{name:'取消',exact:true}).click();assert.deepEqual(deleted,['running'])
    await p.locator('.quick-session').filter({hasText:'Delete me'}).focus();await p.keyboard.press('Shift+F10')
    await menu.waitFor();await remove.click();await dialog.getByRole('button',{name:'确认删除',exact:true}).click()
    await p.waitForFunction(()=>document.querySelectorAll('.quick-session').length===2)
    assert.deepEqual(deleted,['running','delete-me']);assert.equal(await p.locator('.sessions-page').count(),0)
    await openSessionManager(p)
    await p.locator('.session-card-title').last().waitFor()
    await p.locator('.session-card-title').last().dispatchEvent('contextmenu',{clientX:1178,clientY:758,bubbles:true,cancelable:true})
    await menu.waitFor();const box=await menu.boundingBox();assert.ok(box.x+box.width<=1172 && box.y+box.height<=752)
    await p.locator('.session-card-title').last().dispatchEvent('scroll')
    await menu.waitFor({state:'detached'})
    assert.deepEqual(f.errors,[])
  }finally{await f.close()}
})

test('columns render independently: transcript/right-panel scrolling and list refreshes never interrupt the sidebar menu',async()=>{
  let items=[{sessionId:'obs-session',title:'Current'},{sessionId:'second',title:'Second'},{sessionId:'keep',title:'Keep'}]
  const f=await createObservabilityBrowser(observabilitySnapshot(),async route=>{
    if(new URL(route.request().url()).pathname==='/api/sessions'){await route.fulfill({json:{sessions:items,total:items.length,page:1,totalPages:1}});return true}
    return false
  },{viewport:{width:1180,height:760}})
  try{
    const p=f.page, menu=p.getByRole('menu',{name:'会话操作'})
    const titles=()=>p.locator('.quick-session .quick-title').allInnerTexts()
    await p.locator('.quick-session').nth(2).waitFor()
    await p.locator('.quick-session').filter({hasText:'Keep'}).click({button:'right'});await menu.waitFor()
    // Streaming auto-follow scrolls the transcript every frame; the right panel scrolls on its own too.
    await p.evaluate(async()=>{
      const transcript=document.querySelector('.transcript'), right=document.querySelector('.right-panel')
      transcript.style.minHeight='0';const filler=document.createElement('div');filler.style.height='4000px';transcript.append(filler)
      for(let i=0;i<20;i++){transcript.scrollTop+=40;transcript.dispatchEvent(new Event('scroll'));right?.dispatchEvent(new Event('scroll'));await new Promise(r=>requestAnimationFrame(r))}
    })
    assert.ok(await menu.isVisible(),'menu survives scrolling in other columns')
    // A background list refresh reorders rows; they stay put while the menu is open.
    const before=await titles();assert.deepEqual(before.slice(1),['Second','Keep'])
    items=[items[2],items[0],items[1]]
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')));await p.waitForTimeout(400)
    assert.deepEqual(await titles(),before);assert.ok(await menu.isVisible())
    // Released on close: the refreshed order appears.
    await p.keyboard.press('Escape');await menu.waitFor({state:'detached'})
    await p.waitForFunction(()=>document.querySelector('.quick-session .quick-title')?.textContent==='Keep')
    // Scrolling the sidebar itself still moves the anchor and dismisses the menu.
    await p.locator('.quick-session').filter({hasText:'Second'}).click({button:'right'});await menu.waitFor()
    await p.locator('.quick-scroll').dispatchEvent('scroll');await menu.waitFor({state:'detached'})
    assert.deepEqual(f.errors,[])
  }finally{await f.close()}
})

test('current-session deletion confirms, recovers a failure, then leaves no session open until one is opened or created',async()=>{
 let snapshot=observabilitySnapshot({session:{sessionId:'obs-session',title:'Current'}}), fail=true, deletes=0, listed=[snapshot.session];
 const other={sessionId:'other',title:'Other',updatedAt:new Date(Date.now()-60_000).toISOString()};
 const f=await createObservabilityBrowser(()=>snapshot,async route=>{
  const url=new URL(route.request().url()), path=url.pathname;
  if(path==='/api/sessions'){await route.fulfill({json:{sessions:[...listed,other],total:listed.length+1,page:1,totalPages:1}});return true}
  if(path==='/api/state'&&url.searchParams.get('sessionId')==='other'){await route.fulfill({json:observabilitySnapshot({session:other})});return true}
  if(path==='/api/sessions/delete'){
   deletes++;
   if(fail){await route.fulfill({json:{ok:false,error:'permission denied'}});return true}
   listed=[];
   snapshot=observabilitySnapshot({session:{sessionId:'replacement',createdAt:new Date().toISOString()}});
   await route.fulfill({json:{ok:true,replacementSessionId:'replacement'}});return true
  }
  return false
 });
 try{
  const p=f.page, item=p.locator('.quick-session[aria-current="true"]'), dialog=p.getByRole('alertdialog');
  const open=async()=>{await item.click({button:'right'});await p.getByRole('menuitem',{name:'删除',exact:true}).click();await dialog.waitFor()};
  await item.waitFor();await open();assert.doesNotMatch(await dialog.innerText(),/新会话/);
  await dialog.getByRole('button',{name:'取消',exact:true}).click();assert.equal(deletes,0);
  await open();await dialog.getByRole('button',{name:'确认删除',exact:true}).click();
  await p.getByText('permission denied',{exact:false}).first().waitFor();assert.match(await item.innerText(),/Current/);
  fail=false;await open();await dialog.getByRole('button',{name:'确认删除',exact:true}).click();
  // No session replaces it: the panel is empty, without a composer, and no row is current.
  await p.locator('.chat-panel.is-unopened').waitFor();
  assert.equal(await p.locator('form.composer').count(),0);
  assert.equal(await item.count(),0);
  assert.equal(deletes,2);
  assert.equal(f.requests.filter(r=>r.url.includes('/api/state')&&r.url.includes('replacement')).length,0,'the replacement is not opened');
  assert.equal(f.requests.filter(r=>r.url.includes('/api/sessions/resume')).length,0);
  // Opening a row from the list leaves the empty state.
  await p.locator('.quick-session').filter({hasText:'Other'}).click();
  await p.waitForFunction(()=>document.querySelector('.quick-session[aria-current="true"]')?.textContent.includes('Other'));
  await p.locator('form.composer').waitFor();
  assert.equal(await p.locator('.chat-panel.is-unopened').count(),0);
  assert.deepEqual(f.errors,[]);
 }finally{await f.close()}
});

test('after deleting the open session, + creates a new one from the empty state',async()=>{
 let snapshot=observabilitySnapshot({session:{sessionId:'obs-session',title:'Current'}}), listed=[snapshot.session];
 const f=await createObservabilityBrowser(()=>snapshot,async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path==='/api/sessions'){await route.fulfill({json:{sessions:listed,total:listed.length,page:1,totalPages:1}});return true}
  if(path==='/api/sessions/delete'){listed=[];snapshot=observabilitySnapshot({session:{sessionId:'fresh',createdAt:new Date().toISOString()}});await route.fulfill({json:{ok:true}});return true}
  return false
 });
 try{
  const p=f.page, item=p.locator('.quick-session[aria-current="true"]'), dialog=p.getByRole('alertdialog');
  await item.waitFor();await item.click({button:'right'});await p.getByRole('menuitem',{name:'删除',exact:true}).click();await dialog.waitFor();
  await dialog.getByRole('button',{name:'确认删除',exact:true}).click();
  await p.locator('.chat-panel.is-unopened').waitFor();
  await p.locator('.quick-action[aria-label="新建会话"]').click();
  await p.waitForFunction(()=>document.querySelector('.quick-session[aria-current="true"]')?.textContent.trim()==='新会话');
  await p.locator('form.composer').waitFor();
  assert.equal(await p.locator('.chat-panel.is-unopened').count(),0);
  assert.deepEqual(f.errors,[]);
 }finally{await f.close()}
});
