/**
 * Subagent → main agent communication.
 *
 * The main agent follows a subagent through *semantic* events, not raw output tails:
 * - milestones: what the subagent itself states with subagent_report (draft/final);
 * - trouble: a run of consecutive failed tool calls (an isolated failure is routine and recovers on its own);
 * - status changes.
 * Every main-agent read returns only what changed since its previous read (a cursor), so repeated
 * checks never re-inject the same content. Tool calls are counted for liveness, never pushed or itemised.
 */
export interface ProgressMilestone { seq: number; at: string; status: "draft" | "completed" | "incomplete"; report: string }
export interface ToolTally { calls: number; failed: number }
/** Only the subagent-authored call purpose is kept; raw tool output never crosses into the main agent's context here. */
export interface ProgressFailure { seq: number; at: string; tool: string; purpose?: string; streak: number; recovered?: boolean }
export interface ProgressJournal {
  /** Bumped by semantic events only: milestones and failure runs. */
  seq: number;
  milestones: ProgressMilestone[];
  tools: Record<string, ToolTally>;
  /** Consecutive failed tool calls since the last successful one (any tool). */
  failStreak?: number;
  /** The latest failure run that reached an alert point (see FAILURE_RUN_ALERT). */
  lastFailure?: ProgressFailure;
}

/** A run of this many failed tool calls in a row is news for the main agent; so is each doubling of it. */
export const FAILURE_RUN_ALERT = 3;
function failureRunAlert(streak: number): boolean {
  if (streak < FAILURE_RUN_ALERT || streak % FAILURE_RUN_ALERT) return false;
  const multiple = streak / FAILURE_RUN_ALERT;
  return (multiple & (multiple - 1)) === 0;
}
/** The main agent's last read position for one task. */
export interface ParentCursor { runGeneration: number; seq: number; tools: Record<string, ToolTally>; status?: string }

export interface ProgressDelta {
  status: string;
  statusChanged: boolean;
  milestones: ProgressMilestone[];
  tools: Array<{ name: string; calls: number; failed: number }>;
  failure?: ProgressJournal["lastFailure"];
  totalToolCalls: number;
  /** Something the main agent should know about (new milestone, failure or status change). */
  semantic: boolean;
  changed: boolean;
}

interface JournalHost { progress: { journal?: ProgressJournal; totalToolUseCount: number } }
interface CursorHost extends JournalHost { status: string; runGeneration: number; parentCursor?: ParentCursor }

/** Milestones are authored, rare and small; keep a generous entry history (never a character cut). */
const MAX_MILESTONES = 50;
const REPORT_TOOL = "subagent_report";

function journalOf(host: JournalHost): ProgressJournal {
  return host.progress.journal ??= { seq: 0, milestones: [], tools: {} };
}

export function recordToolOutcome(host: JournalHost, tool: string, ok: boolean, purpose?: unknown): void {
  if (tool === REPORT_TOOL) return; // reports are milestones, not activity
  const journal = journalOf(host);
  const tally = journal.tools[tool] ??= { calls: 0, failed: 0 };
  tally.calls += 1;
  if (ok) {
    // A run that ends in success has resolved itself; an unread alert about it is no longer news.
    if ((journal.failStreak ?? 0) >= FAILURE_RUN_ALERT && journal.lastFailure) journal.lastFailure.recovered = true;
    journal.failStreak = 0;
    return;
  }
  tally.failed += 1;
  const streak = (journal.failStreak ?? 0) + 1;
  journal.failStreak = streak;
  if (!failureRunAlert(streak)) return;
  journal.seq += 1;
  journal.lastFailure = { seq: journal.seq, at: new Date().toISOString(), tool, streak,
    ...(typeof purpose === "string" && purpose.trim() ? { purpose: purpose.trim() } : {}) };
}

