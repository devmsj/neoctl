import { randomUUID } from "node:crypto";
import type { ModelUsage } from "../model/model-gateway.js";

export type MessageRole = "system" | "user" | "assistant" | "tool_result" | "progress" | "attachment" | "tombstone";

export interface ImageStorageRef {
  path: string;
  format: "base64" | "data-url";
  /** SHA-256 of the decoded image bytes, used to detect missing/corrupt storage. */
  contentHash?: string;
  /** UTF-8 byte length of the stored payload. */
  storedBytes?: number;
}

export interface ImageMessageBlock {
  type: "image";
  /** Immutable identity of this image resource. Labels are display aliases only. */
  imageId?: string;
  /** Session-allocated alias; never derived from the current context position. */
  imageAlias?: string;
  mimeType: string;
  data: string;
  label?: string;
  storage?: ImageStorageRef;
}

export type MessageBlock =
  | { type: "text"; text: string; displayChannel?: "visible" }
  | ImageMessageBlock
  | { type: "thinking"; text: string; signature?: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; toolUseId: string; name: string; ok: boolean; output: unknown };

export interface Message {
  id: string;
  role: MessageRole;
  createdAt: string;
  blocks: MessageBlock[];
  providerMessageId?: string;
  requestId?: string;
  usage?: ModelUsage;
  isMeta?: boolean;
  isApiErrorMessage?: boolean;
  metadata?: Record<string, unknown>;
}

export interface ToolUseRequest {
  id: string;
  name: string;
  input: unknown;
}

export interface SystemInitPayload {
  agentId: string;
  tools: string[];
  model?: string;
  commands?: string[];
  agents?: string[];
  skills?: string[];
  plugins?: string[];
}

export function createImageId(): string {
  return `image_${randomUUID()}`;
}

export function createTextMessage(role: MessageRole, text: string): Message {
  return {
    id: cryptoId(),
    role,
    createdAt: new Date().toISOString(),
    blocks: [{ type: "text", text }],
  };
}

export interface TaskNotificationPayload {
  taskId: string;
  agentId: string;
  status: string;
  type?: string;
  content: string;
  /** Final report completeness ("completed" | "incomplete"); a completed task can carry an incomplete report. */
  reportStatus?: string;
  /** Provenance of content (display authorization) and the task description; metadata only, not model text. */
  displaySource?: string;
  description?: string;
  /** Butler sessions: the duty this worker belongs to (a validated duty ID). */
  duty?: string;
}

export function createTaskNotificationMessage(payload: TaskNotificationPayload): Message {
  const typeAttribute = payload.type ? ` type="${payload.type}"` : "";
  const reportAttribute = payload.reportStatus ? ` report_status="${payload.reportStatus}"` : "";
  const dutyAttribute = payload.duty && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(payload.duty) ? ` duty="${payload.duty}"` : "";
  return {
    ...createTextMessage(
      "user",
      `<task-notification task_id="${payload.taskId}" agent_id="${payload.agentId}" status="${payload.status}"${typeAttribute}${reportAttribute}${dutyAttribute}>\n${payload.content}\n</task-notification>`,
    ),
    isMeta: true,
    metadata: {
      internalNotification: true,
      taskNotification: {
        taskId: payload.taskId,
        agentId: payload.agentId,
        status: payload.status,
        type: payload.type,
        ...(payload.reportStatus ? { reportStatus: payload.reportStatus } : {}),
        ...(payload.displaySource ? { displaySource: payload.displaySource } : {}),
        ...(payload.description ? { description: payload.description } : {}),
        ...(dutyAttribute ? { duty: payload.duty } : {}),
      },
    },
  };
}

/**
 * A subagent has no human user: every user-role message in its context comes either from the
 * parent (main) agent or from the framework. Each is its own message with an explicit source;
 * framework text is never mixed into what the parent wrote.
 */
export type ParentMessageKind = "task" | "message" | "resume";
const PARENT_MESSAGE_TAG = "parent-message";
const PARENT_MESSAGE_CLOSE = `</${PARENT_MESSAGE_TAG}>`;
const PARENT_MESSAGE_CLOSE_ESCAPED = `<\\/${PARENT_MESSAGE_TAG}>`;

/** What the parent agent wrote, delivered to the subagent with its source; counts as the subagent's user turn. */
export function createParentAgentMessage(text: string, kind: ParentMessageKind): Message {
  const body = text.split(PARENT_MESSAGE_CLOSE).join(PARENT_MESSAGE_CLOSE_ESCAPED);
  return {
    ...createTextMessage("user", `<${PARENT_MESSAGE_TAG} from="main_agent" kind="${kind}">\n${body}\n${PARENT_MESSAGE_CLOSE}`),
    metadata: { agentMessageSource: "parent", agentMessageKind: kind },
  };
}

/** Runtime instructions for a subagent (required report, ...): separate meta messages, never part of a parent message. */
export function createAgentSystemNotice(text: string, kind: string): Message {
  return {
    ...createTextMessage("user", `<system-notice>\n${text}\n</system-notice>`),
    isMeta: true,
    metadata: { agentMessageSource: "system", agentMessageKind: kind },
  };
}

/** Display text of a user-role text block: a parent message shows what the parent wrote, without the source envelope. */
export function userDisplayText(message: Pick<Message, "metadata">, text: string): string {
  if (message.metadata?.agentMessageSource !== "parent") return text;
  const match = /^<parent-message from="main_agent" kind="[a-z]+">\n([\s\S]*)\n<\/parent-message>$/u.exec(text);
  return match ? match[1]!.split(PARENT_MESSAGE_CLOSE_ESCAPED).join(PARENT_MESSAGE_CLOSE) : text;
}

export function createThinkingMessage(text: string, signature?: string): Message {
  return {
    id: cryptoId(),
    role: "assistant",
    createdAt: new Date().toISOString(),
    blocks: [{ type: "thinking", text, signature }],
  };
}

/**
 * Thinking blocks are local observability data. They may be displayed and
 * persisted, but must never become model input on a later request.
 */
export function withoutThinkingBlocks(messages: readonly Message[]): Message[] {
  return messages.flatMap((message) => {
    const blocks = message.blocks.filter((block) => block.type !== "thinking");
    if (blocks.length === message.blocks.length) return [message];
    if (blocks.length === 0) return [];
    return [{ ...message, blocks }];
  });
}

export function createToolResultMessage(request: ToolUseRequest, ok: boolean, output: unknown): Message {
  return {
    id: cryptoId(),
    role: "tool_result",
    createdAt: new Date().toISOString(),
    blocks: [{ type: "tool_result", toolUseId: request.id, name: request.name, ok, output }],
  };
}

export function createTombstoneMessage(reason: string): Message {
  return {
    ...createTextMessage("tombstone", reason),
    isMeta: true,
    metadata: { tombstone: true },
  };
}

export function createSystemInitMessage(payload: SystemInitPayload): Message {
  return {
    ...createTextMessage("system", `System initialized for ${payload.agentId}`),
    isMeta: true,
    metadata: { systemInit: true, ...payload },
  };
}

function cryptoId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
