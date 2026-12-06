import path from 'node:path';
import { sanitizeAgentToolPayload } from './tool-call-detail.js';
import { terminalProjection } from './terminal-presentation.js';
import { cleanSearchSnippet, cleanSearchUrl } from '../tools/builtins/search-result-text.js';

// UI projections only. Full results remain in the existing tool detail/output infrastructure.
// File tools are normalized to one shape per tool, including results recorded by older versions,
// so the page renders a single structure and never receives the same content twice.
const OBSERVATION_TEXT_CHARS = 16_000;
const OBSERVATION_MAX_LINES = 400;

type Projection = Record<string, unknown>;

export function toolObservationResult(name: string, output: unknown): Projection | undefined {
  const data = sanitizeAgentToolPayload(name, output).value;
  // Lists are top-level arrays. Project these before the object-only tools below.
  if (name === 'list_wakes' && Array.isArray(data)) {
    // Scheduler records are appended in creation order; show the most recent alarms first.
    return { wakes: data.slice(-8).reverse().map(item => wakeSummary(item, true)), more: Math.max(0, data.length - 8) };
  }
  if (name === 'duty_list' && Array.isArray(data)) return { duties: data.slice(0, 32).map(dutySummary) };
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const record = data as Projection;
  if (name === 'wake_me' || name === 'cancel_wake') return wakeSummary(record);
  if (name === 'duty_set' || name === 'duty_remove') return compact({
    id: str(record.id), status: str(record.status), removed: record.removed === true || undefined,
    remaining: Array.isArray(record.alarms) ? record.alarms.length : undefined,
  });
  const file = FILE_PROJECTIONS[name];
  if (file) return file(record);
  if (name === 'terminal_run' || name === 'terminal_control') return { ...terminalProjection(name, record) };
  if (name === 'web_search') return searchProjection(record);
  const keys: Record<string, string[]> = {
    plan_update: ['title', 'items', 'progress'],
    image_inspect: ['images', 'total', 'nextOffset'], framework_feedback: ['saved'],
  };
  const fields = keys[name] || (name.startsWith('subagent_') ? ['tasks', 'status', 'task_id', 'agent_id', 'result', 'output', 'report', 'content', 'displaySource', 'run_generation', 'runGeneration', 'taskId', 'message'] : []);
  let budget = 40_000;
  const bound = (value: unknown, depth = 0): unknown => {
    if (budget <= 0 || depth > 12) return undefined;
    if (typeof value === 'string') { const text = value.slice(0, Math.min(budget, 16000)); budget -= text.length; return text; }
    if (Array.isArray(value)) return value.slice(0, 80).map(v => bound(v, depth + 1));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0, 40).map(([k, v]) => [k, bound(v, depth + 1)]));
    return value;
  };
  return Object.fromEntries(fields.filter(k => record[k] !== undefined).map(k => [k, bound(record[k])]));
}

/** Current results are already clean; older ones carried highlights + text (the same prose) and a fake summary URL. */
function searchProjection(record: Projection): Projection {
  if (typeof record.summary === 'string') return { summary: record.summary.slice(0, 6000) };
  const results = Array.isArray(record.results) ? record.results.filter((item): item is Projection => !!item && typeof item === 'object') : [];
  const legacySummary = results.length === 1 && results[0]!.url === 'https://openai.com/search' ? str(results[0]!.text) : undefined;
  if (legacySummary) return { summary: legacySummary.slice(0, 6000) };
  return compact({
    results: results.slice(0, 20).map(item => {
      const title = str(item.title) ?? '';
      const highlights = Array.isArray(item.highlights) ? item.highlights.filter((value): value is string => typeof value === 'string') : [];
      const snippet = str(item.snippet) ?? cleanSearchSnippet(highlights.length ? highlights.join('\n') : str(item.text), title, str(item.url));
      return compact({ title, url: cleanSearchUrl(str(item.url) ?? ''), snippet: snippet?.slice(0, 800), published: str(item.published) });
    }),
    truncated: record.truncated === true || undefined,
  });
}

const str = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;
const num = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const compact = (value: Projection): Projection => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));

// The opaque keys are only joins for the transcript (e.g. cancel → original note), not labels.
function wakeSummary(value: unknown, listed = false): Projection {
  const r = (value ?? {}) as Projection;
  // Worker intents have runtime-generated notes containing task and agent IDs. Never display that prose.
  const worker = listed && r.taskKey !== undefined && r.kind !== 'alarm';
  return compact({ wakeId: str(r.wakeId), dueAt: str(r.dueAt), status: str(r.status),
    taskKey: worker ? undefined : str(r.taskKey), worker: worker || undefined,
    note: worker ? undefined : str(r.note)?.slice(0, 1000) });
}
function dutySummary(value: unknown): Projection {
  const r = (value ?? {}) as Projection;
  return compact({ id: str(r.id), title: str(r.title)?.slice(0, 160), status: str(r.status),
    result: str((r.result as Projection | null)?.text)?.slice(0, 1000) });
}

/** Keep whole lines up to the observation budget. */
function boundLines(lines: string[]): { lines: string[]; clipped: boolean } {
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    if (kept.length >= OBSERVATION_MAX_LINES || used + line.length > OBSERVATION_TEXT_CHARS) return { lines: kept, clipped: true };
    kept.push(line);
    used += line.length + 1;
  }
  return { lines: kept, clipped: false };
}

