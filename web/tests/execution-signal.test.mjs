import test from 'node:test'
import assert from 'node:assert/strict'
import { executionSignal, waitDotStyle } from '../src/execution-signal.mjs'
test('signal follows the selected observation rather than historical/current tool rotation', () => {
 const status={phase:'running_tools',currentTool:{name:'plan_update'}}
 assert.deepEqual(executionSignal(status,'',{toolName:'terminal_control'}),{mode:'tools',tools:['terminal_control']})
 assert.deepEqual(executionSignal(status,'',{kind:'thinking',live:false}),{mode:'tools',tools:['plan_update']})
 assert.deepEqual(executionSignal({phase:'thinking',modelOutput:{kind:'thinking'}},'',{kind:'thinking',live:true}),{mode:'tools',tools:['thinking']})
 assert.deepEqual(executionSignal({phase:'calling_model'},'',{kind:'thinking',live:true}),{mode:'waiting',tools:[]})
 assert.deepEqual(executionSignal({phase:'calling_model',modelOutput:{kind:'text'}},'',{kind:'thinking',live:true}),{mode:'working',tools:[]})
 assert.deepEqual(executionSignal(status),{mode:'tools',tools:['plan_update']})
 assert.deepEqual(executionSignal({phase:'calling_model',modelOutput:{kind:'text'}}),{mode:'working',tools:[]})
})
test('waiting, paused and compaction preserve explicit status precedence',()=>{
 const old={toolName:'file_read'}
 assert.equal(executionSignal({phase:'calling_model'},'',old).mode,'waiting')
 assert.equal(executionSignal({phase:'compacting'},'',old).mode,'compacting')
 assert.equal(executionSignal({phase:'calling_model'},'paused',old).mode,'paused')
 assert.ok(waitDotStyle(8,180000)['--rest'] > waitDotStyle(8,0)['--rest'])
})
