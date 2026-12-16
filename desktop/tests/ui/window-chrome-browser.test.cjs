const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH);
const path = require('node:path');
(async () => {
  const browser = await chromium.launch({channel:'msedge',headless:true});
  try {
    const page=await browser.newPage({viewport:{width:888,height:788}});
    await page.setContent('<main id="app"></main>');
    await page.evaluate(()=>{window.calls=[];window.__TAURI_INTERNALS__={invoke:async(command,args)=>{window.calls.push({command,...args});if(args.action==='toggle_pin')window.pinned=!window.pinned;if(['toggle_pin','pin_state'].includes(args.action))return !!window.pinned;return args.action==='toggle_maximize'}}});
    await page.addScriptTag({path:path.join(__dirname,'../../ui/window-chrome.js')});
    await page.getByRole('button',{name:'应用菜单',exact:true}).click();
    // Same anatomy as the web session context menu (web/tests/menu-style-browser.test.mjs compares it on the real workspace).
    assert.deepEqual(await page.evaluate(()=>{const m=document.querySelector('neo-window-chrome').shadowRoot.querySelector('.menu'),r=m.querySelector('[data-app=check_updates]'),c=getComputedStyle(m),b=getComputedStyle(r);return {radius:c.borderRadius,padding:c.padding,shadow:c.boxShadow,font:c.fontSize+'/'+c.lineHeight,row:[b.display,b.minHeight,b.padding,b.gap,b.borderRadius].join(' '),icon:r.querySelector('svg').getBoundingClientRect().width}}),
      {radius:'0px',padding:'5px',shadow:'rgba(0, 0, 0, 0.2) 0px 6px 20px 0px',font:'12px/18px',row:'flex 32px 7px 10px 9px 0px',icon:15});
    await page.getByRole('menuitem',{name:'返回启动页',exact:true}).click();
    await page.getByRole('button',{name:'最大化',exact:true}).click();
    assert.equal(await page.getByRole('button',{name:'还原窗口',exact:true}).count(),1);
    await page.getByRole('button',{name:'最小化',exact:true}).click();
    await page.getByRole('button',{name:'关闭',exact:true}).click();
    await page.getByRole('button',{name:'应用菜单',exact:true}).focus();await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(()=>document.querySelector('neo-window-chrome').shadowRoot.activeElement.dataset.app),'start_page');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(()=>document.querySelector('neo-window-chrome').shadowRoot.activeElement.dataset.app),'check_updates');
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('button',{name:'应用菜单',exact:true}).getAttribute('aria-expanded'),'false');
    for(const width of [888,760,390]) {
      await page.setViewportSize({width,height:788});
      assert.ok(await page.evaluate(()=>{const s=document.querySelector('neo-window-chrome').shadowRoot;const d=s.querySelector('.drag').getBoundingClientRect(),a=s.querySelector('.app').getBoundingClientRect();return d.left>=a.right||d.top>=a.bottom||d.bottom<=a.top}),`drag does not cover app controls at ${width}`);
    }
    // Workspace-only gear uses frontend navigation, never window/native commands.
    assert.equal(await page.getByRole('button',{name:'全局配置',exact:true}).count(),0);
    await page.evaluate(()=>{window.settingsOpens=0;window.addEventListener('neo:open-settings',()=>window.settingsOpens++);document.documentElement.dataset.neoThemeReady=''});
    await page.getByRole('button',{name:'全局配置',exact:true}).click();
    assert.equal(await page.evaluate(()=>window.settingsOpens),1);
    await page.getByRole('button',{name:'窗口置顶',exact:true}).click();
    assert.equal(await page.getByRole('button',{name:'取消置顶',exact:true}).getAttribute('aria-pressed'),'true');
    const pinStyle = await page.locator('[data-pin-action]').evaluate(el=>({background:getComputedStyle(el).backgroundColor,shadow:getComputedStyle(el).boxShadow}));
    assert.notEqual(pinStyle.shadow,'none');assert.notEqual(pinStyle.background,'rgba(0, 0, 0, 0)');
    await page.getByRole('button',{name:'取消置顶',exact:true}).click();
    assert.equal(await page.locator('[data-pin-action]').getAttribute('aria-pressed'),'false');
    for (const accent of ['#287b82','#d9a556']) {
      await page.evaluate(value=>document.documentElement.style.setProperty('--appearance-accent',value),accent);
      await page.waitForTimeout(160); // Preserve the existing color transition.
      const colors=await page.locator('.accent-control').evaluateAll(els=>els.map(el=>getComputedStyle(el).color));
      assert.equal(colors[0],colors[1]);assert.equal(colors[0],accent==='#287b82'?'rgb(40, 123, 130)':'rgb(217, 165, 86)');
    }
    for (const width of [1180,821,520]) {
      await page.setViewportSize({width,height:788});
      assert.ok(await page.evaluate(()=>{const s=document.querySelector('neo-window-chrome').shadowRoot,g=s.querySelector('[data-settings-action]').getBoundingClientRect(),m=s.querySelector('[data-window=minimize]').getBoundingClientRect(),d=s.querySelector('.drag').getBoundingClientRect();return g.right<=m.left && d.right<=g.left}));
    }
    // The title-bar drag area starts where the session list (resized by the user) ends.
    const geometry=()=>page.evaluate(()=>{const s=document.querySelector('neo-window-chrome').shadowRoot,r=e=>s.querySelector(e).getBoundingClientRect().toJSON();return {drag:r('.drag'),app:r('.app')}});
    await page.setViewportSize({width:1250,height:788});
    assert.equal((await geometry()).drag.left,Math.round(Math.min(280,Math.max(168,1250*.28-64))),'default list width');
    assert.ok((await geometry()).app.top>700,'the app button rests in the list footer');
    await page.evaluate(()=>document.documentElement.style.setProperty('--neo-navigation-width','336px'));
    assert.equal((await geometry()).drag.left,336,'drag area follows a resized list');
    // A folded or hidden list: the app button and its menu move to the title bar, clear of the chat.
    for(const [name,value] of [['navigationCollapsed',''],['controlsLeft','false']]){
      await page.evaluate(([n,v])=>{document.documentElement.dataset[n]=v},[name,value]);
      const g=await geometry();
      assert.ok(g.app.top<=6&&g.app.left<=10&&g.app.bottom<=34,`${name}: app button in the title bar ${JSON.stringify(g.app)}`);
      assert.equal(g.drag.left,42,`${name}: drag area starts after the app button`);
      await page.getByRole('button',{name:'应用菜单',exact:true}).click();
      const box=await page.locator('neo-window-chrome .menu').boundingBox();
      assert.ok(box.y>=g.app.bottom&&box.y<=48&&box.x<=10,`${name}: menu opens below the app button ${JSON.stringify(box)}`);
      await page.keyboard.press('Escape');
      await page.evaluate(n=>{delete document.documentElement.dataset[n]},name);
      assert.ok((await geometry()).app.top>700,`${name}: the app button returns to the list footer`);
    }
    await page.evaluate(()=>document.documentElement.style.removeProperty('--neo-navigation-width'));
    await page.evaluate(()=>delete document.documentElement.dataset.neoThemeReady);
    await page.waitForFunction(()=>document.querySelector('neo-window-chrome').shadowRoot.querySelector('[data-settings-action]').hidden);
    // Native and WebView surfaces follow the page, without per-resize IPC.
    await page.addStyleTag({content: '.shell { background: rgb(17,20,24) } [data-theme=light] .shell { background: rgb(248,249,251) }'});
    await page.evaluate(()=>{const shell=document.createElement('div');shell.className='shell';document.body.append(shell);document.documentElement.dataset.theme='dark'});
    await page.waitForTimeout(100);
    let surface=await page.evaluate(()=>window.calls.filter(c=>c.command.endsWith('|sync_surface')).at(-1));
    assert.deepEqual(surface.color,[17,20,24]);assert.equal(surface.dark,true);
    const before=await page.evaluate(()=>window.calls.filter(c=>c.command.endsWith('|sync_surface')).length);
    for(const width of [520,650,888,760]) await page.setViewportSize({width,height:420});
    await page.waitForTimeout(250);
    assert.equal(await page.evaluate(()=>window.calls.filter(c=>c.command.endsWith('|sync_surface')).length),before);
    await page.evaluate(()=>document.documentElement.dataset.theme='light');await page.waitForTimeout(100);
    surface=await page.evaluate(()=>window.calls.filter(c=>c.command.endsWith('|sync_surface')).at(-1));
    assert.deepEqual(surface.color,[248,249,251]);assert.equal(surface.dark,false);
    const calls=await page.evaluate(()=>window.calls);
    for(const action of ['start_page','toggle_maximize','minimize','close']) assert.ok(calls.some(c=>c.action===action));
    // An embedded frame (a plugin's video player) runs the same init script but gets no window chrome.
    await page.evaluate(()=>{const f=document.createElement('iframe');f.id='embed';f.srcdoc='<!doctype html><body><video controls></video></body>';document.body.append(f)});
    const frame=await (await page.$('#embed')).contentFrame();await frame.waitForLoadState();
    await frame.evaluate(()=>{window.__TAURI_INTERNALS__={invoke:async()=>false}});
    await frame.addScriptTag({path:path.join(__dirname,'../../ui/window-chrome.js')});
    assert.deepEqual(await frame.evaluate(()=>({chrome:document.querySelectorAll('neo-window-chrome').length,desktop:'neoDesktop' in document.documentElement.dataset,padding:document.body.style.paddingTop})),{chrome:0,desktop:false,padding:''});
    // In-page close panel and notices replace native message boxes.
    const closePage=await browser.newPage({viewport:{width:888,height:788}});
    await closePage.setContent('<main id="app"></main>');
    await closePage.evaluate(()=>{
      const root=document.documentElement.style;root.setProperty('--chrome-text','rgb(10, 20, 30)');root.setProperty('--chrome-danger','rgb(200, 0, 0)');root.setProperty('--chrome-muted','rgb(90, 90, 90)');
      window.calls=[];window.pageKeys=0;window.leaveAllowed=false;
      window.addEventListener('keydown',()=>window.pageKeys++);
      window.addEventListener('neo:before-leave',e=>e.detail.waitUntil(Promise.resolve(window.leaveAllowed)));
      window.__TAURI_INTERNALS__={invoke:async(command,args)=>{window.calls.push({command,...args});if(args.action==='exit_app')throw '正在安装、更新或清理，请完成后退出；可以最小化到托盘。';return false}};
    });
    await closePage.addScriptTag({path:path.join(__dirname,'../../ui/window-chrome.js')});
    const shadowEval=fn=>closePage.evaluate(`(${fn})(document.querySelector('neo-window-chrome').shadowRoot)`);
    const actions=()=>closePage.evaluate(()=>window.calls.map(c=>c.action).filter(Boolean));
    const panelOpen=()=>shadowEval(s=>!s.querySelector('.close-menu').hidden);
    const requestClose=()=>closePage.evaluate(()=>window.dispatchEvent(new Event('neo:close-requested')));
    await requestClose();
    assert.ok((await actions()).includes('close_prompt'),'the page acknowledges the close request');
    assert.equal(await panelOpen(),true);
    const panel=await shadowEval(s=>{const m=s.querySelector('.close-menu'),c=s.querySelector('[data-window=close]').getBoundingClientRect(),r=m.getBoundingClientRect(),rows=[...m.querySelectorAll('button')],st=getComputedStyle(m),row=getComputedStyle(rows[0]);
      return {text:m.innerText.replace(/\s+/g,' ').trim(),below:r.top>=c.bottom,right:Math.round(innerWidth-r.right),focus:s.activeElement?.dataset.close,expanded:s.querySelector('[data-window=close]').getAttribute('aria-expanded'),
        radius:st.borderRadius,shadow:st.boxShadow,font:st.fontSize,row:[row.minHeight,row.padding].join(' '),colors:rows.map(b=>getComputedStyle(b).color),heading:getComputedStyle(m.querySelector('.heading')).color}});
    assert.deepEqual(panel,{text:'关闭 Neo 最小化到托盘 后台任务继续运行 退出应用 停止后台与进行中的任务',below:true,right:6,focus:'hide_to_tray',expanded:'true',
      radius:'0px',shadow:'rgba(0, 0, 0, 0.2) 0px 6px 20px 0px',font:'12px',row:'32px 7px 10px',colors:['rgb(10, 20, 30)','rgb(200, 0, 0)'],heading:'rgb(90, 90, 90)'});
    await closePage.keyboard.press('ArrowDown');
    assert.equal(await shadowEval(s=>s.activeElement?.dataset.close),'exit_app');
    await closePage.keyboard.press('ArrowDown');
    assert.equal(await shadowEval(s=>s.activeElement?.dataset.close),'hide_to_tray');
    await closePage.keyboard.press('Escape');
    assert.equal(await panelOpen(),false);
    assert.equal(await shadowEval(s=>s.activeElement?.dataset.window),'close');
    assert.equal(await closePage.evaluate(()=>window.pageKeys),0,'panel keys never reach the page');
    // Clicking close again cancels, without another close request.
    await requestClose();
    const closes=(await actions()).filter(a=>a==='close').length;
    await closePage.getByRole('button',{name:'关闭',exact:true}).click();
    assert.equal(await panelOpen(),false);
    assert.equal((await actions()).filter(a=>a==='close').length,closes);
    await requestClose();await closePage.mouse.click(400,400);
    assert.equal(await panelOpen(),false,'outside click cancels');
    // An exit refusal comes back as an error notice.
    await requestClose();
    await closePage.locator('neo-window-chrome [data-close=exit_app]').click();
    assert.equal(await panelOpen(),false);
    assert.deepEqual(await shadowEval(s=>{const n=s.querySelector('.notice');return {hidden:n.hidden,text:n.textContent,tone:n.dataset.tone,color:getComputedStyle(n).color}}),
      {hidden:false,text:'正在安装、更新或清理，请完成后退出；可以最小化到托盘。',tone:'error',color:'rgb(200, 0, 0)'});
    await requestClose();
    await closePage.locator('neo-window-chrome [data-close=hide_to_tray]').click();
    assert.deepEqual((await actions()).filter(a=>['hide_to_tray','exit_app'].includes(a)),['exit_app','hide_to_tray']);
    await closePage.evaluate(()=>window.dispatchEvent(new CustomEvent('neo:desktop-notice',{detail:{text:'已保存到：C:\\下载\\a.txt',tone:'info'}})));
    assert.deepEqual(await shadowEval(s=>{const n=s.querySelector('.notice');return {hidden:n.hidden,text:n.textContent,tone:n.dataset.tone,color:getComputedStyle(n).color}}),
      {hidden:false,text:'已保存到：C:\\下载\\a.txt',tone:'info',color:'rgb(10, 20, 30)'});
    await closePage.locator('neo-window-chrome .notice').click();
    assert.equal(await shadowEval(s=>s.querySelector('.notice').hidden),true,'a click dismisses the notice');
    // Update and uninstall leave the workspace: both go through the themed leave guard.
    for(const action of ['check_updates','uninstall']){
      await closePage.evaluate(()=>{window.leaveAllowed=false});
      await closePage.getByRole('button',{name:'应用菜单',exact:true}).click();
      await closePage.locator(`neo-window-chrome [data-app=${action}]`).click();
      await closePage.waitForTimeout(50);
      assert.ok(!(await actions()).includes(action),`${action} waits for the leave guard`);
      await closePage.evaluate(()=>{window.leaveAllowed=true});
      await closePage.getByRole('button',{name:'应用菜单',exact:true}).click();
      await closePage.locator(`neo-window-chrome [data-app=${action}]`).click();
      await closePage.waitForFunction(a=>window.calls.some(c=>c.command==='plugin:desktop-chrome|application_action'&&c.action===a),action);
    }
    assert.equal(await shadowEval(s=>s.querySelector('[data-app=check_updates]').textContent),'检查更新');
    console.log('PASS desktop chrome commands, menu keyboard, responsive hit areas, none in embedded frames, close panel and notices');
  } finally {await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
