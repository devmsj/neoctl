import localFs from "node:fs/promises";
import { spawn, type ChildProcess } from "node:child_process";
import { dockerArgs, dockerContainer, dockerEnabled, dockerHostEnv, dockerRun } from "./docker.js";

const OPERATIONS = ["stat", "lstat", "readFile", "writeFile", "appendFile", "mkdir", "readdir", "access", "realpath", "rename", "rm", "rmdir", "unlink", "copyFile", "truncate"];
const READ_ONLY = new Set(["stat", "lstat", "readFile", "readdir", "access", "realpath"]);
/** Operations whose duration grows with the size of a tree or file; they get the long timeout. */
const LONG_RUNNING = new Set(["rm", "rmdir", "copyFile", "rename"]);

/** Tunables; exported so tests can shorten them. */
export const containerChannelLimits = {
  /** Largest JSON line either side sends, in bytes. Larger results are answered with EFBIG by the worker. */
  maxMessageBytes: 48 * 1024 * 1024,
  requestTimeoutMs: 60_000,
  longRequestTimeoutMs: 10 * 60_000,
  /** A busy worker silent for this long is pinged; it is replaced if the ping is not answered in pingTimeoutMs. */
  heartbeatMs: 5_000,
  pingTimeoutMs: 10_000,
  startTimeoutMs: 20_000,
  idleCloseMs: 5 * 60_000,
  /** Requests abandoned by their timeout but still running in a worker before it is retired. */
  abandonedLimit: 2,
  readAttempts: 3,
};

// Shared by both transports: encodes results (Buffers, Stats, Dirents) as JSON-safe values.
const encoder = (maxBytes: number) => String.raw`
const fs = require('node:fs/promises');
const allowed = new Set(${JSON.stringify(OPERATIONS)});
const MAX = ${maxBytes};
const tooLarge = what => Object.assign(new Error(what + ' exceeds the ' + MAX + '-byte reply limit of the container file channel'), { code: 'EFBIG' });
const encode = v => {
  if (Buffer.isBuffer(v)) return { $buffer: v.toString('base64') };
  if (v && typeof v.isFile === 'function') return {
    name: v.name, size: v.size, mode: v.mode, mtimeMs: v.mtimeMs,
    $kind: v.isFile() ? 'file' : v.isDirectory() ? 'directory' : v.isSymbolicLink() ? 'symlink' : 'other'
  };
  if (Array.isArray(v)) return v.map(encode);
  return v;
};
const run = async (op, args) => {
  if (!allowed.has(op)) throw new Error('Unsupported file operation');
  const decoded = args.map(v => v && v.$buffer !== undefined ? Buffer.from(v.$buffer,'base64') : v);
  if (op === 'readFile' && typeof decoded[0] === 'string') {
    // Refuse before reading a file whose encoded reply could not fit.
    const stat = await fs.stat(decoded[0]);
    const text = typeof decoded[1] === 'string' || (decoded[1] && decoded[1].encoding);
    const encoded = text ? stat.size : Math.ceil(stat.size / 3) * 4;
    if (stat.isFile() && encoded > MAX) throw tooLarge('The file is ' + stat.size + ' bytes; its encoded content (' + encoded + ' bytes)');
  }
  return encode(await fs[op](...decoded));
};`;

// One request per process; only used when the operator disables the channel (NEO_CONTAINER_FS_CHANNEL=0).
// This small transport program is sent as an argument; no host paths or application code are mounted.
const program = encoder(32 * 1024 * 1024) + String.raw`
const chunks = [];
process.stdin.on('data', c => chunks.push(c));
process.stdin.on('end', async () => {
  try {
    const { op, args } = JSON.parse(Buffer.concat(chunks).toString());
    process.stdout.write(JSON.stringify({ value: await run(op, args) }));
  } catch (e) { process.stdout.write(JSON.stringify({ error: e.message, code: e.code })); }
});`;

// A long-lived worker: announces itself, then answers one JSON request per line by id (concurrently).
// Oversized replies become EFBIG errors for that request. On stdin end it stops reading but finishes and
// answers what is in flight; the process then exits on its own.
const serverProgram = (maxBytes: number) => encoder(maxBytes) + String.raw`
const out = line => process.stdout.write(line + '\n');
const answer = async line => {
  let id;
  try {
    const request = JSON.parse(line); id = request.id;
    if (request.op === 'ping') return out(JSON.stringify({ id, value: 'pong' }));
    const reply = JSON.stringify({ id, value: await run(request.op, request.args) });
    const size = Buffer.byteLength(reply);
    if (size > MAX) throw tooLarge('The ' + request.op + ' result (' + size + ' bytes encoded)');
    out(reply);
  } catch (e) { out(JSON.stringify({ id, error: String(e && e.message || e), code: e && e.code })); }
};
let parts = [];
process.stdin.on('data', chunk => {
  let start = 0, index;
  while ((index = chunk.indexOf(10, start)) >= 0) {
    parts.push(chunk.subarray(start, index)); start = index + 1;
    const line = Buffer.concat(parts).toString(); parts = [];
    if (line.trim()) answer(line);
  }
  if (start < chunk.length) parts.push(chunk.subarray(start));
});
process.stdout.on('error', () => {});
out(JSON.stringify({ ready: process.pid }));`;

