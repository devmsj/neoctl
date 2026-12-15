import fsp from "node:fs/promises";
import path from "node:path";
import { normalizeRequestedSessionId } from "./session-store.js";

/**
 * Pinned normal sessions live beside the session folders (like flags), never in a transcript: pinning must not
 * touch a session's update time nor anything the model sees. Value: when it was pinned (ISO time).
 */
const PINS_FILE = ".neo-session-pins.json";
const writes = new Map<string, Promise<unknown>>();

export async function readSessionPins(root: string): Promise<Record<string, string>> {
  await writes.get(path.resolve(root))?.catch(() => undefined);
  return readPinsFile(root);
}

/** Pins (or unpins) a session of `root`. Pinning needs the session folder; unpinning never does. */
export async function setSessionPin(root: string, sessionId: string, pinned: boolean): Promise<void> {
  const id = normalizeRequestedSessionId(sessionId);
  if (!id) throw new Error("sessionId is required");
  await mutate(root, async (pins, key) => {
    if (!pinned) { if (!Object.hasOwn(pins, id)) return false; delete pins[id]; return true; }
    const stat = await fsp.stat(path.join(key, id)).catch(() => undefined);
    if (!stat?.isDirectory()) throw Object.assign(new Error(`session not found: ${id}`), { code: "SESSION_NOT_FOUND" });
    if (Object.hasOwn(pins, id)) return false;
    pins[id] = new Date().toISOString();
    return true;
  });
}

/** A deleted session's pin goes with it (written only if it had one). */
export async function forgetSessionPin(root: string, sessionId: string): Promise<void> {
  await setSessionPin(root, sessionId, false);
}

async function mutate(root: string, change: (pins: Record<string, string>, key: string) => Promise<boolean>): Promise<void> {
  const key = path.resolve(root);
  const previous = writes.get(key) ?? Promise.resolve();
  const write = previous.catch(() => undefined).then(async () => {
    const pins = await readPinsFile(key);
    if (!await change(pins, key)) return;
    // Stale entries of sessions deleted elsewhere are dropped whenever the file is rewritten.
    const present = await Promise.all(Object.keys(pins).map(async id => [id, Boolean((await fsp.stat(path.join(key, id)).catch(() => undefined))?.isDirectory())] as const));
    for (const [id, exists] of present) if (!exists) delete pins[id];
    await writePinsFile(key, pins);
  });
  writes.set(key, write);
  try { await write; } finally { if (writes.get(key) === write) writes.delete(key); }
}

async function readPinsFile(root: string): Promise<Record<string, string>> {
  try {
    const parsed = JSON.parse(await fsp.readFile(path.join(root, PINS_FILE), "utf8")) as { pins?: unknown };
    const pins: Record<string, string> = {};
    if (parsed?.pins && typeof parsed.pins === "object" && !Array.isArray(parsed.pins)) {
      for (const [id, at] of Object.entries(parsed.pins)) if (typeof at === "string" && at) pins[id] = at;
    }
    return pins;
  } catch {
    return {};
  }
}

async function writePinsFile(root: string, pins: Record<string, string>): Promise<void> {
  await fsp.mkdir(root, { recursive: true });
  const file = path.join(root, PINS_FILE);
  const temporary = `${file}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const sorted = Object.fromEntries(Object.entries(pins).sort(([left], [right]) => left.localeCompare(right)));
  try {
    await fsp.writeFile(temporary, `${JSON.stringify({ version: 1, pins: sorted }, null, 2)}\n`, "utf8");
    await fsp.rename(temporary, file);
  } finally { await fsp.rm(temporary, { force: true }).catch(() => undefined); }
}