const FILE_PROJECTIONS: Record<string, (record: Projection) => Projection> = {
  file_read(record) {
    // Current lines are `N<TAB>text`; older results used a padded `   N | text` prefix.
    const content = str(record.content);
    const lines = content === undefined ? undefined : boundLines(content.split('\n').map(line => line.replace(/^\s*(\d+) \| ?/, '$1\t')));
    return compact({ path: str(record.path), startLine: num(record.startLine), endLine: num(record.endLine), totalLines: num(record.totalLines), content: lines?.lines.join('\n'), clipped: lines?.clipped || undefined });
  },
  file_search(record) {
    const files = Array.isArray(record.files) ? groupedFiles(record.files) : legacyGrepFiles(record);
    let budget = OBSERVATION_MAX_LINES;
    const bounded = files.flatMap(item => {
      if (budget <= 0) return [];
      const lines = item.lines.slice(0, budget);
      budget -= lines.length;
      return [{ file: item.file, lines }];
    });
    const matches = num(record.matches) ?? num(record.returnedMatches) ?? (Array.isArray(record.matches) ? record.matches.length : undefined);
    return compact({ query: str(record.query), path: str(record.path) ?? str(record.grepPath), matches, truncated: record.truncated === true || undefined, files: bounded });
  },
  file_list(record) {
    if (record.type === 'file') return compact({ path: str(record.path), type: 'file', size: num(record.size) });
    const entries = Array.isArray(record.entries) ? record.entries.flatMap(entry => typeof entry === 'string' ? [entry] : legacyListEntry(entry)) : [];
    return compact({
      path: str(record.path), type: str(record.type),
      files: num(record.files) ?? num(record.totalFiles), dirs: num(record.dirs) ?? num(record.totalDirectories),
      truncated: record.truncated === true || undefined, entries: entries.slice(0, OBSERVATION_MAX_LINES),
    });
  },
  file_edit(record) {
    if (record.created !== undefined) return compact({ path: str(record.path), created: record.created === true, lines: num(record.lines) });
    const startLines = Array.isArray(record.startLines) ? record.startLines.filter((value): value is number => typeof value === 'number') : legacyStartLines(record.patch);
    return compact({ path: str(record.path), replacements: num(record.replacements), startLines: startLines.length ? startLines : undefined });
  },
  file_write(record) {
    const created = typeof record.created === 'boolean' ? record.created : record.operation === 'create';
    return compact({ path: str(record.path), created, lines: num(record.lines) });
  },
};

function groupedFiles(files: unknown[]): Array<{ file: string; lines: string[] }> {
  return files.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const value = item as Projection;
    const file = str(value.file);
    const lines = Array.isArray(value.lines) ? value.lines.filter((line): line is string => typeof line === 'string') : [];
    return file && lines.length ? [{ file, lines }] : [];
  });
}

/** Older results: one object per match with repeated paths relative to the cwd, plus separate context arrays. */
function legacyGrepFiles(record: Projection): Array<{ file: string; lines: string[] }> {
  if (!Array.isArray(record.matches)) return [];
  const cwd = str(record.cwd);
  const root = str(record.grepPath);
  const display = (file: string): string => {
    if (!cwd || !root) return file;
    const relative = path.relative(path.extname(root) ? path.dirname(root) : root, path.resolve(cwd, file));
    return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : file;
  };
  const groups: Array<{ file: string; lines: string[]; last: number }> = [];
  const push = (file: string, line: unknown, text: unknown, match: boolean) => {
    if (typeof line !== 'number' || typeof text !== 'string') return;
    let group = groups[groups.length - 1];
    if (!group || group.file !== file) { group = { file, lines: [], last: 0 }; groups.push(group); }
    if (line <= group.last) return;
    group.lines.push(`${line}${match ? ':' : '-'}${text}`);
    group.last = line;
  };
  for (const item of record.matches) {
    if (!item || typeof item !== 'object') continue;
    const match = item as Projection;
    const file = display(str(match.file) ?? '');
    for (const context of Array.isArray(match.contextBefore) ? match.contextBefore : []) push(file, (context as Projection)?.line, (context as Projection)?.text, false);
    push(file, match.line, match.text, true);
    for (const context of Array.isArray(match.contextAfter) ? match.contextAfter : []) push(file, (context as Projection)?.line, (context as Projection)?.text, false);
  }
  return groups.map(({ file, lines }) => ({ file, lines }));
}

function legacyListEntry(entry: unknown): string[] {
  if (!entry || typeof entry !== 'object') return [];
  const value = entry as Projection;
  const name = str(value.name) ?? (str(value.path) ? path.basename(str(value.path)!) : undefined);
  if (!name) return [];
  const indent = '  '.repeat(num(value.depth) ?? 0);
  return [value.type === 'directory' ? `${indent}${name}/` : `${indent}${name}`];
}

/** Older edit results carried a hunk with up to three leading context lines. */
function legacyStartLines(patch: unknown): number[] {
  if (!Array.isArray(patch)) return [];
  return patch.flatMap(hunk => {
    if (!hunk || typeof hunk !== 'object') return [];
    const value = hunk as Projection;
    const start = num(value.newStart);
    const lines = Array.isArray(value.lines) ? value.lines : [];
    if (start === undefined) return [];
    const leading = lines.findIndex(line => typeof line === 'string' && (line.startsWith('-') || line.startsWith('+')));
    return [start + Math.max(0, leading)];
  });
}