function request(op: string, args: unknown[]): string {
  return JSON.stringify({ op, args: args.map(value => Buffer.isBuffer(value) ? { $buffer: value.toString("base64") } : value) });
}
function restore(v: any): any {
  if (v?.$buffer !== undefined) return Buffer.from(v.$buffer, "base64");
  if (v?.$kind) return { ...v, mtime: new Date(v.mtimeMs || 0), isFile: () => v.$kind === "file", isDirectory: () => v.$kind === "directory", isSymbolicLink: () => v.$kind === "symlink" };
  return Array.isArray(v) ? v.map(restore) : v;
}
function unwrap(envelope: { value?: unknown; error?: string; code?: string }): any {
  if (envelope.error) throw Object.assign(new Error(envelope.error), { code: envelope.code });
  return restore(envelope.value);
}
function decode(result: Buffer): any {
  return unwrap(JSON.parse(result.toString()));
}

const transportError = (message: string) => Object.assign(new Error(`Container operation failed: ${message}`), { transport: true });
/** A write that reached the worker but whose outcome is unknown. It is never retried automatically. */
const uncertainWrite = (op: string, reason: string) => Object.assign(
  new Error(`Container ${op} may or may not have been applied: ${reason}. Check the current state of the affected path before retrying.`),
  { transport: true, uncertain: true });

interface Request {
  id: number; op: string; line: string; readOnly: boolean; attempts: number;
  resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout; worker?: Worker;
}

class Worker {
  ready = false;
  exited = false;
  retiring = false;
  pid?: number;
  abandoned = 0;
  diagnostic = "";
  readonly pending = new Map<number, Request>();
  readonly startedAt = Date.now();
  lastHeard = Date.now();
  pingSentAt = 0;
  parts: Buffer[] = [];
  partBytes = 0;
  constructor(readonly child: ChildProcess, readonly container: string) {}
}

/**
 * The only transport for async container file operations: one persistent `docker exec` worker shared by the
 * process. A dead worker is replaced on demand (with backoff while the container is unavailable); reads it
 * had in flight are retried, writes it had received fail as "may or may not have been applied", queued
 * requests go to the replacement. Slow requests only time out themselves; a worker is replaced only when it
 * stops answering pings. The worker never keeps the server alive: only outstanding requests do.
 */
class ContainerFileChannel {
  private worker?: Worker;
  private readonly queue: Request[] = [];
  private nextId = 1;
  private failures = 0;
  private lastError = "";
  private startTimer?: NodeJS.Timeout;
  private ticker?: NodeJS.Timeout;
  private idleTimer?: NodeJS.Timeout;

  call(op: string, args: unknown[]): Promise<any> {
    const id = this.nextId++;
    const line = `{"id":${id},${request(op, args).slice(1)}\n`;
    const limit = containerChannelLimits.maxMessageBytes;
    if (Buffer.byteLength(line) > limit) {
      return Promise.reject(Object.assign(new Error(`Container ${op} request is larger than the ${limit}-byte limit of the container file channel`), { code: "EFBIG" }));
    }
    return new Promise((resolve, reject) => {
      const timeout = LONG_RUNNING.has(op) ? containerChannelLimits.longRequestTimeoutMs : containerChannelLimits.requestTimeoutMs;
      const entry: Request = { id, op, line, readOnly: READ_ONLY.has(op), attempts: 0, resolve, reject, timer: setTimeout(() => this.expire(entry, timeout), timeout) };
      let worker: Worker | undefined;
      try { worker = this.available(); } catch (error) { clearTimeout(entry.timer); reject(error); return; }
      if (worker) this.send(worker, entry); else this.queue.push(entry);
      this.refresh();
    });
  }

  /** The ready worker for the configured container; starts one when there is none. */
  private available(): Worker | undefined {
    const container = dockerContainer();
    if (this.worker && this.worker.container !== container) this.retire(this.worker);
    if (!this.worker && !this.startTimer) {
      this.start();
      if (!this.worker) throw transportError(this.lastError);
    }
    return this.worker?.ready ? this.worker : undefined;
  }