export function recordMilestone(host: JournalHost, report: string, status: ProgressMilestone["status"]): void {
  const text = report.trim();
  if (!text) return;
  const journal = journalOf(host);
  journal.seq += 1;
  journal.milestones = [...journal.milestones, { seq: journal.seq, at: new Date().toISOString(), status, report: text }].slice(-MAX_MILESTONES);
}

/** Read milestones from a subagent's own tool results (durable message boundary). */
export function recordMilestonesFromMessage(host: JournalHost, message: { role: string; blocks: ReadonlyArray<{ type: string; name?: string; ok?: boolean; output?: unknown }> }): void {
  if (message.role !== "tool_result") return;
  for (const block of message.blocks) {
    if (block.type !== "tool_result" || block.name !== REPORT_TOOL || !block.ok || !block.output || typeof block.output !== "object") continue;
    const output = block.output as { report?: unknown; status?: unknown };
    if (typeof output.report !== "string") continue;
    const status = output.status === "completed" || output.status === "incomplete" ? output.status : "draft";
    recordMilestone(host, output.report, status);
  }
}

function cursorFor(host: CursorHost): ParentCursor {
  const cursor = host.parentCursor;
  // A new run generation starts its own journal; an older cursor must not hide it.
  return cursor && cursor.runGeneration === host.runGeneration ? cursor : { runGeneration: host.runGeneration, seq: 0, tools: {} };
}

export function progressDelta(host: CursorHost): ProgressDelta {
  const journal = host.progress.journal ?? { seq: 0, milestones: [], tools: {} };
  const cursor = cursorFor(host);
  const milestones = journal.milestones.filter(milestone => milestone.seq > cursor.seq);
  const tools = Object.entries(journal.tools)
    .map(([name, tally]) => ({ name, calls: tally.calls - (cursor.tools[name]?.calls ?? 0), failed: tally.failed - (cursor.tools[name]?.failed ?? 0) }))
    .filter(tally => tally.calls > 0)
    .sort((left, right) => right.calls - left.calls || left.name.localeCompare(right.name));
  const failure = journal.lastFailure && journal.lastFailure.seq > cursor.seq && !journal.lastFailure.recovered ? journal.lastFailure : undefined;
  const statusChanged = cursor.status !== undefined && cursor.status !== host.status;
  const semantic = milestones.length > 0 || !!failure || statusChanged;
  return { status: host.status, statusChanged, milestones, tools, failure,
    totalToolCalls: host.progress.totalToolUseCount, semantic, changed: semantic || tools.length > 0 };
}

/** Mark everything currently known as seen by the main agent. */
export function advanceParentCursor(host: CursorHost): void {
  const journal = host.progress.journal ?? { seq: 0, milestones: [], tools: {} };
  host.parentCursor = { runGeneration: host.runGeneration, seq: journal.seq, status: host.status,
    tools: Object.fromEntries(Object.entries(journal.tools).map(([name, tally]) => [name, { ...tally }])) };
}

/** Compact, line-oriented text for the main agent's context: only what needs its attention. Tool counts,
 * isolated failures and runtime loop states (model calls, turn boundaries) are never included. */
export function formatProgressDelta(delta: ProgressDelta): string {
  const lines: string[] = [];
  if (delta.statusChanged) lines.push(`status: ${delta.status}`);
  for (const milestone of delta.milestones) lines.push(milestone.status === "draft" ? `report: ${milestone.report}` : `report (${milestone.status}): ${milestone.report}`);
  const failure = delta.failure;
  if (failure) {
    lines.push(`repeated failures: ${failure.streak} tool calls failed in a row, still failing; latest ${failure.tool}`
      + `${failure.purpose ? ` (${failure.purpose})` : ""}`);
  }
  if (lines.length) return lines.join("\n");
  const calls = delta.tools.reduce((sum, tool) => sum + tool.calls, 0);
  return `No new report since your last check (status: ${delta.status}${calls ? `; ${calls} tool calls since` : ""}).`;
}
