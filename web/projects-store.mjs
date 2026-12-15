import path from 'node:path';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';

/** Sessions whose primary directory is not a project match this `project` filter. */
export const NO_PROJECT = '__none__';

export function projectKey(value) {
  const resolved = path.resolve(String(value));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function defaultProjectName(dir) {
  return path.basename(dir) || dir;
}

/**
 * Saved project facts of one user (or one data root): names, projects added while empty, hidden flags. Projects
 * themselves come from sessions; this file only adds to them. Read once and cached; written atomically on change only.
 * Entry: { path, name?, hidden?, addedAt? } keyed by projectKey(path).
 */
export class ProjectsStore {
  constructor(file) {
    this.file = file;
    this.items = undefined;
    this.loading = undefined;
    this.writeQueue = Promise.resolve();
  }

  async load() {
    if (this.items) return this.items;
    this.loading ||= readFile(this.file, 'utf8').then((text) => {
      const parsed = JSON.parse(text);
      const entries = parsed && typeof parsed === 'object' && parsed.projects && typeof parsed.projects === 'object' ? Object.values(parsed.projects) : [];
      const items = new Map();
      for (const entry of entries) {
        if (!entry || typeof entry.path !== 'string' || !path.isAbsolute(entry.path)) continue;
        items.set(projectKey(entry.path), {
          path: path.resolve(entry.path),
          ...(typeof entry.name === 'string' && entry.name.trim() ? { name: entry.name.trim() } : {}),
          ...(entry.hidden === true ? { hidden: true } : {}),
          ...(typeof entry.addedAt === 'string' ? { addedAt: entry.addedAt } : {}),
        });
      }
      return items;
    }, (error) => {
      if (error?.code !== 'ENOENT') throw error;
      return new Map();
    }).then((items) => { this.items = items; return items; }).finally(() => { this.loading = undefined; });
    return this.loading;
  }

  async get(dir) {
    return (await this.load()).get(projectKey(dir));
  }

  async isHidden(dir) {
    return (await this.get(dir))?.hidden === true;
  }

  /** Adds (or unhides) a project, even one without sessions. A non-blank name is saved. */
  async save(dir, name) {
    const items = await this.load();
    const key = projectKey(dir);
    const previous = items.get(key) || {};
    const label = typeof name === 'string' ? name.trim() : '';
    const { hidden: _hidden, ...rest } = previous;
    const next = { ...rest, path: previous.path || path.resolve(dir), addedAt: new Date().toISOString(), ...(label ? { name: label } : {}) };
    items.set(key, next);
    await this.persist();
    return next;
  }

  /** A blank name restores the default (directory name). */
  async rename(dir, name) {
    const items = await this.load();
    const key = projectKey(dir);
    const previous = items.get(key) || { path: path.resolve(dir) };
    const label = typeof name === 'string' ? name.trim() : '';
    const { name: _name, ...rest } = previous;
    const next = label ? { ...rest, name: label } : rest;
    items.set(key, next);
    await this.persist();
    return next;
  }

  /** Hides the project; files and sessions are untouched. */
  async hide(dir) {
    const items = await this.load();
    const key = projectKey(dir);
    const previous = items.get(key) || { path: path.resolve(dir) };
    if (previous.hidden) return previous;
    const { addedAt: _addedAt, ...rest } = previous;
    const next = { ...rest, hidden: true };
    items.set(key, next);
    await this.persist();
    return next;
  }

  /** Shows a hidden project again (an explicit choice of that directory); writes only if it was hidden. */
  async unhide(dir) {
    const items = await this.load();
    const key = projectKey(dir);
    const previous = items.get(key);
    if (!previous?.hidden) return;
    const { hidden: _hidden, ...rest } = previous;
    items.set(key, rest);
    await this.persist();
  }

  async persist() {
    const snapshot = JSON.stringify({ version: 1, projects: Object.fromEntries(this.items) }, null, 2) + '\n';
    const run = async () => {
      await mkdir(path.dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      try {
        await writeFile(temp, snapshot, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        await rename(temp, this.file);
      } finally { await rm(temp, { force: true }).catch(() => undefined); }
    };
    this.writeQueue = this.writeQueue.then(run, run);
    await this.writeQueue;
  }
}

/**
 * Groups decorated session summaries ({ project }) into the project list. Hidden projects never appear; saved
 * projects without sessions appear with their saved time.
 */
export function summarizeProjects(sessions, saved) {
  const groups = new Map();
  let ungroupedCount = 0;
  for (const session of sessions) {
    if (!session.project) { ungroupedCount++; continue; }
    const key = projectKey(session.project);
    const time = Date.parse(session.updatedAt || session.createdAt || '') || 0;
    const group = groups.get(key) || { path: session.project, sessionCount: 0, time: 0 };
    group.sessionCount++;
    group.time = Math.max(group.time, time);
    groups.set(key, group);
  }
  for (const [key, entry] of saved) {
    if (entry.hidden || groups.has(key) || !entry.addedAt) continue;
    groups.set(key, { path: entry.path, sessionCount: 0, time: Date.parse(entry.addedAt) || 0 });
  }
  const projects = [...groups.entries()].map(([key, group]) => {
    const entry = saved.get(key);
    const dir = entry?.path || group.path;
    return { path: dir, name: entry?.name || defaultProjectName(dir), sessionCount: group.sessionCount, updatedAt: group.time ? new Date(group.time).toISOString() : null };
  });
  projects.sort((left, right) => (Date.parse(right.updatedAt || '') || 0) - (Date.parse(left.updatedAt || '') || 0) || left.path.localeCompare(right.path));
  return { projects, ungroupedCount };
}
