import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'
const readLine={id:1,kind:'tool',toolName:'file_read',text:'test.txt:1-1/1',activity:{phase:'completed',input:{path:'test.txt'}},observation:{path:'test.txt',startLine:1,endLine:1,totalLines:1,content:'1\tfirst'},titleStatus:'success'}
// The automatic preview belongs to a run in progress.
let snapshot=observabilitySnapshot({busy:true,status:{phase:'tool'},lines:[readLine]})
const fixture=await createObservabilityBrowser(()=>snapshot)
const {page}=fixture
const sync=s=>page.evaluate(s=>window.idleSync(s),s)
try {
 await page.addInitScript(()=>{
  window.EventSource=class{constructor(){window.idleEvents=this;this.listeners={}}addEventListener(k,fn){this.listeners[k]=fn}close(){}}
  window.idleSync=s=>window.idleEvents.listeners.sync({data:JSON.stringify(s)})
 })
 await page.reload()
 const main=page.locator('.tool-observation.is-main')
 await main.waitFor()
 // Idle dims the preview in place: it keeps its space, so nothing below moves.
 const idle=()=>main.evaluate(el=>el.classList.contains('is-idle'))
 const slot=()=>page.locator('.observation-feed').evaluate(el=>el.getBoundingClientRect().height)
 await page.waitForTimeout(3500);assert.equal(await idle(),false)
 const height=await slot()
 // The 5s idle clock starts once the content has finished scrolling into view.
 await page.waitForFunction(()=>document.querySelector('.tool-observation.is-main')?.classList.contains('is-idle'),null,{timeout:6000})
 assert.equal(await main.isVisible(),true,'idle preview stays');assert.equal(await slot(),height,'keeping its space')

 // Equal snapshots (new objects, same content) and unrelated re-renders while waiting for the model never brighten it.
 for(let i=0;i<3;i++){await sync(JSON.parse(JSON.stringify(snapshot)));await page.waitForTimeout(300)}
 await sync({...snapshot,backgroundTaskCount:0,status:{phase:'thinking'}});await page.waitForTimeout(400)
 assert.equal(await idle(),true,'identical content does not wake an idle preview')

 // Real new content does.
 snapshot=observabilitySnapshot({busy:true,status:{phase:'tool'},lines:[{...readLine,observation:{...readLine.observation,content:'1\tnew content'}}]})
 await sync(snapshot);await page.waitForTimeout(300)
 assert.equal(await idle(),false)

 // A finished run shows no preview, even when its last step was a tool (a subagent ends on its final report).
 const report={id:2,kind:'tool',toolName:'subagent_report',text:'',activity:{phase:'completed',input:{content:'done',status:'completed'}},observation:{report:'done'},titleStatus:'success',agentComm:{kind:'final',direction:'up',text:'done',status:'completed'}}
 await sync(observabilitySnapshot({busy:false,status:{phase:'ready'},lines:[readLine,report]}))
 await main.waitFor({state:'detached'})

 // A subagent still running keeps its preview although the main view is idle.
 const run={id:3,kind:'tool',toolName:'subagent_run',text:'',activity:{phase:'completed',input:{description:'核对'}},observation:{status:'async_launched',task_id:'task-live',run_generation:1},titleStatus:'success'}
 const agent={kind:'agent',taskId:'task-live',agentId:'a1',status:'running',description:'核对',runGeneration:1,progress:{visibleText:{channel:'visible',redactionVersion:1,runGeneration:1,text:'正在核对接口'}},reports:[]}
 await sync(observabilitySnapshot({busy:false,status:{phase:'ready'},lines:[readLine,run],backgroundTasks:[agent],backgroundTaskCount:1}))
 await main.waitFor()
 assert.equal(await main.innerText(),'正在核对接口')
 await sync(observabilitySnapshot({busy:false,status:{phase:'ready'},lines:[readLine,run],backgroundTasks:[],agentTaskHistory:[{...agent,status:'completed'}]}))
 await main.waitFor({state:'detached'})

 assert.deepEqual(fixture.errors,[])
 console.log('PASS observation idle: shown only for live work, dims in place after idle, wakes only on new content')
}finally{await fixture.close()}
