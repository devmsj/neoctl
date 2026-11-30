import fsp from "node:fs/promises";
import type { Message, MessageBlock } from "../types/messages.js";
import { HISTORICAL_USER_NOTICE, HISTORICAL_USER_OPEN, HISTORICAL_USER_PREFIX, HISTORICAL_USER_SUFFIX, historicalWrapperLead, type CompactionReport } from "../context/compaction.js";
import { historicalImagePlaceholder, imageReference, isHistoricalUserMessage } from "../core/historical-images.js";

/** One compact record of a transcript: the complete replacement window the model continued from. */
export interface CompactionCheckpoint {
  createdAt?: string;
  reason?: string;
  report?: CompactionReport;
  messages: Message[];
}

export type CompactionBlockView =
  | { type: "text"; text: string }
  | {
      type: "image";
      /** Unique tool reference (session alias img_N, else image id); display labels like [img#1] repeat across messages. */
      ref?: string;
      imageId?: string;
      label?: string;
      mimeType: string;
      src?: string;
      /** placeholder: the model sees only modelText and loads pixels with image_inspect; pixels: sent with every request. */
      delivery: "placeholder" | "pixels";
      modelText: string;
    };

export interface PreservedUserView {
  id: string;
  createdAt?: string;
  /** historical: quoted as an earlier request; pending: the unanswered latest request, sent as a normal user message. */
  status: "historical" | "pending";
  truncated: boolean;
  blocks: CompactionBlockView[];
  /** The exact text content the model receives for this message (images shown as their placeholder / pixel marker). */
  modelText: string;
}

export interface CompactionDetailPayload {
  ok: true;
  createdAt?: string;
  reason?: string;
  window: {
    messages: number;
    userMessages: number;
    historicalUserMessages: number;
    pendingUserMessages: number;
    images: number;
    placeholderImages: number;
    checkpointChars: number;
    otherMessages: number;
  };
  /** Chronological slice [start, end) of the preserved user messages; earlier slices are fetched on demand. */
  users: { items: PreservedUserView[]; start: number; end: number; total: number };
  /** Only on the first (latest) slice: the checkpoint is the last message of the window. */
  checkpoint?: { text: string };
  /**
   * Only on the first slice: the provenance notice for historical messages. Current windows state it once
   * (repeats = 1); windows written by earlier versions repeated it in every historical message.
   */
  historicalNotice?: { text: string; repeats: number };
  others?: Array<{ role: string; text: string }>;
}

const MAX_RECORD_BYTES = 64 * 1024 * 1024;
const READ_CHUNK = 256 * 1024;
const CACHE_MAX = 6;
const cache = new Map<string, Promise<CompactionCheckpoint | undefined>>();

/**
 * Read the compact record that starts exactly at a byte offset. The offset must be a line start and the record must be a
 * compact entry of the expected agent (and session, when given): arbitrary offsets never expose partial transcript content.
 * Records are immutable (append-only transcript), so parsed checkpoints are cached by file identity + offset.
 */
export async function readCompactCheckpointAt(transcriptPath: string, offset: number, agentId: string, sessionId?: string): Promise<CompactionCheckpoint | undefined> {
  if (!Number.isSafeInteger(offset) || offset < 0) return undefined;
  const stat = await fsp.stat(transcriptPath).catch(() => undefined);
  if (!stat?.isFile() || offset >= stat.size) return undefined;
  const key = [transcriptPath, stat.ino, stat.birthtimeMs, offset, agentId, sessionId ?? ""].join("\u0000");
  let pending = cache.get(key);
  if (!pending) {
    pending = readRecord(transcriptPath, offset, agentId, sessionId);
    cache.set(key, pending);
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
    pending.then(value => { if (!value) cache.delete(key); }, () => cache.delete(key));
  } else {
    cache.delete(key); cache.set(key, pending);
  }
  return pending;
}

