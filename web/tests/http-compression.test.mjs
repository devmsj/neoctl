import assert from 'node:assert/strict'
import { test } from 'node:test'
import http from 'node:http'
import { once } from 'node:events'
import { Readable } from 'node:stream'
import zlib from 'node:zlib'
import { compressResponse } from '../http-compression.mjs'

const big = JSON.stringify({ items: Array.from({ length: 400 }, (_, i) => ({ id: i, text: 'repeated text '.repeat(4) })) })
async function serve(t, handler) {
  const server = http.createServer((req, res) => { compressResponse(req, res); handler(req, res) })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(() => new Promise(done => { server.closeAllConnections(); server.close(done) }))
  return `http://127.0.0.1:${server.address().port}`
}
/** Raw response: headers plus the decoded body (gunzipped when encoded). */
function get(url, headers = { 'accept-encoding': 'gzip, deflate, br' }) {
  return new Promise((resolve, reject) => http.get(url, { headers }, res => {
    const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => {
      const raw = Buffer.concat(chunks)
      resolve({ headers: res.headers, status: res.statusCode, wire: raw.length, body: (res.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(raw) : raw).toString() })
    })
  }).on('error', reject))
}

test('large JSON is gzipped, small or unaccepted responses are left alone', async t => {
  const base = await serve(t, (req, res) => {
    const body = req.url === '/small' ? '{"ok":true}' : big
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) })
    res.end(body)
  })
  const large = await get(base + '/big')
  assert.equal(large.headers['content-encoding'], 'gzip'); assert.equal(large.headers['content-length'], undefined)
  assert.match(large.headers.vary, /Accept-Encoding/)
  assert.equal(large.body, big); assert.ok(large.wire < big.length / 5)
  assert.equal((await get(base + '/small')).headers['content-encoding'], undefined)
  const plain = await get(base + '/big', {})
  assert.equal(plain.headers['content-encoding'], undefined); assert.equal(plain.body, big)
})

test('binary, ranged and already encoded responses pass through untouched', async t => {
  const base = await serve(t, (req, res) => {
    if (req.url === '/png') { res.setHeader('Content-Type', 'image/png'); res.end(Buffer.alloc(4096)) }
    else if (req.url === '/range') { res.writeHead(206, { 'Content-Type': 'text/plain', 'Content-Range': 'bytes 0-4095/9000' }); res.end('x'.repeat(4096)) }
    else { res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Encoding': 'br' }); res.end(zlib.brotliCompressSync('y'.repeat(4096))) }
  })
  for (const path of ['/png', '/range', '/encoded']) {
    const res = await get(base + path)
    assert.notEqual(res.headers['content-encoding'], 'gzip', path)
  }
})

test('the event stream is compressed and every event arrives at once, not at the end', async t => {
  let writeNext
  const base = await serve(t, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    let n = 0
    writeNext = () => res.write(`event: delta\ndata: ${JSON.stringify({ n: n++, status: { phase: 'running', padding: 'same fields every time '.repeat(20) } })}\n\n`)
    writeNext()
  })
  const res = await new Promise(resolve => http.get(base, { headers: { 'accept-encoding': 'gzip' } }, resolve))
  assert.equal(res.headers['content-encoding'], 'gzip')
  const gunzip = zlib.createGunzip(); res.pipe(gunzip)
  let text = '', wire = 0
  res.on('data', c => { wire += c.length })
  gunzip.on('data', c => { text += c })
  const until = async n => { while ((text.match(/event: delta/g) || []).length < n) await new Promise(r => setTimeout(r, 5)) }
  await until(1)
  for (let i = 2; i <= 30; i++) { writeNext(); await until(i) }
  assert.ok(text.includes('"n":29'))
  assert.ok(wire < text.length / 4, `repeated fields compress across events: ${wire} vs ${text.length}`)
  res.destroy()
})

test('piped streams keep backpressure and arrive complete', async t => {
  const payload = 'line of compressible text\n'.repeat(200_000)
  const base = await serve(t, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    Readable.from((function* () { for (let i = 0; i < payload.length; i += 65536) yield payload.slice(i, i + 65536) })()).pipe(res)
  })
  const res = await get(base)
  assert.equal(res.headers['content-encoding'], 'gzip'); assert.equal(res.body, payload)
})
