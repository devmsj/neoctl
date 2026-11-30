import type { Message } from "../types/messages.js";
import { subagentHeader } from "./status-semantics.js";
import { sanitizeAgentToolPayload } from "./tool-call-detail.js";

/**
 * The communication carried by a main-agent/subagent exchange, for display: only what one side said to the
 * other (assignment, message, resume directive, report, final report) plus its status. Tool parameters,
 * IDs and protocol envelopes are never part of it. Text is clipped here so lines stay small on every
 * snapshot/delta; the full call remains available through the on-demand tool detail.
 */
export interface UiAgentComm {
  kind: "delegate" | "message" | "resume" | "report" | "final";
  /** down: main agent -> subagent; up: subagent -> main agent. */
  direction: "down" | "up";
  /** The subagent on the other side, by the same label the agent switcher shows (its task description). */
  peer?: string;
  /** The session task this exchange belongs to; never displayed, it lets the UI open that subagent's view. */
  taskId?: string;
  /** Unresolved message target (name or id) from the call; replaced by peer/taskId before display. */
  target?: string;
  text?: string;
  truncated?: boolean;
  /** Raw protocol status (queued, queued_for_resume, resumed, async_launched, draft, completed, incomplete, failed, killed). */
  status?: string;
  /** A synchronous delegation's final report, authorized by its display source. */
  reply?: { text: string; truncated: boolean; status?: string };
}

export const AGENT_COMM_TEXT_LIMIT = 6000;
const PEER_LIMIT = 120;
const AUTHORIZED_SOURCES = new Set(["agent_report", "visible_text"]);
const COMM_TOOLS = new Set(["subagent_run", "subagent_message", "subagent_resume", "subagent_report"]);

export function isAgentCommTool(name: string): boolean {
  return COMM_TOOLS.has(name);
}

/** From the call itself: what the sender wrote. Available while the call is still running. */
export function agentCommForToolUse(name: string, input: unknown): UiAgentComm | undefined {
  if (!COMM_TOOLS.has(name) || !isRecord(input)) return undefined;
  if (name === "subagent_message") return comm({ kind: "message", direction: "down", target: ref(input.target), ...clip(input.message) });
  if (name === "subagent_resume") return comm({ kind: "resume", direction: "down", taskId: ref(input.task_id), ...clip(input.directive) });
  // The task is created with the call's description, which is what the agent switcher lists.
  if (name === "subagent_run") return comm({ kind: "delegate", direction: "down", peer: peer(input.description) ?? peer(input.name), ...clip(input.prompt) });
  const status = reportStatus(input.status, input.content);
  return comm({ kind: status === "draft" ? "report" : "final", direction: "up", status, ...clip(input.content) });
}

/** From the result: delivery/launch status and, for a synchronous delegation, its authorized final report. */
export function agentCommForToolResult(name: string, output: unknown, ok: boolean): UiAgentComm | undefined {
  if (!COMM_TOOLS.has(name) || !ok) return undefined;
  if (name === "subagent_report") {
    const data = record(output);
    if (!data || typeof data.report !== "string") return undefined;
    const status = reportStatus(data.status, data.report);
    return comm({ kind: status === "draft" ? "report" : "final", direction: "up", status, ...clip(data.report) });
  }
  // Agent payloads pass the same source authorization as every other display of them.
  const data = record(sanitizeAgentToolPayload(name, output).value) ?? subagentHeader(output);
  const status = typeof data.status === "string" ? data.status : undefined;
  const taskId = ref(data.task_id);
  if (name === "subagent_message") return comm({ kind: "message", direction: "down", taskId, status });
  if (name === "subagent_resume") return comm({ kind: "resume", direction: "down", taskId, status });
  const proven = AUTHORIZED_SOURCES.has(String(data.displaySource)) && typeof data.content === "string" && data.content.trim();
  const reply = proven ? clip(data.content) : undefined;
  return comm({ kind: "delegate", direction: "down", taskId, status, ...(reply?.text ? { reply: { text: reply.text, truncated: reply.truncated === true, status } } : {}) });
}

/** The call's text (from the started line) and the result's status/reply. */
export function mergeAgentComm(result: UiAgentComm | undefined, started: UiAgentComm | undefined): UiAgentComm | undefined {
  if (!result) return started;
  if (!started) return result;
  return comm({ ...started, ...result, text: result.text ?? started.text, truncated: result.text !== undefined ? result.truncated : started.truncated, peer: result.peer ?? started.peer, reply: result.reply ?? started.reply });
}