async function readRecord(transcriptPath: string, offset: number, agentId: string, sessionId?: string): Promise<CompactionCheckpoint | undefined> {
  const handle = await fsp.open(transcriptPath, "r");
  try {
    const { size } = await handle.stat();
    if (offset > 0) {
      const previous = Buffer.alloc(1);
      await handle.read(previous, 0, 1, offset - 1);
      if (previous[0] !== 10) return undefined;
    }
    const chunks: Buffer[] = [];
    let position = offset, total = 0, complete = false;
    while (position < size && !complete) {
      const buffer = Buffer.allocUnsafe(Math.min(READ_CHUNK, size - position));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (!bytesRead) break;
      const slice = buffer.subarray(0, bytesRead);
      const newline = slice.indexOf(10);
      chunks.push(newline >= 0 ? slice.subarray(0, newline) : slice);
      complete = newline >= 0;
      position += bytesRead; total += bytesRead;
      if (total > MAX_RECORD_BYTES) return undefined;
    }
    const entry = JSON.parse(Buffer.concat(chunks).toString("utf8").replace(/\r$/u, "")) as Record<string, unknown>;
    if (entry?.type !== "compact" || entry.agentId !== agentId || (sessionId && entry.sessionId !== sessionId)) return undefined;
    return {
      createdAt: typeof entry.createdAt === "string" ? entry.createdAt : undefined,
      reason: typeof entry.reason === "string" ? entry.reason : undefined,
      report: entry.report as CompactionReport | undefined,
      messages: Array.isArray(entry.replacementMessages) ? entry.replacementMessages as Message[] : [],
    };
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

/** What the model sees after this compaction, organized for people; preserved user messages are paged from the newest. */
export function buildCompactionDetail(checkpoint: CompactionCheckpoint, options: { before?: number; limit?: number } = {}): CompactionDetailPayload {
  const users = checkpoint.messages.filter(message => message.metadata?.compactPreservedUser === true);
  const boundary = [...checkpoint.messages].reverse().find(message => message.metadata?.compactBoundary === true);
  const others = checkpoint.messages.filter(message => message !== boundary && message.metadata?.compactPreservedUser !== true);
  const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 20)));
  const end = Math.max(0, Math.min(users.length, Number.isSafeInteger(options.before) ? options.before! : users.length));
  const start = Math.max(0, end - limit);
  let images = 0, placeholderImages = 0;
  for (const message of users) for (const block of message.blocks) if (block.type === "image") {
    images += 1;
    if (isHistoricalUserMessage(message)) placeholderImages += 1;
  }
  const checkpointText = boundary ? textOf(boundary.blocks) : "";
  const latest = end === users.length;
  return {
    ok: true,
    createdAt: checkpoint.createdAt,
    reason: checkpoint.reason,
    window: {
      messages: checkpoint.messages.length,
      userMessages: users.length,
      historicalUserMessages: users.filter(isHistoricalUserMessage).length,
      pendingUserMessages: users.filter(message => !isHistoricalUserMessage(message)).length,
      images,
      placeholderImages,
      checkpointChars: checkpointText.length,
      otherMessages: others.length,
    },
    users: { items: users.slice(start, end).map(preservedUserView), start, end, total: users.length },
    ...(latest && boundary ? { checkpoint: { text: checkpointText } } : {}),
    ...(latest ? noticeOf(users) : {}),
    ...(latest && others.length ? { others: others.map(message => ({ role: message.role, text: textOf(message.blocks) })) } : {}),
  };
}

/** Messages of the window that may serve images in this view (cached by the caller so image requests never rescan the transcript). */
export function compactionDetailMessages(checkpoint: CompactionCheckpoint, detail: CompactionDetailPayload): Message[] {
  const users = checkpoint.messages.filter(message => message.metadata?.compactPreservedUser === true);
  return users.slice(detail.users.start, detail.users.end);
}

function preservedUserView(message: Message): PreservedUserView {
  const historical = isHistoricalUserMessage(message);
  const marker = typeof message.metadata?.compactUserTruncationMarker === "string" ? message.metadata.compactUserTruncationMarker : undefined;
  const modelBlocks: string[] = [];
  const blocks: CompactionBlockView[] = [];
  let truncated = false;
  // Our own wrapper blocks (notice/open tag at the start, close tag at the end) are presented as the status
  // badge and the shared notice, not as user text; they stay in modelText. Position-based: user text is never hidden.
  const lead = historical ? historicalWrapperLead(message.blocks) : 0;
  const tail = lead && isText(message.blocks.at(-1), HISTORICAL_USER_SUFFIX) ? message.blocks.length - 1 : message.blocks.length;
  for (const [index, block] of message.blocks.entries()) {
    if (block.type === "image") {
      const ref = imageReference(block);
      const modelText = historical ? historicalImagePlaceholder(block) : `<image pixels: ${ref ?? block.label ?? block.mimeType}>`;
      modelBlocks.push(modelText);
      blocks.push({
        type: "image", ref, imageId: block.imageId, label: block.label, mimeType: block.mimeType,
        src: block.imageId ? `/api/images/by-id/${encodeURIComponent(block.imageId)}` : block.storage?.path || block.data ? `/api/images/${encodeURIComponent(message.id)}/${index}` : undefined,
        delivery: historical ? "placeholder" : "pixels",
        modelText,
      });
      continue;
    }
    if (block.type !== "text") continue;
    modelBlocks.push(block.text);
    if (index < lead || index >= tail) continue;
    if (marker && block.text === marker) { truncated = true; continue; }
    const previous = blocks.at(-1);
    if (previous?.type === "text") previous.text += `\n${block.text}`;
    else blocks.push({ type: "text", text: block.text });
  }
  return { id: message.id, createdAt: message.createdAt, status: historical ? "historical" : "pending", truncated, blocks, modelText: modelBlocks.join("\n") };
}

function isText(block: MessageBlock | undefined, text: string): boolean {
  return block?.type === "text" && block.text === text;
}

function noticeOf(users: readonly Message[]): Pick<CompactionDetailPayload, "historicalNotice"> {
  let current = 0, legacy = 0;
  for (const message of users) {
    if (!isHistoricalUserMessage(message)) continue;
    if (isText(message.blocks[0], HISTORICAL_USER_NOTICE) && isText(message.blocks[1], HISTORICAL_USER_OPEN)) current += 1;
    else if (isText(message.blocks[0], HISTORICAL_USER_PREFIX)) legacy += 1;
  }
  if (current) return { historicalNotice: { text: HISTORICAL_USER_NOTICE, repeats: current } };
  if (legacy) return { historicalNotice: { text: HISTORICAL_USER_PREFIX.slice(0, -HISTORICAL_USER_OPEN.length).trimEnd(), repeats: legacy } };
  return {};
}

function textOf(blocks: readonly MessageBlock[]): string {
  return blocks.flatMap(block => block.type === "text" ? [block.text] : block.type === "image" ? [`<image ${imageReference(block) ?? block.label ?? block.mimeType}>`] : []).join("\n");
}
