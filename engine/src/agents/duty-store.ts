import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const DUTY_STATUSES = ["active", "needs_user", "paused", "done"] as const;
export const DUTY_LIMITS = { count: 32, history: 10, id: 64, title: 160, cadence: 240, result: 1000 } as const;
export const DUTY_ID_PATTERN = "^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$";
const validId = new RegExp(DUTY_ID_PATTERN);
export type DutyStatus = typeof DUTY_STATUSES[number];
export interface DutyResult { text: string; at: string }
export interface Duty {
  id: string; title: string; cadence: string; status: DutyStatus; updatedAt: string;
  result: DutyResult | null; history: DutyResult[];
}
const text = (value: unknown, max: number, blank = false): value is string => typeof value === "string" && value.length <= max && (blank || !!value.trim());
const status = (v: unknown): v is DutyStatus => DUTY_STATUSES.some(s => s === v);
const time = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v));
const result = (v: DutyResult | null) => v && text(v.text, DUTY_LIMITS.result) && time(v.at);
function idOf(v: unknown): string {
  if (typeof v !== "string" || !validId.test(v)) throw new Error("Invalid duty ID. Use 1 to 64 letters, digits, underscores or hyphens, starting with a letter or digit.");
  return v;
}

/** No directory creation and no cache. Atomic synchronous read/modify/replace serializes patches within the owning host. */
export class DutyStore {
  private readonly file: string;
  constructor(private readonly sessionDir: string) { this.file = path.join(sessionDir, "duties.json"); }
  list(): Duty[] {
    for (const dir of [path.dirname(this.sessionDir), this.sessionDir]) {
      const stat = fs.lstatSync(dir); if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe duty store directory.");
    }
    const stat = fs.lstatSync(this.file, { throwIfNoEntry: false });
    if (!stat) return [];
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024) throw new Error("Unsafe or oversized duty store.");
    let data;
    try { data = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { throw new Error("Cannot read duty records."); }
    const rows: Duty[] = data?.duties;
    if (data?.version !== 1 || !Array.isArray(rows) || rows.length > DUTY_LIMITS.count || new Set(rows.map(d => d?.id)).size !== rows.length || rows.some(d =>
      !d || typeof d.id !== "string" || !validId.test(d.id) || !status(d.status) || !text(d.title, DUTY_LIMITS.title) || !text(d.cadence, DUTY_LIMITS.cadence, true)
      || !time(d.updatedAt) || !(d.result === null || result(d.result)) || !Array.isArray(d.history) || d.history.length > DUTY_LIMITS.history || !d.history.every(result))) throw new Error("Invalid duty records.");
    return rows;
  }
  private save(duties: Duty[]) {
    const temp = `${this.file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify({ version: 1, duties }), { flag: "wx", mode: 0o600, flush: true });
      fs.renameSync(temp, this.file);
    } catch { throw new Error("Cannot save duty records."); }
    finally { fs.rmSync(temp, { force: true }); }
  }
  set(input: Record<string, unknown>): Duty {
    const id = idOf(input.id);
    if (Object.keys(input).some(k => !["id", "title", "cadence", "status", "result"].includes(k))) throw new Error("Unknown duty field. Timestamps and history are runtime-owned.");
    if (Object.keys(input).length <= 1) throw new Error("Provide at least one field to set.");
    const rows = this.list(), previous = rows.find(d => d.id === id);
    if (!previous && rows.length >= DUTY_LIMITS.count) throw new Error("This session already has 32 duties. Remove an obsolete duty before adding another.");
    const title = input.title === undefined ? previous?.title : input.title;
    const state = input.status === undefined ? previous?.status : input.status;
    const cadence = input.cadence === undefined ? previous?.cadence ?? "" : input.cadence;
    if (!text(title, DUTY_LIMITS.title)) throw new Error("A duty title must contain 1 to 160 characters.");
    if (!status(state)) throw new Error("Set the duty status to active, needs_user, paused or done.");
    if (!text(cadence, DUTY_LIMITS.cadence, true)) throw new Error("Duty cadence must be text of at most 240 characters.");
    if (input.result !== undefined && !text(input.result, DUTY_LIMITS.result)) throw new Error("Duty result must be text of 1 to 1000 characters.");
    const updatedAt = new Date().toISOString();
    const latest = typeof input.result === "string" ? { text: input.result, at: updatedAt } : undefined;
    const history = previous?.history ?? [];
    const row: Duty = { id, title, cadence, status: state, updatedAt, result: latest ?? previous?.result ?? null,
      history: latest ? [latest, ...history].slice(0, DUTY_LIMITS.history) : history };
    this.save(previous ? rows.map(d => d.id === id ? row : d) : [...rows, row]);
    return row;
  }
  remove(id: unknown) {
    const key = idOf(id), rows = this.list();
    if (!rows.some(d => d.id === key)) throw new Error("No duty with that ID in this session.");
    this.save(rows.filter(d => d.id !== key)); return key;
  }
}