/**
 * A background subagent's completion, as delivered to the main agent. Its body is shown only when the
 * notification records an authorized display source (or, without a result, the task's error diagnostic).
 */
export function agentCommForNotification(message: Message): UiAgentComm | undefined {
  const meta = record(message.metadata?.taskNotification);
  if (!meta || meta.type === "progress" || meta.status === "running") return undefined;
  const status = typeof meta.reportStatus === "string" ? meta.reportStatus : typeof meta.status === "string" ? meta.status : undefined;
  const authorized = AUTHORIZED_SOURCES.has(String(meta.displaySource)) || (meta.reportStatus === undefined && (meta.status === "failed" || meta.status === "killed"));
  const body = authorized ? notificationBody(message) : undefined;
  return comm({ kind: "final", direction: "up", peer: peer(meta.description), taskId: ref(meta.taskId), status, ...clip(body) });
}

export interface AgentPeerTask { taskId: string; agentId: string; description: string; names?: string[] }
export type AgentPeerIndex = ReadonlyMap<string, { taskId: string; label?: string }>;

/** Task id, agent id and session aliases of this session's subagents, each to the task and its switcher label. */
export function agentPeerIndex(tasks: readonly AgentPeerTask[]): AgentPeerIndex {
  const index = new Map<string, { taskId: string; label?: string }>();
  for (const task of tasks) {
    const entry = { taskId: task.taskId, label: peer(task.description) };
    for (const key of [task.taskId, task.agentId, ...(task.names ?? [])]) if (key && !index.has(key)) index.set(key, entry);
  }
  return index;
}

/**
 * Names the other side for display: the session task (by id, agent id or alias) gives its switcher label and
 * id; `self` names the observed subagent in its own view. Unresolved targets keep only human names, and ids
 * that do not belong to this session are dropped, so no opaque identifier is shown.
 */
export function resolveAgentComm(value: UiAgentComm, index: AgentPeerIndex, self?: string): UiAgentComm {
  const hit = (value.taskId && index.get(value.taskId)) || (value.target && index.get(value.target)) || undefined;
  const { target, taskId: _taskId, ...rest } = value;
  if (hit) return comm({ ...rest, peer: hit.label ?? rest.peer, taskId: hit.taskId });
  const fallback = rest.peer ?? peer(target, true) ?? (value.direction === "up" ? peer(self) : undefined);
  return comm({ ...rest, peer: fallback });
}

function notificationBody(message: Message): string | undefined {
  const block = message.blocks.find(item => item.type === "text");
  if (block?.type !== "text") return undefined;
  const match = /^<task-notification [^\n]*>\n([\s\S]*)\n<\/task-notification>$/u.exec(block.text);
  return match?.[1];
}

function reportStatus(status: unknown, content: unknown): string {
  if (status === "draft" || status === "completed" || status === "incomplete") return status;
  return typeof content === "string" && content.trim().startsWith("INCOMPLETE") ? "incomplete" : "draft";
}

function clip(value: unknown): { text?: string; truncated?: boolean } {
  if (typeof value !== "string") return {};
  const text = value.replace(/\r\n/g, "\n").trim();
  if (!text) return {};
  return text.length > AGENT_COMM_TEXT_LIMIT ? { text: text.slice(0, AGENT_COMM_TEXT_LIMIT), truncated: true } : { text };
}

/** A human name for the other side; opaque task/agent identifiers are not shown (named targets are). */
function peer(value: unknown, dropIdentifiers = false): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text || (dropIdentifiers && /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i.test(text) && /\d/.test(text) && text.length >= 8)) return undefined;
  return text.length > PEER_LIMIT ? `${text.slice(0, PEER_LIMIT)}…` : text;
}

function ref(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, PEER_LIMIT) : undefined;
}

function comm(value: UiAgentComm): UiAgentComm {
  return compact(value);
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (isRecord(value)) return value;
  if (typeof value !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function compact<T extends object>(value: T): T {
  const fields = value as Record<string, unknown>;
  for (const key of Object.keys(fields)) if (fields[key] === undefined) delete fields[key];
  return value;
}
