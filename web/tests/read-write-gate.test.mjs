import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createReadWriteGate } from '../isolation.mjs'

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
const tick = () => new Promise(r => setTimeout(r, 5))

test('reads run together; a write waits for running reads, then runs alone; later reads wait for it', async () => {
  const gate = createReadWriteGate(), log = []
  const a = deferred(), b = deferred(), w = deferred()
  const readA = gate.read(async () => { log.push('A start'); await a.promise; log.push('A end') })
  const readB = gate.read(async () => { log.push('B start'); await b.promise; log.push('B end') })
  await tick()
  assert.deepEqual(log, ['A start', 'B start'], 'two reads overlap')
  const write = gate.write(async () => { log.push('W start'); await w.promise; log.push('W end') })
  const readC = gate.read(async () => { log.push('C') })
  await tick()
  assert.ok(!log.includes('W start'), 'the write waits for running reads')
  a.resolve(); await tick()
  assert.ok(!log.includes('W start'))
  b.resolve(); await tick()
  assert.ok(log.includes('W start') && !log.includes('C'), 'a read arriving after the write waits for it')
  w.resolve(); await Promise.all([readA, readB, write, readC])
  assert.deepEqual(log, ['A start', 'B start', 'A end', 'B end', 'W start', 'W end', 'C'])
})

test('failures pass to their caller and never block the gate', async () => {
  const gate = createReadWriteGate()
  await assert.rejects(gate.read(async () => { throw new Error('read failed') }), /read failed/)
  await assert.rejects(gate.write(async () => { throw new Error('write failed') }), /write failed/)
  assert.equal(await gate.read(async () => 'ok'), 'ok')
  assert.equal(await gate.write(async () => 'done'), 'done')
})
