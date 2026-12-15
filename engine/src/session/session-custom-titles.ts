import fsp from "node:fs/promises";
import path from "node:path";

/** Longest title a user may give a session, in characters (code points). */
export const SESSION_CUSTOM_TITLE_MAX_LENGTH = 80;

/**
 * Titles chosen by the user live beside the session folders, never in a transcript (like flags): renaming must
 * not touch a session's update time (the list is ordered by it) nor race the transcript writer of a running
 * session. A session without an entry shows its automatic title.
 */
const TITLES_FILE = ".neo-session-titles.json";
const writes = new Map<string, Promise<unknown>>();
/** Sessions renamed before their first write (root + id): no folder yet, but their title is not stale. */
const unwrittenTitled = new Set<string>();
const unwrittenKey = (root: string, sessionId: string) => JSON.stringify([path.resolve(root), sessionId]);

/** One line without control characters; empty means "no custom title" (undefined). */
export function normalizeSessionCustomTitle(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  return text || undefined;
}

export function sessionCustomTitleTooLong(title: string): boolean {
  return [...title].length > SESSION_CUSTOM_TITLE_MAX_LENGTH;
}

export async function readSessionCustomTitles(root: string): Promise<Record<string, string>> {
  await writes.get(path.resolve(root))?.catch(() => undefined);
  // Display only: an unreadable file shows automatic titles; writes refuse to replace it (see writeSessionCustomTitle).
  return readTitlesFile(root).catch(() => Object.create(null) as Record<string, string>);
}

export async function readSessionCustomTitle(root: string, sessionId: string): Promise<string | undefined> {
  const titles = await readSessionCustomTitles(root);
  return Object.hasOwn(titles, sessionId) ? titles[sessionId] : undefined;
}

/**
 * Sets (or with undefined clears) a session's custom title. `sessionId` must already be a validated folder name;
 * the session folder must exist, unless `unwritten`: the caller holds that session open before its first write
 * (its title then survives the stale-entry pruning in this process). Writes to one root are serialized so
 * concurrent renames never lose each other.
 */
export async function writeSessionCustomTitle(root: string, sessionId: string, title: string | undefined, options: { unwritten?: boolean } = {}): Promise<void> {
  const key = path.resolve(root);
  const previous = writes.get(key) ?? Promise.resolve();
  const write = previous.catch(() => undefined).then(async () => {
    const stat = await fsp.stat(path.join(key, sessionId)).catch(() => undefined);
    if (!stat?.isDirectory() && !options.unwritten) throw Object.assign(new Error(`session not found: ${sessionId}`), { code: "SESSION_NOT_FOUND" });
    if (!stat && options.unwritten && title) unwrittenTitled.add(unwrittenKey(key, sessionId));
    else unwrittenTitled.delete(unwrittenKey(key, sessionId));
    const titles = await readTitlesFile(key);
    if (title) titles[sessionId] = title;
    else delete titles[sessionId];
    // Deleted sessions leave stale entries behind; drop them whenever the file is rewritten. Only a missing folder
    // counts as deleted: any other stat failure keeps the entry.
    const present = await Promise.all(Object.keys(titles).map(async other => {
      if (other === sessionId || unwrittenTitled.has(unwrittenKey(key, other))) return [other, true] as const;
      const stat = await fsp.stat(path.join(key, other)).catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? undefined : error);
      return [other, stat === undefined ? false : stat instanceof Error ? true : stat.isDirectory()] as const;
    }));
    for (const [other, exists] of present) if (!exists) delete titles[other];
    await writeTitlesFile(key, titles);
  });
  writes.set(key, write);
  try { await write; } finally { if (writes.get(key) === write) writes.delete(key); }
}

/** A missing file is empty; an unreadable or corrupt one throws, so a rename never overwrites other titles. */
async function readTitlesFile(root: string): Promise<Record<string, string>> {
  const file = path.join(root, TITLES_FILE);
  let text: string;
  try { text = await fsp.readFile(file, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return Object.create(null);
    throw error;
  }
  let parsed: { titles?: unknown } | undefined;
  try { parsed = JSON.parse(text) as { titles?: unknown }; } catch { parsed = undefined; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`session titles file is corrupt: ${file}`);
  const titles: Record<string, string> = Object.create(null);
  if (parsed.titles && typeof parsed.titles === "object" && !Array.isArray(parsed.titles)) {
    for (const [id, value] of Object.entries(parsed.titles)) {
      const title = normalizeSessionCustomTitle(value);
      if (title) titles[id] = title;
    }
  }
  return titles;
}

async function writeTitlesFile(root: string, titles: Record<string, string>): Promise<void> {
  await fsp.mkdir(root, { recursive: true });
  const file = path.join(root, TITLES_FILE);
  const temporary = `${file}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const sorted = Object.fromEntries(Object.entries(titles).sort(([left], [right]) => left.localeCompare(right)));
  try {
    await fsp.writeFile(temporary, `${JSON.stringify({ version: 1, titles: sorted }, null, 2)}\n`, "utf8");
    await fsp.rename(temporary, file);
  } finally {
    await fsp.rm(temporary, { force: true }).catch(() => undefined);
  }
}
