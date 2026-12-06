import { WebRuntimeRouter } from './core-runtime.mjs';

const INSTALL_KEY = Symbol.for('neoctl-web.runtime-router-session-hubs');
const routerTimers = new WeakMap();
const routerAccessTimes = new WeakMap();

export function installRuntimeRouterIdleCleanup(options = {}) {
  const prototype = WebRuntimeRouter.prototype;
  if (prototype[INSTALL_KEY]) return;
  prototype[INSTALL_KEY] = true;

  const idleMs = Math.max(60_000, positiveNumber(options.idleMs || process.env.NEO_RUNTIME_IDLE_MS, 15 * 60_000));
  const maxSessions = Math.max(1, positiveNumber(options.maxSessions || process.env.NEO_RUNTIME_MAX_SESSIONS, 64));
  const originalGet = prototype.get;

  prototype.get = function getSharedSessionRuntime(scope = {}) {
    // New cores own hub promotion, tab bindings and wake-aware retirement. Keep this shim for older packages.
    if (this.managesSessionHubs) return originalGet.call(this, scope);
    const tabId = normalizeScopeValue(scope.tabId);
    const sessionId = normalizeScopeValue(scope.sessionId);
    this.assertSessionAvailable?.(sessionId);
    const key = sessionId ? `session:${sessionId}` : tabId ? `tab:${tabId}` : '__default__';
    let result = this.repls?.get(key);

    if (!result && sessionId && this.repls?.size) {
      // One writer per session: a bootstrap runtime (any tab, not only the caller's) that already
      // holds this session becomes its hub instead of a second engine being restored from disk.
      result = adoptSessionHolder(this, originalGet, key, sessionId, tabId);
      this.repls.set(key, result);
    }

    if (!result) {
      result = originalGet.call(this, sessionId ? { sessionId } : tabId ? { tabId } : {});
    }

    touchRuntime(this, key);
    scheduleCleanup(this, key, result, idleMs);
    void enforceSessionLimit(this, maxSessions);
    return result;
  };
}

const PENDING = Symbol('pending');
function adoptSessionHolder(router, originalGet, sessionKey, sessionId, tabId) {
  // Session hubs stay bound to their own session; only bootstrap runtimes can hold another one.
  const candidates = [...router.repls.entries()].filter(([key]) => key !== sessionKey && !key.startsWith('session:'));
  // The caller's own bootstrap first: the usual promotion never waits on other runtimes.
  const ownKey = tabId ? `tab:${tabId}` : undefined;
  candidates.sort(([left], [right]) => Number(right === ownKey) - Number(left === ownKey));
  let adopted;
  adopted = (async () => {
    for (const [key, promise] of candidates) {
      let repl;
      // Only the caller's own bootstrap is awaited. Another tab's runtime that is still starting cannot
      // hold the session yet, and waiting on it would stall this request behind an unrelated cold start.
      try { repl = key === ownKey ? await promise : await Promise.race([promise, Promise.resolve(PENDING)]); } catch { continue; }
      if (repl === PENDING) continue;
      if (runtimeSessionId(repl) !== sessionId || router.repls?.get(key) !== promise) continue;
      router.repls.delete(key);
      clearRuntimeTimer(router, key);
      clearRuntimeAccessTime(router, key);
      return repl;
    }
    if (router.repls?.get(sessionKey) === adopted) router.repls.delete(sessionKey);
    return originalGet.call(router, { sessionId });
  })();
  return adopted;
}

function scheduleCleanup(router, key, replPromise, idleMs) {
  let timers = routerTimers.get(router);
  if (!timers) {
    timers = new Map();
    routerTimers.set(router, timers);
  }
  clearTimeout(timers.get(key));
  const timer = setTimeout(async () => {
    timers.delete(key);
    if (router.repls?.get(key) !== replPromise) return;
    let repl;
    try { repl = await replPromise; } catch { return; }
    if (isRuntimeActive(repl)) {
      scheduleCleanup(router, key, replPromise, idleMs);
      return;
    }
    router.repls.delete(key);
    clearRuntimeAccessTime(router, key);
  }, idleMs);
  timer.unref?.();
  timers.set(key, timer);
}

async function enforceSessionLimit(router, maxSessions) {
  const entries = [...(router.repls?.entries() || [])]
    .filter(([key]) => key.startsWith('session:'));
  if (entries.length <= maxSessions) return;

  const accessTimes = routerAccessTimes.get(router) || new Map();
  entries.sort(([left], [right]) => (accessTimes.get(left) || 0) - (accessTimes.get(right) || 0));
  let overflow = entries.length - maxSessions;
  for (const [key, promise] of entries) {
    if (overflow <= 0) break;
    if (router.repls?.get(key) !== promise) continue;
    let repl;
    try { repl = await promise; } catch { repl = undefined; }
    if (repl && isRuntimeActive(repl)) continue;
    if (router.repls?.get(key) !== promise) continue;
    router.repls.delete(key);
    clearRuntimeTimer(router, key);
    clearRuntimeAccessTime(router, key);
    overflow -= 1;
  }
}

function isRuntimeActive(repl) {
  return Boolean(
    repl?.busy
      || repl?.subscribers?.size > 0
      || repl?.backgroundSessionRuns?.size > 0
      || Number(repl?.backgroundTaskCount || 0) > 0
  );
}

function runtimeSessionId(repl) {
  return String(repl?.runtime?.engine?.snapshot?.().session?.sessionId || '').trim();
}

function touchRuntime(router, key) {
  let accessTimes = routerAccessTimes.get(router);
  if (!accessTimes) {
    accessTimes = new Map();
    routerAccessTimes.set(router, accessTimes);
  }
  accessTimes.set(key, Date.now());
}

function clearRuntimeTimer(router, key) {
  const timers = routerTimers.get(router);
  if (!timers) return;
  clearTimeout(timers.get(key));
  timers.delete(key);
}

function clearRuntimeAccessTime(router, key) {
  routerAccessTimes.get(router)?.delete(key);
}

function normalizeScopeValue(value) {
  const normalized = String(value || '').trim();
  return normalized || undefined;
}

function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function runtimeScopeKey(scope = {}) {
  const sessionId = normalizeScopeValue(scope.sessionId);
  if (sessionId) return `session:${sessionId}`;
  const tabId = normalizeScopeValue(scope.tabId);
  if (tabId) return `tab:${tabId}`;
  return '__default__';
}
