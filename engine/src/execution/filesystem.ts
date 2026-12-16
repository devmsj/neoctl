import localFs from "node:fs/promises";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync as localExistsSync, readFileSync as localReadFileSync, statSync as localStatSync } from "node:fs";
import { dockerArgs, dockerEnabled, dockerHostEnv, dockerRun, dockerRunSync } from "./docker.js";

const OPERATIONS = ["stat", "lstat", "readFile", "writeFile", "appendFile", "mkdir", "readdir", "access", "realpath", "rename", "rm", "rmdir", "unlink", "copyFile", "truncate"];

// Shared by both transports: encodes results (Buffers, Stats, Dirents) as JSON-safe values.
const encoder = String.raw`
const fs = require('node:fs/promises');
const allowed = ${JSON.stringify(OPERATIONS)};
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
  if (!allowed.includes(op)) throw new Error('Unsupported file operation');
  const decoded = args.map(v => v && v.$buffer !== undefined ? Buffer.from(v.$buffer,'base64') : v);
  return encode(await fs[op](...decoded));
};`;

// One request per process: used by the synchronous helpers and as the fallback transport.
// This small transport program is sent as an argument; no host paths or application code are mounted.
const program = encoder + String.raw`
const chunks = [];
process.stdin.on('data', c => chunks.push(c));
process.stdin.on('end', async () => {
  try {
    const { op, args } = JSON.parse(Buffer.concat(chunks).toString());
    process.stdout.write(JSON.stringify({ value: await run(op, args) }));
  } catch (e) { process.stdout.write(JSON.stringify({ error: e.message, code: e.code })); }
});`;

// A long-lived worker: one JSON request per line, answered by id (concurrently) on stdout. Each container
// operation then costs a pipe round trip instead of starting a docker exec and a Node process (~0.2 s each).
const serverProgram = encoder + String.raw`
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    let id;
    Promise.resolve().then(() => { const request = JSON.parse(line); id = request.id; return run(request.op, request.args); })
      .then(value => process.stdout.write(JSON.stringify({ id, value }) + '\n'),
        e => process.stdout.write(JSON.stringify({ id, error: e.message, code: e.code }) + '\n'));
  }
});
process.stdin.on('end', () => process.exit(0));`;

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

const READ_ONLY = new Set(["stat", "lstat", "readFile", "readdir", "access", "realpath"]);
const transportError = (message: string) => Object.assign(new Error(`Container operation failed: ${message}`), { transport: true });
const REQUEST_TIMEOUT_MS = 60_000;
const IDLE_CLOSE_MS = 30_000;
const MAX_LINE_BYTES = 48 * 1024 * 1024;

interface Pending { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }

/** Persistent `docker exec` worker shared by all async container file operations of this process. */
class ContainerFileChannel {
  private child?: ChildProcess;
  private container?: string;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private output = "";
  private idleTimer?: NodeJS.Timeout;

  call(op: string, args: unknown[]): Promise<any> {
    let child: ChildProcess;
    try { child = this.ensure(); } catch (error) { return Promise.reject(transportError((error as Error).message)); }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(transportError("timed out"));
        // A worker that stopped answering is replaced on the next call.
        this.close(new Error("Container file worker timed out"));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.refresh();
      const line = `{"id":${id},${request(op, args).slice(1)}\n`;
      child.stdin!.write(line, error => { if (error) this.close(error); });
    });
  }

  private ensure(): ChildProcess {
    const container = process.env.NEO_EXECUTION_CONTAINER || "neo-workspace";
    if (this.child && this.container === container && this.child.exitCode === null && !this.child.killed) return this.child;
    if (this.child) this.close(new Error("Container file worker replaced"));
    const child = spawn("docker", dockerArgs(["node", "-e", serverProgram]), { env: dockerHostEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child = child; this.container = container; this.output = "";
    let diagnostic = "";
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      if (this.child !== child) return;
      this.output += chunk;
      if (this.output.length > MAX_LINE_BYTES) { this.close(new Error("Container file worker reply too large")); return; }
      let index;
      while ((index = this.output.indexOf("\n")) >= 0) {
        const line = this.output.slice(0, index); this.output = this.output.slice(index + 1);
        if (line.trim()) this.settle(line);
      }
    });
    child.stderr!.on("data", chunk => { diagnostic = (diagnostic + chunk).slice(-2000); });
    child.stdin!.on("error", () => {});
    child.once("error", error => { if (this.child === child) this.close(error); });
    child.once("close", code => { if (this.child === child) this.close(new Error(diagnostic.trim() || `Container file worker exited (${code})`)); });
    return child;
  }

  private settle(line: string): void {
    let envelope: { id?: number; value?: unknown; error?: string; code?: string };
    try { envelope = JSON.parse(line); } catch { this.close(new Error("Container file worker sent an invalid reply")); return; }
    const entry = typeof envelope.id === "number" ? this.pending.get(envelope.id) : undefined;
    if (!entry) return;
    this.pending.delete(envelope.id!);
    clearTimeout(entry.timer);
    try { entry.resolve(unwrap(envelope)); } catch (error) { entry.reject(error as Error); }
    this.refresh();
  }

  /** Keeps the process alive only while requests are outstanding; an idle worker exits after a while. */
  private refresh(): void {
    const child = this.child;
    if (!child) return;
    const busy = this.pending.size > 0;
    for (const stream of [child, child.stdin, child.stdout, child.stderr] as { ref?: () => void; unref?: () => void }[]) {
      if (busy) stream?.ref?.(); else stream?.unref?.();
    }
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    if (!busy) {
      this.idleTimer = setTimeout(() => { if (!this.pending.size) this.close(); }, IDLE_CLOSE_MS);
      this.idleTimer.unref();
    }
  }

  private close(reason?: Error): void {
    const child = this.child;
    this.child = undefined;
    this.output = "";
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    if (child) {
      child.stdin?.end();
      if (child.exitCode === null) setTimeout(() => { if (child.exitCode === null) child.kill(); }, 1000).unref();
    }
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(transportError(reason?.message ?? "worker closed"));
    }
  }
}

const channel = new ContainerFileChannel();

async function remoteOnce(op: string, args: unknown[]): Promise<any> {
  return decode(await dockerRun(dockerArgs(["node", "-e", program]), request(op, args)));
}
async function remote(op: string, args: unknown[]): Promise<any> {
  if (process.env.NEO_CONTAINER_FS_CHANNEL === "0") return remoteOnce(op, args);
  try { return await channel.call(op, args); }
  catch (error) {
    // Only a failed transport is retried, and only for reads: a write may already have happened.
    if (!(error as { transport?: boolean }).transport || !READ_ONLY.has(op)) throw error;
    return remoteOnce(op, args);
  }
}
function remoteSync(op: string, args: unknown[]): any {
  return decode(dockerRunSync(dockerArgs(["node", "-e", program]), request(op, args)));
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

export const executionReadFileSync: typeof localReadFileSync = ((...args: unknown[]) => dockerEnabled() ? remoteSync("readFile", args) : (localReadFileSync as Function)(...args)) as typeof localReadFileSync;
export const executionStatSync: typeof localStatSync = ((...args: unknown[]) => dockerEnabled() ? remoteSync("stat", args) : (localStatSync as Function)(...args)) as typeof localStatSync;
export const executionExistsSync: typeof localExistsSync = ((...args: unknown[]) => {
  if (!dockerEnabled()) return (localExistsSync as Function)(...args);
  try { remoteSync("stat", args); return true; } catch { return false; }
}) as typeof localExistsSync;