  private start(): void {
    this.startTimer = undefined;
    let child: ChildProcess;
    let container: string;
    try {
      container = dockerContainer();
      child = spawn("docker", dockerArgs(["node", "-e", serverProgram(containerChannelLimits.maxMessageBytes)]), { env: dockerHostEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch (error) { this.lastError = (error as Error).message; this.failQueue(this.lastError); return; }
    const worker = new Worker(child, container);
    this.worker = worker;
    for (const stream of [child, child.stdin, child.stdout, child.stderr] as { unref?: () => void }[]) stream?.unref?.();
    child.stdout!.on("data", (chunk: Buffer) => this.receive(worker, chunk));
    child.stderr!.on("data", chunk => { worker.diagnostic = (worker.diagnostic + chunk).slice(-2000); });
    child.stdin!.on("error", () => {});
    child.once("error", error => this.lost(worker, error.message, (error as { code?: string }).code === "ENOENT"));
    child.once("close", code => this.lost(worker, worker.diagnostic.trim() || `exited with code ${code}`));
    this.schedule();
  }

  private schedule(): void {
    if (this.ticker) return;
    const interval = Math.max(50, Math.min(1000, containerChannelLimits.heartbeatMs / 2, containerChannelLimits.pingTimeoutMs / 2));
    this.ticker = setTimeout(() => {
      this.ticker = undefined;
      this.check();
      if (this.worker) this.schedule();
    }, interval);
    this.ticker.unref();
  }

  private receive(worker: Worker, chunk: Buffer): void {
    worker.lastHeard = Date.now();
    let start = 0;
    let index: number;
    while ((index = chunk.indexOf(10, start)) >= 0) {
      worker.parts.push(chunk.subarray(start, index));
      start = index + 1;
      const line = Buffer.concat(worker.parts).toString();
      worker.parts = []; worker.partBytes = 0;
      if (line.trim()) this.settle(worker, line);
      if (worker.exited) return;
    }
    if (start < chunk.length) { worker.parts.push(chunk.subarray(start)); worker.partBytes += chunk.length - start; }
    // The worker itself refuses oversized replies, so this only catches a broken worker.
    if (worker.partBytes > containerChannelLimits.maxMessageBytes + 1024 * 1024) this.kill(worker, "the container file worker broke the reply size limit");
  }

  private settle(worker: Worker, line: string): void {
    let envelope: { id?: number; ready?: number; value?: unknown; error?: string; code?: string };
    try { envelope = JSON.parse(line); } catch { this.kill(worker, "the container file worker sent an invalid reply"); return; }
    if (envelope.ready !== undefined) {
      worker.ready = true; worker.pid = envelope.ready;
      this.failures = 0; this.lastError = "";
      if (worker === this.worker) this.flush(worker);
      return;
    }
    const entry = typeof envelope.id === "number" ? worker.pending.get(envelope.id) : undefined;
    if (!entry) return; // a ping reply, or a request already given up by its timeout
    worker.pending.delete(entry.id);
    clearTimeout(entry.timer);
    try { entry.resolve(unwrap(envelope)); } catch (error) { entry.reject(error as Error); }
    this.refresh();
  }

  private send(worker: Worker, entry: Request): void {
    entry.attempts++;
    entry.worker = worker;
    worker.pending.set(entry.id, entry);
    worker.child.stdin!.write(entry.line);
  }

  private flush(worker: Worker): void {
    while (this.queue.length && worker.ready && !worker.exited && this.worker === worker) this.send(worker, this.queue.shift()!);
    this.refresh();
  }

  /** The worker process is gone: retry its reads, report its writes as uncertain, restart if needed. */
  private lost(worker: Worker, reason: string, permanent = false): void {
    if (worker.exited) return;
    worker.exited = true;
    if (this.worker === worker) this.worker = undefined;
    if (!worker.ready && !worker.retiring) { this.failures++; this.lastError = reason; }
    const retry: Request[] = [];
    for (const entry of worker.pending.values()) {
      entry.worker = undefined;
      if (entry.readOnly && entry.attempts < containerChannelLimits.readAttempts) retry.push(entry);
      else {
        clearTimeout(entry.timer);
        entry.reject(entry.readOnly ? transportError(`the container file worker stopped (${reason})`) : uncertainWrite(entry.op, `the container file worker stopped while it was running (${reason})`));
      }
    }
    worker.pending.clear();
    this.queue.unshift(...retry);
    if (permanent) this.failQueue(reason);
    else if (this.queue.length && !this.worker && !this.startTimer) {
      const delay = this.failures ? Math.min(100 * 2 ** (this.failures - 1), 2000) : 0;
      if (delay) { this.startTimer = setTimeout(() => this.start(), delay); this.startTimer.unref(); }
      else this.start();
    }
    if (!this.worker && this.ticker) { clearTimeout(this.ticker); this.ticker = undefined; }
    this.refresh();
  }

  private failQueue(reason: string): void {
    for (const entry of this.queue.splice(0)) { clearTimeout(entry.timer); entry.reject(transportError(reason)); }
  }

  private expire(entry: Request, timeout: number): void {
    const worker = entry.worker;
    const seconds = Math.round(timeout / 100) / 10;
    if (!worker) {
      const index = this.queue.indexOf(entry);
      if (index >= 0) this.queue.splice(index, 1);
      entry.reject(transportError(`no container file worker became available within ${seconds} s${this.lastError ? ` (${this.lastError})` : ""}`));
    } else {
      worker.pending.delete(entry.id);
      worker.abandoned++;
      entry.reject(entry.readOnly
        ? Object.assign(transportError(`${entry.op} did not finish within ${seconds} s`), { code: "ETIMEDOUT" })
        : uncertainWrite(entry.op, `it did not finish within ${seconds} s and may still complete`));
      // Requests stuck in the worker occupy its I/O threads; new requests go to a fresh worker.
      if (worker.abandoned >= containerChannelLimits.abandonedLimit) this.retire(worker);
    }
    this.refresh();
  }

  /** Heartbeat: replace a worker that does not start or stops answering while it has work. */
  private check(): void {
    const worker = this.worker;
    if (!worker || worker.exited) return;
    const now = Date.now();
    if (!worker.ready) {
      if (now - worker.startedAt > containerChannelLimits.startTimeoutMs) this.kill(worker, `the container file worker did not start within ${containerChannelLimits.startTimeoutMs / 1000} s`);
      return;
    }
    if (!worker.pending.size) return;
    if (worker.pingSentAt > worker.lastHeard) {
      if (now - worker.pingSentAt > containerChannelLimits.pingTimeoutMs) this.kill(worker, "the container file worker stopped responding");
    } else if (now - worker.lastHeard > containerChannelLimits.heartbeatMs) {
      worker.pingSentAt = now;
      worker.child.stdin!.write(`{"id":0,"op":"ping"}\n`);
    }
  }

  private kill(worker: Worker, reason: string): void {
    this.lost(worker, reason);
    worker.child.kill("SIGKILL");
    // The in-container process may outlive its docker CLI; make sure a hung worker does not linger.
    try {
      if (worker.pid && worker.container === dockerContainer()) void dockerRun(dockerArgs(["kill", "-KILL", String(worker.pid)])).catch(() => {});
    } catch { /* backend reconfigured meanwhile */ }
  }

  /** Stops sending to a worker; it finishes and answers what it has, then exits on stdin end. */
  private retire(worker: Worker): void {
    worker.retiring = true;
    if (this.worker === worker) this.worker = undefined;
    worker.child.stdin!.end();
    setTimeout(() => { if (!worker.exited) this.kill(worker, "the retired container file worker did not exit"); }, containerChannelLimits.longRequestTimeoutMs).unref();
  }

  /** An idle worker is retired after a while; it never keeps the process alive (only request timers do). */
  private refresh(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    const worker = this.worker;
    if (!worker || worker.pending.size || this.queue.length) return;
    this.idleTimer = setTimeout(() => { if (this.worker === worker && !worker.pending.size && !this.queue.length) this.retire(worker); }, containerChannelLimits.idleCloseMs);
    this.idleTimer.unref();
  }
}

const channel = new ContainerFileChannel();

async function remote(op: string, args: unknown[]): Promise<any> {
  // Operator switch for diagnosis only: one docker exec and Node start per operation (~0.2 s each).
  if (process.env.NEO_CONTAINER_FS_CHANNEL === "0") return decode(await dockerRun(dockerArgs(["node", "-e", program]), request(op, args)));
  return channel.call(op, args);
}

/** Import only for agent-controlled file operations. Configuration/session storage stays local. */
export const executionFs: typeof localFs = new Proxy(localFs, {
  get(target, property) {
    if (!dockerEnabled()) return Reflect.get(target, property);
    if (typeof property !== "string") return undefined;
    if (!OPERATIONS.includes(property)) {
      return () => { throw new Error(`Unsupported container filesystem operation: ${property}`); };
    }
    return (...args: unknown[]) => remote(property, args);
  },
});

/** Whether a path exists in the execution environment (container or local). */
export async function executionExists(file: string): Promise<boolean> {
  try { await executionFs.stat(file); return true; } catch { return false; }
}
