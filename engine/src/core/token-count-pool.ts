import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";

/**
 * Exact BPE token counts computed off the main thread. Tokenizing a long context costs hundreds of
 * milliseconds; on the event loop that stalls every session, list and stream sharing the process.
 *
 * Workers are unref'd (never keep the process alive). One stays resident (prewarmed by the web server);
 * extra ones start under load and exit after an idle period to return their tokenizer tables (~60 MB
 * each). Any failure resolves to `undefined` so the caller falls
 * back to counting synchronously: results are identical either way, only where the work runs differs.
 */

const IDLE_EXIT_MS = 120_000;
/** Big batches are split so both workers share them; tiny ones go to one worker in one message. */
const SPLIT_MIN_CHARS = 64 * 1024;

const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const mod = require(workerData.tokenizerPath);
const encode = mod.encode || (mod.default && mod.default.encode);
parentPort.postMessage({ ready: true });
parentPort.on("message", ({ id, texts }) => {
  try {
    if (!encode) throw new Error("gpt-tokenizer has no encode()");
    const counts = new Array(texts.length);
    // Sentinel text such as <|endoftext|> can appear in a quoted provider error. Counting must not reject
    // it: a worker failure here degrades every state/history load for the session.
    for (let i = 0; i < texts.length; i++) counts[i] = encode(texts[i], { disallowedSpecial: new Set() }).length;
    parentPort.postMessage({ id, counts });
  } catch (error) {
    parentPort.postMessage({ id, error: String((error && error.message) || error) });
  }
});
`;

interface Pending { resolve: (counts: number[] | undefined) => void; size: number }
/** ready: the tokenizer is loaded. Until then a message would wait out the worker's ~200 ms boot. */
interface PoolWorker { worker: Worker; pending: Map<number, Pending>; load: number; ready: boolean; idleTimer?: ReturnType<typeof setTimeout> }

let tokenizerPath: string | null | undefined;
let disabled = false;
let failures = 0;
let nextId = 0;
const workers: PoolWorker[] = [];

function resolveTokenizerPath(): string | undefined {
  if (tokenizerPath === undefined) {
    try { tokenizerPath = createRequire(import.meta.url).resolve("gpt-tokenizer"); }
    catch { tokenizerPath = null; }
  }
  return tokenizerPath ?? undefined;
}

export function tokenWorkerLimit(): number {
  const configured = Number(process.env.NEO_TOKEN_WORKERS);
  if (Number.isInteger(configured) && configured >= 0) return Math.min(configured, 8);
  return Math.max(1, Math.min(2, availableParallelism() - 1));
}

function retire(entry: PoolWorker, reason?: string): void {
  const index = workers.indexOf(entry);
  if (index >= 0) workers.splice(index, 1);
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  for (const pending of entry.pending.values()) pending.resolve(undefined);
  entry.pending.clear();
  if (reason) void entry.worker.terminate().catch(() => undefined);
}

function spawn(path: string): PoolWorker | undefined {
  try {
    // execArgv: [] so the worker does not inherit the parent's preloads (--import, --require), inspector or
    // profiler flags: it only needs plain CommonJS require, and inherited preloads would run in every worker.
    const worker = new Worker(WORKER_SOURCE, { eval: true, execArgv: [], workerData: { tokenizerPath: path } });
    const entry: PoolWorker = { worker, pending: new Map(), load: 0, ready: false };
    worker.on("message", (message: { id: number; counts?: number[]; error?: string; ready?: boolean }) => {
      if (message.ready) { entry.ready = true; scheduleIdleExit(entry); return; }
      const pending = entry.pending.get(message.id);
      if (!pending) return;
      entry.pending.delete(message.id);
      entry.load -= pending.size;
      if (message.counts && !message.error) failures = 0;
      // Idle workers never keep the process alive; busy ones do, so an awaited count always arrives.
      if (!entry.pending.size) worker.unref();
      pending.resolve(message.counts && !message.error ? message.counts : undefined);
      scheduleIdleExit(entry);
    });
    // A crashed or failing worker is dropped; its callers fall back to the main thread. Repeated failures
    // (e.g. a tokenizer that cannot load in a worker) disable the pool instead of respawning forever.
    worker.on("error", () => { if (++failures >= 3) disabled = true; retire(entry, "error"); });
    worker.on("exit", () => retire(entry));
    // unref only after the listeners are attached: adding a "message" listener re-refs the worker's port.
    worker.unref();
    workers.push(entry);
    return entry;
  } catch {
    disabled = true;
    return undefined;
  }
}

function scheduleIdleExit(entry: PoolWorker): void {
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  // The first worker stays resident (unref'd, so it never holds the process open): starting a worker and
  // loading the tokenizer costs ~200 ms, which would otherwise land on the next session open after a pause.
  if (entry.pending.size || workers[0] === entry) return;
  entry.idleTimer = setTimeout(() => { if (!entry.pending.size && workers[0] !== entry) retire(entry, "idle"); }, IDLE_EXIT_MS);
  entry.idleTimer.unref?.();
}

function pickWorkers(count: number): PoolWorker[] {
  const path = resolveTokenizerPath();
  if (!path || disabled) return [];
  const limit = tokenWorkerLimit();
  while (workers.length < Math.min(limit, count)) if (!spawn(path)) break;
  // A worker still booting joins later batches; this one goes to the ready workers alone, unless none is
  // ready yet (first use), when waiting for a boot is unavoidable anyway.
  const ready = workers.filter((entry) => entry.ready);
  return [...(ready.length ? ready : workers)].sort((a, b) => a.load - b.load).slice(0, count);
}

function send(entry: PoolWorker, texts: string[]): Promise<number[] | undefined> {
  const id = ++nextId, size = texts.reduce((total, text) => total + text.length, 0);
  if (entry.idleTimer) { clearTimeout(entry.idleTimer); entry.idleTimer = undefined; }
  entry.load += size;
  return new Promise((resolve) => {
    entry.pending.set(id, { resolve, size });
    entry.worker.ref();
    try { entry.worker.postMessage({ id, texts }); }
    catch {
      entry.pending.delete(id); entry.load -= size;
      if (!entry.pending.size) entry.worker.unref();
      resolve(undefined);
    }
  });
}

/** Exact token counts for each text, or `undefined` when workers are unavailable (count synchronously instead). */
export async function countTokensInWorkers(texts: readonly string[]): Promise<number[] | undefined> {
  if (!texts.length) return [];
  if (tokenWorkerLimit() === 0) return undefined;
  const totalChars = texts.reduce((total, text) => total + text.length, 0);
  const pool = pickWorkers(totalChars >= SPLIT_MIN_CHARS && texts.length > 1 ? tokenWorkerLimit() : 1);
  if (!pool.length) return undefined;
  // Contiguous slices of roughly equal size keep each message small and the order trivial to restore.
  const slices: string[][] = pool.map(() => []);
  const target = totalChars / pool.length;
  let slice = 0, filled = 0;
  for (const text of texts) {
    if (filled >= target && slice < pool.length - 1) { slice++; filled = 0; }
    slices[slice]!.push(text); filled += text.length;
  }
  const results = await Promise.all(slices.map((part, index) => part.length ? send(pool[index]!, part) : Promise.resolve([] as number[])));
  if (results.some((part) => !part)) return undefined;
  return results.flat() as number[];
}

/**
 * Starts the resident worker ahead of the first count (server startup), so the first session open does not
 * wait for a worker to boot and load the tokenizer. The tokenizer loads in the worker's own thread.
 */
export function prewarmTokenWorkers(): void {
  if (tokenWorkerLimit() === 0) return;
  pickWorkers(1);
}

/** Test/shutdown hook: stop all workers now. */
export async function stopTokenWorkers(): Promise<void> {
  const current = [...workers];
  for (const entry of current) retire(entry);
  await Promise.all(current.map((entry) => entry.worker.terminate().catch(() => undefined)));
}

/** Diagnostics for tests. */
export function tokenWorkerCount(): number { return workers.length; }
