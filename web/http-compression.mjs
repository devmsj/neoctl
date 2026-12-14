// Transport compression for every response leaving the web server: JSON, assets and the event stream.
// Decided when headers are written, so handlers (static files, the in-process core, the runtime proxy) stay unaware.
// The event stream is one gzip stream flushed after each write: events arrive immediately, and the fields repeated
// from event to event compress against the earlier ones.
import zlib from 'node:zlib';

const COMPRESSIBLE = /^(?:text\/|application\/(?:json|javascript|xml|x-ndjson|manifest\+json)|image\/svg\+xml)/i;
const MIN_BYTES = 1024;

export function compressResponse(req, res) {
  if (req.method === 'HEAD' || !/\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''))) return;
  const write = res.write.bind(res), end = res.end.bind(res), writeHead = res.writeHead.bind(res);
  let decided = false, gzip = null, eventStream = false;

  function decide(firstChunkBytes) {
    if (decided) return;
    decided = true;
    const type = String(res.getHeader('content-type') || '');
    const declared = Number(res.getHeader('content-length'));
    const size = Number.isFinite(declared) && res.hasHeader('content-length') ? declared : firstChunkBytes;
    if (res.statusCode < 200 || [204, 206, 304].includes(res.statusCode) || res.hasHeader('content-encoding') || res.hasHeader('content-range')
      || !COMPRESSIBLE.test(type) || /no-transform/i.test(String(res.getHeader('cache-control') || ''))) return;
    eventStream = /^text\/event-stream/i.test(type);
    if (!eventStream && size !== undefined && size < MIN_BYTES) return;
    const vary = String(res.getHeader('vary') || '');
    if (!/accept-encoding|\*/i.test(vary)) res.setHeader('Vary', vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding');
    res.setHeader('Content-Encoding', 'gzip');
    res.removeHeader('Content-Length');
    gzip = zlib.createGzip({ level: eventStream ? 5 : 6 });
    gzip.on('data', chunk => { if (!write(chunk)) gzip.pause(); });
    gzip.on('end', () => end());
    gzip.on('error', () => res.destroy());
    // Backpressure both ways: the socket paces gzip; gzip's own buffer paces writers such as pipe().
    res.on('drain', () => gzip?.resume());
    gzip.on('drain', () => res.emit('drain'));
    res.once('close', () => { if (!res.writableFinished) gzip?.destroy(); });
  }

  res.writeHead = function (statusCode, reason, headers) {
    if (typeof reason !== 'string') { headers = reason; reason = undefined; }
    res.statusCode = statusCode;
    if (Array.isArray(headers)) {
      for (let i = 0; i + 1 < headers.length; i += 2) res.setHeader(headers[i], headers[i + 1]);
    } else if (headers) {
      for (const [key, value] of Object.entries(headers)) if (value !== undefined) res.setHeader(key, value);
    }
    decide();
    return reason === undefined ? writeHead(statusCode) : writeHead(statusCode, reason);
  };
  res.write = function (chunk, encoding, callback) {
    if (!decided && !res.headersSent) decide(byteLength(chunk, encoding));
    if (!gzip) return write(chunk, encoding, callback);
    const ok = gzip.write(chunk, typeof encoding === 'string' ? encoding : undefined, typeof encoding === 'function' ? encoding : callback);
    if (eventStream) gzip.flush(zlib.constants.Z_SYNC_FLUSH);
    return ok;
  };
  res.end = function (chunk, encoding, callback) {
    if (typeof chunk === 'function') { callback = chunk; chunk = undefined; }
    else if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
    if (!decided && !res.headersSent) decide(chunk === undefined || chunk === null ? 0 : byteLength(chunk, encoding));
    if (!gzip) return end(chunk, encoding, callback);
    if (callback) res.once('finish', callback);
    if (chunk !== undefined && chunk !== null) gzip.end(chunk, encoding); else gzip.end();
    return res;
  };
}

function byteLength(chunk, encoding) {
  if (chunk === undefined || chunk === null) return 0;
  return typeof chunk === 'string' ? Buffer.byteLength(chunk, typeof encoding === 'string' ? encoding : 'utf8') : chunk.length;
}
