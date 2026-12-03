import fsp from "node:fs/promises";
import path from "node:path";
import { normalizeRequestedSessionId } from "./session-store.js";

/** One flag per session, chosen from a fixed palette; the client maps each id to a color. */
export const SESSION_FLAGS = ["red", "orange", "green", "blue", "purple", "gray"] as const;
export type SessionFlag = (typeof SESSION_FLAGS)[number];

/**
 * Flags live beside the session folders, never in a transcript: flagging must not touch a session's
 * update time (the list is ordered by it) nor race transcript writers.
 */
const FLAGS_FILE = ".neo-session-flags.json";
const writes = new Map<string, Promise<unknown>>();

export function isSessionFlag(value: unknown): value is SessionFlag {
  return typeof value === "string" && (SESSION_FLAGS as readonly string[]).includes(value);
}

export async function readSessionFlags(root: string): Promise<Record<string, SessionFlag>> {
  await writes.get(path.resolve(root))?.catch(() => undefined);
  return readFlagsFile(root);
}

/** Sets (or with null clears) a session's flag. The session folder must exist. */
export async function setSessionFlag(root: string, sessionId: string, flag: SessionFlag | null): Promise<void> {
  const id = normalizeRequestedSessionId(sessionId);
  if (!id) throw new Error("sessionId is required");
  if (flag !== null && !isSessionFlag(flag)) throw new Error("invalid session flag");
  const key = path.resolve(root);
  const previous = writes.get(key) ?? Promise.resolve();
  const write = previous.catch(() => undefined).then(async () => {
    const stat = await fsp.stat(path.join(key, id)).catch(() => undefined);
    if (!stat?.isDirectory()) throw Object.assign(new Error(`session not found: ${id}`), { code: "SESSION_NOT_FOUND" });
    const flags = await readFlagsFile(key);
    if (flag) flags[id] = flag;
    else delete flags[id];
    // Deleted sessions leave stale entries behind; drop them whenever the file is rewritten.
    const present = await Promise.all(Object.keys(flags).map(async other =>
      [other, other === id || Boolean((await fsp.stat(path.join(key, other)).catch(() => undefined))?.isDirectory())] as const));
    for (const [other, exists] of present) if (!exists) delete flags[other];
    await writeFlagsFile(key, flags);
  });
  writes.set(key, write);
  try { await write; } finally { if (writes.get(key) === write) writes.delete(key); }
}

async function readFlagsFile(root: string): Promise<Record<string, SessionFlag>> {
  try {
    const parsed = JSON.parse(await fsp.readFile(path.join(root, FLAGS_FILE), "utf8")) as { flags?: unknown };
    const flags: Record<string, SessionFlag> = {};
    if (parsed?.flags && typeof parsed.flags === "object" && !Array.isArray(parsed.flags)) {
      for (const [id, flag] of Object.entries(parsed.flags)) if (isSessionFlag(flag)) flags[id] = flag;
    }
    return flags;
  } catch {
    return {};
  }
}

async function writeFlagsFile(root: string, flags: Record<string, SessionFlag>): Promise<void> {
  await fsp.mkdir(root, { recursive: true });
  const file = path.join(root, FLAGS_FILE);
  const temporary = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  const sorted = Object.fromEntries(Object.entries(flags).sort(([left], [right]) => left.localeCompare(right)));
  await fsp.writeFile(temporary, `${JSON.stringify({ version: 1, flags: sorted }, null, 2)}\n`, "utf8");
  await fsp.rename(temporary, file);
}
