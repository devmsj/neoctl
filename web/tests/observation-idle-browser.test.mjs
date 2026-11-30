import assert from 'node:assert/strict'
import { createObservabilityBrowser, observabilitySnapshot } from './observability-browser-fixture.mjs'
const readLine={id:1,kind:'tool',toolName:'file_read',text:'first',activity:{phase:'completed',input:{path:'test.txt'}},observation:{kind:'text',text:'first'},titleStatus:'success'}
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
 await page.waitForTimeout(3500);assert.equal(await main.isVisible(),true)
 await page.waitForTimeout(2300);assert.equal(await main.isVisible(),false)

 // Equal snapshots (new objects, same content) and unrelated re-renders while waiting for the model never bring it back.
 for(let i=0;i<3;i++){await sync(JSON.parse(JSON.stringify(snapshot)));await page.waitForTimeout(300)}
 await sync({...snapshot,backgroundTaskCount:0,status:{phase:'thinking'}});await page.waitForTimeout(400)
 assert.equal(await main.isVisible(),false,'identical content does not reopen an idle-hidden preview')

 // Real new content does.
 snapshot=observabilitySnapshot({busy:true,status:{phase:'tool'},lines:[{...readLine,text:'new content',observation:{kind:'text',text:'new content'}}]})
 await sync(snapshot);await main.waitFor()
 assert.equal(await main.isVisible(),true)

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
 console.log('PASS observation idle: shown only for live work, hidden after idle, reappears only on new content')
}finally{await fixture.close()}
