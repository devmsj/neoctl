import fs from "node:fs";
import { recordUserArchiveAppend } from "./user-message-archive.js";
import { transcriptLines, reverseTranscriptLines, reverseTranscriptLinesAsync, readResumeCache, writeResumeCache, writeResumeCacheText, transcriptStamp, type TranscriptLine } from "./transcript-reader.js";
import { readTranscriptSummary, forgetTranscriptSummary } from "./session-summary.js";
import { cleanSessionTitle } from "./session-title.js";
import { normalizeSessionCustomTitle, readSessionCustomTitle, readSessionCustomTitles, sessionCustomTitleTooLong, SESSION_CUSTOM_TITLE_MAX_LENGTH, writeSessionCustomTitle } from "./session-custom-titles.js";
import { isExecutionState, type ExecutionState } from "../core/execution-state.js";
import { isTimingRecord, restoredTiming, type TimingRecord } from "../core/query-timing.js";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { CompactionReason, CompactionReport } from "../context/compaction.js";
import type { AppPromptValue } from "../app/app-prompt.js";
import { validateSessionPromptState, type SessionPromptState } from "../core/session-settings-prompt.js";
import type { Message } from "../types/messages.js";
import type { ReasoningConfig } from "../model/model-gateway.js";
import { jsonClone } from "../core/json-clone.js";
import { getNeoctlHome } from "../paths.js";
import { FileToolResultMemory, type ContentReplacementRecord, type ToolResultMemory } from "./tool-result-memory.js";

export type SessionMode = "butler";
/**
 * The session's model selection; reasoning null = off, undefined = provider default. `pending`: accepted but not
 * yet effective when recorded (a later record supersedes it).
 */
export interface SessionModelSelection { model: string; reasoning?: ReasoningConfig | null; pending?: boolean }
/** Provider-private replay epoch: `key` hashes the effective model and connection identity (never a secret). */
export interface ProviderEpoch { id: string; key: string }
export type SessionTitleKind = "initial" | "refinement";

export type SessionTranscriptEntry =
  | { type: "session-created"; sessionId: string; agentId: string; mode: SessionMode }
  | { type: "execution"; sessionId: string; agentId: string; execution: ExecutionState }
  | { type: "timing"; sessionId: string; agentId: string; timing: TimingRecord; runGeneration?: number }
  | { type: "message"; sessionId: string; agentId: string; message: Message; runGeneration?: number }
  | { type: "content-replacement"; sessionId: string; agentId: string; replacements: ContentReplacementRecord[] }
  | { type: "title"; sessionId: string; agentId: string; title: string; createdAt: string; kind?: SessionTitleKind }
  | { type: "app-prompt"; sessionId: string; agentId: string; createdAt: string; appPrompt?: AppPromptValue }
  | { type: "session-prompt"; sessionId: string; agentId: string; createdAt: string; prompt: SessionPromptState }
  | { type: "model-selection-cleared"; sessionId: string; agentId: string; cleared: boolean }
  | { type: "fast-mode"; sessionId: string; agentId: string; createdAt: string; enabled: boolean }
  | { type: "session-model"; sessionId: string; agentId: string; createdAt: string; model: SessionModelSelection }
  | { type: "provider-epoch"; sessionId: string; agentId: string; createdAt: string; epoch: ProviderEpoch }
  | { type: "context-window"; sessionId: string; agentId: string; createdAt: string; tokens: number }
  /** The session's workspace: `cwd` is its primary directory, `paths` every workspace path. Latest record wins. */
  | { type: "workspace"; sessionId: string; agentId: string; createdAt: string; cwd: string; paths: string[] }
  | {
      type: "compact";
      sessionId: string;
      agentId: string;
      createdAt: string;
      replacementMessages?: Message[];
      reason?: CompactionReason;
      report?: CompactionReport;
      windowNumber?: number;
      firstWindowId?: string;
      previousWindowId?: string;
      windowId?: string;
    }
  | { type: "reset"; sessionId: string; agentId: string; createdAt: string };

export interface SessionStoreOptions {
  /** Child transcripts live in a physical subagents directory, outside the top-level ID namespace. */
  child?: boolean;
  mode?: SessionMode;
  cwd?: string;
  agentId: string;
  sessionId?: string;
  rootDir?: string;
  resume?: boolean;
  toolResultThresholdChars?: number;
  /** Keep archival display bodies on disk; model context is always restored in full. */
  lazyDisplay?: boolean;
  /** Called (synchronously, errors ignored) when a session opened before its first write gets its folder. */
  onMaterialize?: () => void;
}

/** A session's workspace as recorded in its transcript. */
export interface SessionWorkspaceRecord { cwd: string; paths: string[] }

export interface SessionListOptions {
  mode?: "normal" | "butler";
  cwd?: string;
  agentId?: string;
  rootDir?: string;
  limit?: number;
}

export interface SessionDeleteOptions {
  cwd?: string;
  sessionId: string;
  rootDir?: string;
}

export interface SessionRenameOptions extends SessionDeleteOptions {
  /** The user's title; blank (or absent) clears it so the automatic title shows again. */
  title?: string | null;
  /** Storage root of the caller's own open session that has not been written yet (it has no folder to locate). */
  unwrittenRoot?: string;
}

export interface SessionSummary {
  mode?: SessionMode;
  sessionId: string;
  sessionDir: string;
  transcriptPath: string;
  /** Shown title: the user's custom title when set, otherwise the automatic one. */
  title?: string;
  /** Title set by the user; automatic naming never replaces it. */
  customTitle?: string;
  /** Automatic (model generated) title, present while a custom title hides it. */
  autoTitle?: string;
  updatedAt?: string;
  /** Latest recorded primary workspace directory; absent for sessions written before it was recorded. */
  workspace?: string;
  entryCount: number;
  messages: number;
  contentReplacements: number;
}

export type SessionDisplayEntry =
  | { type: "message"; message: Message }
  | { type: "compact"; createdAt: string; reason?: CompactionReason; report?: CompactionReport };

export interface SessionStoreSnapshot {
  mode?: SessionMode;
  createdAt?: string;
  updatedAt?: string;
  sessionId: string;
  sessionDir: string;
  transcriptPath: string;
  /** Shown title: the user's custom title when set, otherwise the automatic one. */
  title?: string;
  /** Title set by the user (see SessionStore.rename). */
  customTitle?: string;
  /** Automatic (model generated) title, whether or not a custom title hides it. */
  autoTitle?: string;
  titleKind?: SessionTitleKind;
  hasInitialTitle: boolean;
  hasTitleRefinement: boolean;
  resumedMessages: number;
  contentReplacements: number;
  appPrompt?: AppPromptValue;
  sessionPrompt?: SessionPromptState;
  fastMode: boolean;
  modelSelectionCleared?: boolean;
  contextWindowTokens?: number;
  windowNumber: number;
  lastCompaction?: CompactionReport;
  firstWindowId: string;
  previousWindowId?: string;
  windowId: string;
}

export interface SessionDisplayPage {
  entries: SessionDisplayEntry[];
  offsets: number[];
  timings: TimingRecord[];
  before: number;
  hasMore: boolean;
  epoch: string;
}

export interface SessionTitleState {
  title?: string;
  kind?: SessionTitleKind;
  hasInitialTitle: boolean;
  hasRefinement: boolean;
}

export class SessionStore {
  readonly mode?: SessionMode;
  readonly sessionId: string;
  readonly sessionDir: string;
  readonly transcriptPath: string;
  readonly toolResultMemory: ToolResultMemory;
  private writeFailed = false;
  /** Set while the session exists only in memory; cleared by its first write (see materialize). */
  private unwritten?: { mode?: SessionMode };
  private onMaterialize?: () => void;
  /** Whether the transcript exists (a session folder can exist before it, e.g. for the image catalog). */
  private transcriptWritten = false;
  /** Workspace as last written to the transcript. */
  private recordedWorkspace?: SessionWorkspaceRecord;
  /** Workspace not written yet: it goes in just before the next record (opening a session writes nothing). */
  private pendingWorkspace?: SessionWorkspaceRecord;
  private readonly lazyDisplay: boolean;
  private displayStart = 0;
  private displayCount = 0;
  private demoMode?: string;
  private lastCompactOffset = -1;
  private cacheSourceStamp?: string;
  private cacheInvalid = false;
  private cacheTimer?: ReturnType<typeof setTimeout>;
  private cacheWrite: Promise<void> = Promise.resolve();
  private updatedAt?: string;
  private createdAt?: string;
  private execution?: ExecutionState;
  private readonly agentId: string;
  private readonly resumedMessages: Message[];
  private readonly displayEntries: SessionDisplayEntry[];
  private readonly contentReplacements: ContentReplacementRecord[];
  private title?: string;
  private customTitle?: string;
  private titleKind?: SessionTitleKind;
  private hasInitialTitle = false;
  private hasTitleRefinement = false;
  private appPrompt?: AppPromptValue;
  private sessionPrompt?: SessionPromptState;
  private fastMode = false;
  private modelSelectionCleared = false;
  private sessionModel?: SessionModelSelection;
  private providerEpoch?: ProviderEpoch;
  private contextWindowTokens?: number;
  private lastCompaction?: CompactionReport;
  private windowNumber: number;
  private firstWindowId: string;
  private previousWindowId?: string;
  private windowId: string;

  private readonly timings = new Map<string, TimingRecord>();
  /**
   * Raw timing records of the latest run (file order), maintained on every append by this writer. Valid while the
   * transcript size equals `size`; any other writer's append makes the next read rescan, as before.
   */
  private timingLog?: { size: number; displayStart: number; records: TimingRecord[] };
  /** First history page read asynchronously on open; served once while nothing has been appended since. */
  private firstPage?: { size: number; page: SessionDisplayPage };
  /** fsync runs off the event loop after the synchronous append; appends during a sync are covered by one more. */
  private durableSync?: Promise<void>;
  private durableDirty = false;

  private constructor(options: SessionStoreOptions, sessionId: string, loaded: LoadedTranscript) {
    this.mode = loaded.mode;
    this.agentId = options.agentId;
    this.lazyDisplay = options.lazyDisplay === true;
    this.displayStart = loaded.displayStart;
    this.displayCount = loaded.displayCount;
    this.demoMode = loaded.demoMode;
    this.lastCompactOffset = loaded.lastCompactOffset;
    this.sessionId = sessionId;
    this.sessionDir = path.join(resolveSessionRoot(options), sessionId);
    this.transcriptPath = path.join(this.sessionDir, "transcript.jsonl");
    this.resumedMessages = loaded.messages;
    this.execution = loaded.execution;
    for (const record of loaded.timings.values()) this.timings.set(record.id, restoredTiming(record));
    this.displayEntries = loaded.displayEntries;
    this.contentReplacements = loaded.replacements;
    this.title = loaded.title;
    this.titleKind = loaded.titleKind;
    this.hasInitialTitle = loaded.hasInitialTitle;
    this.hasTitleRefinement = loaded.hasTitleRefinement;
    this.appPrompt = loaded.appPrompt;
    this.sessionPrompt = loaded.sessionPrompt;
    this.fastMode = loaded.fastMode;
    this.modelSelectionCleared = loaded.modelSelectionCleared ?? false;
    this.sessionModel = loaded.sessionModel;
    this.providerEpoch = loaded.providerEpoch;
    this.contextWindowTokens = loaded.contextWindowTokens;
    this.recordedWorkspace = normalizeWorkspaceRecord(loaded.workspace);
    this.onMaterialize = options.onMaterialize;
    this.lastCompaction = loaded.lastCompaction ? cloneCompactionReport(loaded.lastCompaction) : undefined;
    this.windowNumber = loaded.windowNumber;
    this.firstWindowId = loaded.firstWindowId ?? randomUUID();
    this.previousWindowId = loaded.previousWindowId;
    this.windowId = loaded.windowId ?? this.firstWindowId;
    this.toolResultMemory = new FileToolResultMemory(
      {
        sessionDir: this.sessionDir,
        thresholdChars: options.toolResultThresholdChars,
      },
      loaded.replacements,
    );
  }

  static async open(options: SessionStoreOptions): Promise<SessionStore> {
    const requestedSessionId = normalizeRequestedSessionId(options.sessionId);
    const sessionId =
      options.resume && (!requestedSessionId || requestedSessionId === "latest")
        ? (await findLatestSessionId(options)) ?? createSessionId()
        : requestedSessionId ?? createSessionId();
    const normalRoot = resolveSessionRoot(options), roots = sessionRoots(normalRoot);
    const existing = options.child ? undefined : locateSessionRoot(normalRoot, sessionId);
    if (existing && (options.mode || !options.resume && existing === roots.butler)) throw new Error("Session ID already exists.");
    const rootDir = existing ?? (options.mode === "butler" ? roots.butler : roots.normal);
    options = { ...options, rootDir };
    const sessionDir = path.join(rootDir, sessionId);
    checkSessionPaths(sessionDir);
    const transcriptPath = path.join(sessionDir, "transcript.jsonl");
    if (options.mode && (options.resume || options.mode !== "butler")) throw new Error("Mode is only set when creating a butler session.");
    // A session not on disk yet stays off it until its first write: opening one (a new tab, a new session or
    // butler nobody sends anything to) leaves nothing behind.
    const unwritten = !options.child && !existing;
    const loaded = options.resume && !unwritten
      ? await loadTranscript(transcriptPath, options.agentId, { repairUnterminatedTail: true, lazyDisplay: options.lazyDisplay })
      : createEmptyLoadedTranscript();
    if (!unwritten) await fsp.mkdir(sessionDir, { recursive: true });
    checkSessionPaths(sessionDir);
    if (options.mode) loaded.mode = options.mode;
    else if (!options.resume && fs.existsSync(transcriptPath)) {
      // Reopening an existing id without history must not drop its immutable policy.
      loaded.mode = (await readTranscriptSummary(transcriptPath, await fsp.stat(transcriptPath), options.agentId)).mode;
    }
    if (!options.child && (loaded.mode === "butler") !== (rootDir === roots.butler)) throw new Error("Session mode does not match its storage root.");
    const store = new SessionStore(options, sessionId, loaded);
    store.customTitle = await readSessionCustomTitle(path.dirname(sessionDir), sessionId);
    // Read once on open, never stat the transcript on streaming snapshots.
    const transcriptStat = await fsp.stat(transcriptPath).catch(() => undefined);
    store.transcriptWritten = !!transcriptStat;
    store.cacheSourceStamp = loaded.sourceStamp;
    store.cacheInvalid = options.resume ? loaded.sourceStamp !== (transcriptStat && transcriptStamp(transcriptStat)) : !!transcriptStat?.size;
    store.updatedAt = transcriptStat?.mtime.toISOString();
    store.createdAt = (transcriptStat ?? await fsp.stat(sessionDir).catch(() => undefined))?.birthtime.toISOString() ?? new Date().toISOString();
    if (options.resume && options.lazyDisplay && transcriptStat?.size) {
      // Read here with async I/O: the first page and the status timings are needed right after open, and the
      // synchronous readers would otherwise block every other session while a large transcript is scanned.
      const size = transcriptStat.size, displayStart = store.displayStart;
      const [page, timings] = await Promise.all([
        readDisplayPageAsync(transcriptPath, options.agentId, displayStart),
        readLatestRunTimingsAsync(transcriptPath, options.agentId, displayStart, size, false),
      ]);
      store.firstPage = { size, page };
      store.timingLog = { size, displayStart, records: timings };
    } else if (!transcriptStat?.size) {
      store.timingLog = { size: 0, displayStart: store.displayStart, records: [] };
    }
    if (unwritten) store.unwritten = { mode: options.mode };
    return store;
  }

  /** Concurrent list requests (several tabs, list + quick switcher) share one directory scan; each gets its own copy. */
  static async list(options: SessionListOptions = {}): Promise<SessionSummary[]> {
    const physicalRoot = sessionRoots(resolveSessionRoot(options))[options.mode ?? "normal"];
    options = { ...options, rootDir: physicalRoot };
    const key = JSON.stringify([physicalRoot, options.mode ?? "normal", options.agentId ?? null, options.limit ?? null]);
    // Joining is only safe if nothing was written since that scan started: otherwise it could miss the write.
    let pending = inflightLists.get(key);
    if (!pending || pending.generation !== transcriptWrites) {
      const scan = SessionStore.scanList(options);
      const entry = { generation: transcriptWrites, promise: scan };
      inflightLists.set(key, entry);
      void scan.finally(() => { if (inflightLists.get(key) === entry) inflightLists.delete(key); }).catch(() => undefined);
      pending = entry;
    }
    return (await pending.promise).map((summary) => ({ ...summary }));
  }

  private static async scanList(options: SessionListOptions): Promise<SessionSummary[]> {
    const root = resolveSessionRoot(options);
    checkSessionDirectory(root);
    const entries = await fsp.readdir(root, { withFileTypes: true }).catch(() => []);
    const directories = entries.filter((entry) => entry.isDirectory());
    const customTitles = directories.length ? await readSessionCustomTitles(root) : {};
    const summaries: (SessionSummaryWithUpdatedAtMs | undefined)[] = new Array(directories.length);
    let cursor = 0;
    // Bound disk reads and transient JSON allocations; warm lists only stat files.
    await Promise.all(Array.from({ length: Math.min(8, directories.length) }, async () => {
      while (cursor < directories.length) {
        const index = cursor++;
        const sessionId = normalizeRequestedSessionId(directories[index]!.name)!;
        const sessionDir = path.join(root, sessionId);
        // No per-folder synchronous checkSessionPaths: the root was checked above, a Dirent directory is never a
        // symlink/junction, and the transcript gets the same file/link/nlink checks from the lstat below.
        const transcriptPath = path.join(sessionDir, "transcript.jsonl");
        const stat = await fsp.lstat(transcriptPath).catch(() => undefined);
        if (!stat) { forgetTranscriptSummary(transcriptPath); continue; }
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) throw new Error("Unsafe session transcript");
        // Deleted while listing: drop that row, never fail the whole list.
        const facts = await readTranscriptSummary(transcriptPath, stat, options.agentId)
          .catch((error: unknown) => { if (isNodeError(error) && error.code === "ENOENT") return undefined; throw error; });
        if (!facts) { forgetTranscriptSummary(transcriptPath); continue; }
        if ((facts.mode ?? "normal") !== (options.mode ?? "normal")) throw new Error("Session mode does not match its storage root.");
        const customTitle = Object.hasOwn(customTitles, sessionId) ? customTitles[sessionId] : undefined;
        const { title: autoTitle, ...rest } = facts;
        summaries[index] = {
          sessionId, sessionDir, transcriptPath,
          updatedAt: stat.mtime.toISOString(), updatedAtMs: stat.mtimeMs,
          ...rest,
          ...withSessionTitles(autoTitle, customTitle),
        };
      }
    }));

    return summaries
      .filter(isSessionSummaryWithUpdatedAtMs)
      // Agent lists show conversations only: a session nothing was sent in (settings at most) holds no place.
      .filter((summary) => !options.agentId || summary.messages > 0 || summary.title !== undefined)
      .sort((left, right) => right.updatedAtMs - left.updatedAtMs)
      .slice(0, Math.max(0, options.limit ?? Number.POSITIVE_INFINITY))
      .map(({ updatedAtMs: _updatedAtMs, ...summary }) => summary);
  }

  static async delete(options: SessionDeleteOptions): Promise<boolean> {
    const sessionId = normalizeRequestedSessionId(options.sessionId);
    if (!sessionId || sessionId === "latest") throw new Error("a concrete session id is required");
    if (path.basename(sessionId) !== sessionId || sessionId.includes("/") || sessionId.includes("\\")) {
      throw new Error(`invalid session id: ${options.sessionId}`);
    }
    const root = locateSessionRoot(resolveSessionRoot(options), sessionId);
    if (!root) return false;
    const sessionDir = path.join(root, sessionId);
    checkSessionPaths(sessionDir);
    const stat = await fsp.stat(sessionDir).catch(() => undefined);
    if (!stat) return false;
    if (!stat.isDirectory()) throw new Error(`session path is not a directory: ${sessionDir}`);
    // maxRetries: a writer's background fsync can hold the transcript for a few milliseconds (EBUSY on Windows).
    transcriptWrites++;
    await fsp.rm(sessionDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    transcriptWrites++;
    forgetTranscriptSummary(path.join(sessionDir, "transcript.jsonl"));
    return true;
  }

  /**
   * Gives a session the user's own title, or with a blank title returns it to its automatic title. Stored beside
   * the session folders: the transcript, its update time and the list order stay as they were. Open stores of the
   * session pick the change up through applyCustomTitle. Returns the stored title (undefined when cleared).
   */
  static async rename(options: SessionRenameOptions): Promise<string | undefined> {
    const sessionId = normalizeRequestedSessionId(options.sessionId);
    if (!sessionId || sessionId === "latest") throw new Error("a concrete session id is required");
    if (path.basename(sessionId) !== sessionId || sessionId.includes("/") || sessionId.includes("\\")) {
      throw new Error(`invalid session id: ${options.sessionId}`);
    }
    if (options.title !== undefined && options.title !== null && typeof options.title !== "string") {
      throw Object.assign(new Error("title must be a string"), { code: "INVALID_TITLE" });
    }
    const title = normalizeSessionCustomTitle(options.title);
    if (title && sessionCustomTitleTooLong(title)) {
      throw Object.assign(new Error(`title is longer than ${SESSION_CUSTOM_TITLE_MAX_LENGTH} characters`), { code: "TITLE_TOO_LONG" });
    }
    // A title lives beside its session, in whichever storage root owns it (sessions/ or the sibling butlers/).
    const located = locateSessionRoot(resolveSessionRoot(options), sessionId);
    // A session opened but not written yet keeps its title beside the folders too; it lists only once written.
    const root = located ?? (options.unwrittenRoot && path.resolve(options.unwrittenRoot));
    if (!root) throw Object.assign(new Error(`session not found: ${sessionId}`), { code: "SESSION_NOT_FOUND" });
    await checkSessionPathsAsync(path.join(root, sessionId));
    transcriptWrites++;
    await writeSessionCustomTitle(root, sessionId, title, { unwritten: !located });
    transcriptWrites++;
    return title;
  }

  getInitialMessages(): Message[] {
    return this.resumedMessages.map(cloneMessage);
  }

  getDisplayEntries(): SessionDisplayEntry[] {
    if (!this.lazyDisplay) return this.displayEntries.map(cloneDisplayEntry);
    const entries: SessionDisplayEntry[] = [];
    const size = fs.existsSync(this.transcriptPath) ? fs.statSync(this.transcriptPath).size : 0;
    if (size) for (const line of reverseTranscriptLines(this.transcriptPath, size, this.displayStart)) {
      if (!line.text.trim()) continue;
      const entry = parseTranscriptEntry(line.text, this.transcriptPath, line.start);
      if (entry.agentId !== this.agentId) continue;
      const display = displayEntry(entry);
      if (display) entries.push(display);
    }
    return entries.reverse();
  }

  getDisplayCount(): number { return this.displayCount; }
  getDemoMode(): string | undefined { return this.demoMode; }
  getLastCompactOffset(): number { return this.lastCompactOffset; }

  /** Pages end at message boundaries. Tool result/use pairs are kept together across a page edge. */
  getDisplayPage(before?: number, limit = 100, maxBytes = 512 * 1024): SessionDisplayPage {
    checkSessionPaths(this.sessionDir);
    const preloaded = this.takeFirstPage(before, limit, maxBytes);
    if (preloaded) return preloaded;
    return readDisplayPage(this.transcriptPath, this.agentId, this.displayStart, before, limit, maxBytes);
  }

  /** Same page with async I/O: preferred by request handlers so other sessions keep running while it is read. */
  async getDisplayPageAsync(before?: number, limit = 100, maxBytes = 512 * 1024): Promise<SessionDisplayPage> {
    await checkSessionPathsAsync(this.sessionDir);
    const preloaded = this.takeFirstPage(before, limit, maxBytes);
    if (preloaded) return preloaded;
    return readDisplayPageAsync(this.transcriptPath, this.agentId, this.displayStart, before, limit, maxBytes);
  }

  private takeFirstPage(before: number | undefined, limit: number, maxBytes: number): SessionDisplayPage | undefined {
    const cached = this.firstPage;
    this.firstPage = undefined;
    if (!cached || before !== undefined || limit !== 100 || maxBytes !== 512 * 1024) return undefined;
    let size: number | undefined;
    try { size = fs.statSync(this.transcriptPath).size; } catch { return undefined; }
    return size === cached.size ? cached.page : undefined;
  }

  /** Newest displayed message matching `predicate`, scanning back from the end and stopping at the first match. */
  async findDisplayMessageAsync(predicate: (message: Message) => boolean): Promise<Message | undefined> {
    if (!this.lazyDisplay) {
      for (let index = this.displayEntries.length - 1; index >= 0; index--) {
        const entry = this.displayEntries[index]!;
        if (entry.type === "message" && predicate(entry.message)) return cloneMessage(entry.message);
      }
      return undefined;
    }
    await checkSessionPathsAsync(this.sessionDir);
    const size = (await fsp.stat(this.transcriptPath).catch(() => undefined))?.size ?? 0;
    if (size) for await (const line of reverseTranscriptLinesAsync(this.transcriptPath, size, this.displayStart)) {
      if (!line.text.includes("\"message\"")) continue;
      const entry = parseTranscriptEntry(line.text, this.transcriptPath, line.start);
      if (entry.agentId === this.agentId && entry.type === "message" && predicate(entry.message)) return entry.message;
    }
    return undefined;
  }

  /** Resolves once every append so far has been fsynced (appends themselves are visible to readers immediately). */
  async flushDurable(): Promise<void> {
    while (this.durableSync) await this.durableSync;
  }

  /** Separate transcript facts: never part of resumedMessages or the model context. */
  getExecutionState(): ExecutionState | undefined {
    return this.execution ? { ...this.execution } : undefined;
  }

  recordExecutionState(execution: ExecutionState): void {
    this.appendEntry({ type: "execution", sessionId: this.sessionId, agentId: this.agentId, execution });
    this.execution = { ...execution };
  }

  recordTiming(record: TimingRecord, runGeneration?: number): void {
    if (!isTimingRecord(record)) throw new Error("Invalid timing record");
    const timing = { ...record };
    this.appendEntry({ type: "timing", sessionId: this.sessionId, agentId: this.agentId, timing,
      ...(Number.isSafeInteger(runGeneration) && runGeneration! > 0 ? { runGeneration } : {}) });
    if (!this.lazyDisplay) this.timings.set(timing.id, timing);
  }

  getTimings(): TimingRecord[] {
    if (!this.lazyDisplay) return [...this.timings.values()].map(record => ({ ...record }));
    const records = new Map<string, TimingRecord>();
    const size = fs.existsSync(this.transcriptPath) ? fs.statSync(this.transcriptPath).size : 0;
    if (size) for (const line of reverseTranscriptLines(this.transcriptPath, size, this.displayStart)) {
      if (!line.text.trim()) continue;
      const entry = parseTranscriptEntry(line.text, this.transcriptPath, line.start);
      if (entry.agentId === this.agentId && entry.type === "timing" && !records.has(entry.timing.id)) records.set(entry.timing.id, restoredTiming(entry.timing));
    }
    return [...records.values()].reverse();
  }

  /** Same records as getTimings() for the latest run only. Runs are contiguous, so scan back to the previous run, never the whole archive. */
  getLatestRunTimings(): TimingRecord[] {
    let size = 0;
    try { size = fs.statSync(this.transcriptPath).size; } catch { /* No transcript yet. */ }
    const log = this.timingLog;
    if (!log || log.size !== size || log.displayStart !== this.displayStart) {
      // Not maintained here (first read, or another writer appended): scan back to the previous run once.
      this.timingLog = { size, displayStart: this.displayStart, records: size ? readLatestRunTimings(this.transcriptPath, this.agentId, this.displayStart, size, false) : [] };
    }
    return latestRunOf(this.timingLog!.records, true);
  }

  /** Keep the in-memory views in step with this writer's own append; drop them if anything else changed the file. */
  private advanceAfterAppend(entry: SessionTranscriptEntry, before: number, after: number, bytes: number): void {
    this.firstPage = undefined;
    const log = this.timingLog;
    if (!log) return;
    if (log.size !== before || after !== before + bytes) { this.timingLog = undefined; return; }
    log.size = after;
    if (entry.type === "reset") { log.displayStart = this.displayStart; log.records = []; return; }
    if (entry.type === "timing" && entry.agentId === this.agentId) {
      log.records.push({ ...entry.timing });
      // Earlier runs are never selected again once a later run exists; keep only the latest run's records.
      if (log.records.length > 2000) log.records = latestRunOf(log.records, false);
    }
  }

  recordMessage(message: Message, provenance?: { runGeneration?: number }): void {
    if (!shouldPersistMessage(message)) return;
    const stored = cloneMessage(message);
    // Only explicit run output receives provenance; legacy/initial context stays untagged.
    const generation = provenance?.runGeneration;
    const run = Number.isSafeInteger(generation) && generation! > 0 ? { runGeneration: generation } : {};
    this.appendEntry({ type: "message", sessionId: this.sessionId, agentId: this.agentId, message: stored, ...run });
    if (stored.metadata?.displayOnly !== true) this.resumedMessages.push(stored);
    this.displayCount++;
    if (typeof stored.metadata?.demoMode === "string") this.demoMode = stored.metadata.demoMode;
    if (!this.lazyDisplay) this.displayEntries.push({ type: "message", message: cloneMessage(stored) });
  }

  /** @deprecated Prefer recordCompactCheckpoint so replacement history is one durable entry. */
  recordCompactBoundary(): void {
    const createdAt = new Date().toISOString();
    this.appendEntry({ type: "compact", sessionId: this.sessionId, agentId: this.agentId, createdAt });
    this.resumedMessages.length = 0;
    this.contentReplacements.length = 0;
    this.lastCompaction = undefined;
    this.displayCount++;
    if (!this.lazyDisplay) this.displayEntries.push({ type: "compact", createdAt });
  }

  recordCompactCheckpoint(messages: readonly Message[], reason?: CompactionReason, report?: CompactionReport): void {
    const replacementMessages = messages.filter(shouldPersistMessage).map(cloneMessage);
    const previousWindowId = this.windowId;
    const windowId = randomUUID();
    const createdAt = new Date().toISOString();
    const nextWindowNumber = this.windowNumber + 1;
    const nextReport = report ? cloneCompactionReport(report) : undefined;
    this.appendEntry({
      type: "compact",
      sessionId: this.sessionId,
      agentId: this.agentId,
      createdAt,
      replacementMessages,
      reason,
      ...(nextReport ? { report: cloneCompactionReport(nextReport) } : {}),
      windowNumber: nextWindowNumber,
      firstWindowId: this.firstWindowId,
      previousWindowId,
      windowId,
    });
    this.windowNumber = nextWindowNumber;
    this.previousWindowId = previousWindowId;
    this.windowId = windowId;
    this.resumedMessages.length = 0;
    this.resumedMessages.push(...replacementMessages.map(cloneMessage));
    this.contentReplacements.length = 0;
    this.lastCompaction = nextReport;
    this.displayCount++;
    if (!this.lazyDisplay) this.displayEntries.push({
      type: "compact",
      createdAt,
      reason,
      ...(nextReport ? { report: cloneCompactionReport(nextReport) } : {}),
    });
  }

  recordTitle(title: string, kind: SessionTitleKind = "initial"): void {
    const normalized = normalizeTitle(title);
    if (!normalized || (normalized === this.title && kind === this.titleKind)) return;
    this.appendEntry({ type: "title", sessionId: this.sessionId, agentId: this.agentId, title: normalized, kind, createdAt: new Date().toISOString() });
    this.title = normalized;
    this.titleKind = kind;
    if (kind === "initial") this.hasInitialTitle = true;
    if (kind === "refinement") {
      this.hasInitialTitle = true;
      this.hasTitleRefinement = true;
    }
  }

  /** Automatic title (the one model naming writes); see getCustomTitle for the user's. */
  getTitle(): string | undefined {
    return this.title;
  }

  getCustomTitle(): string | undefined {
    return this.customTitle;
  }

  /** Adopts a rename stored by SessionStore.rename (no write). Returns whether the shown title data changed. */
  applyCustomTitle(title: string | undefined): boolean {
    const next = normalizeSessionCustomTitle(title);
    if (next === this.customTitle) return false;
    this.customTitle = next;
    return true;
  }

  getTitleState(): SessionTitleState {
    return {
      title: this.title,
      kind: this.titleKind,
      hasInitialTitle: this.hasInitialTitle,
      hasRefinement: this.hasTitleRefinement,
    };
  }

  getAppPrompt(): AppPromptValue | undefined {
    return this.appPrompt ? cloneAppPrompt(this.appPrompt) : undefined;
  }

  recordAppPrompt(appPrompt: AppPromptValue | null | undefined): void {
    const nextAppPrompt = appPrompt ? cloneAppPrompt(appPrompt) : undefined;
    this.appendEntry({
      type: "app-prompt",
      sessionId: this.sessionId,
      agentId: this.agentId,
      createdAt: new Date().toISOString(),
      ...(nextAppPrompt ? { appPrompt: nextAppPrompt } : {}),
    });
    this.appPrompt = nextAppPrompt;
  }

  getSessionPrompt(): SessionPromptState | undefined {
    return this.sessionPrompt ? { ...this.sessionPrompt } : undefined;
  }

  recordSessionPrompt(prompt: SessionPromptState): void {
    validateSessionPromptState(prompt);
    if (this.mode && prompt.content !== null && prompt.mode !== "append") throw new Error("Butler sessions only allow appended instructions.");
    if (!prompt.revision.trim()) throw new Error("session prompt revision is required");
    const stored = { ...prompt };
    this.appendEntry({ type: "session-prompt", sessionId: this.sessionId, agentId: this.agentId, createdAt: new Date().toISOString(), prompt: stored });
    this.sessionPrompt = stored;
  }

  getModelSelectionCleared(): boolean { return this.modelSelectionCleared; }
  recordModelSelectionCleared(cleared: boolean): void {
    if (this.modelSelectionCleared === cleared) return;
    this.appendEntry({ type: "model-selection-cleared", sessionId: this.sessionId, agentId: this.agentId, cleared });
    this.modelSelectionCleared = cleared;
  }

  getSessionModel(): SessionModelSelection | undefined {
    return this.sessionModel && jsonClone(this.sessionModel);
  }

  recordSessionModel(selection: SessionModelSelection): void {
    if (JSON.stringify(selection) === JSON.stringify(this.sessionModel)) return;
    const model = jsonClone(selection);
    this.appendEntry({ type: "session-model", sessionId: this.sessionId, agentId: this.agentId, createdAt: new Date().toISOString(), model });
    this.sessionModel = model;
  }

  getProviderEpoch(): ProviderEpoch | undefined {
    return this.providerEpoch && { ...this.providerEpoch };
  }

  recordProviderEpoch(epoch: ProviderEpoch): void {
    if (epoch.id === this.providerEpoch?.id && epoch.key === this.providerEpoch.key) return;
    this.providerEpoch = { ...epoch };
    this.appendEntry({ type: "provider-epoch", sessionId: this.sessionId, agentId: this.agentId, createdAt: new Date().toISOString(), epoch: { ...epoch } });
  }

  getFastMode(): boolean {
    return this.fastMode;
  }

  recordFastMode(enabled: boolean): void {
    const next = enabled === true;
    if (next === this.fastMode) return;
    this.appendEntry({
      type: "fast-mode",
      sessionId: this.sessionId,
      agentId: this.agentId,
      createdAt: new Date().toISOString(),
      enabled: next,
    });
    this.fastMode = next;
  }

  getContextWindowTokens(): number | undefined {
    return this.contextWindowTokens;
  }

  /** Whether the session's transcript exists (false while it was opened but nothing was written yet). */
  isWritten(): boolean {
    return this.transcriptWritten;
  }

  /** The workspace the session records (pending or written); undefined if none was ever recorded. */
  getWorkspace(): SessionWorkspaceRecord | undefined {
    const current = this.pendingWorkspace ?? this.recordedWorkspace;
    return current && { cwd: current.cwd, paths: [...current.paths] };
  }

  /**
   * Records the session's workspace. An unchanged workspace writes nothing. `defer` (opening a session) or a session
   * not written yet keeps it pending: it is written just before the session's next record, never on its own.
   */
  recordWorkspace(workspace: SessionWorkspaceRecord, options: { defer?: boolean } = {}): void {
    const next = normalizeWorkspaceRecord(workspace);
    if (!next) return;
    if (sameWorkspaceRecord(next, this.recordedWorkspace)) { this.pendingWorkspace = undefined; return; }
    this.pendingWorkspace = next;
    if (!options.defer && this.transcriptWritten) this.flushPendingWorkspace();
  }

  private flushPendingWorkspace(): void {
    const pending = this.pendingWorkspace;
    if (!pending) return;
    this.pendingWorkspace = undefined;
    this.appendEntry({ type: "workspace", sessionId: this.sessionId, agentId: this.agentId, createdAt: new Date().toISOString(), cwd: pending.cwd, paths: [...pending.paths] });
    this.recordedWorkspace = pending;
  }

  recordContextWindowTokens(tokens: number): void {
    if (!Number.isInteger(tokens) || tokens <= 0) throw new Error("context window tokens must be a positive integer");
    if (tokens === this.contextWindowTokens) return;
    this.appendEntry({
      type: "context-window",
      sessionId: this.sessionId,
      agentId: this.agentId,
      createdAt: new Date().toISOString(),
      tokens,
    });
    this.contextWindowTokens = tokens;
  }

  recordContentReplacements(replacements: readonly ContentReplacementRecord[]): void {
    if (replacements.length === 0) return;
    const storedReplacements = replacements.map((replacement) => ({ ...replacement }));
    this.appendEntry({
      type: "content-replacement",
      sessionId: this.sessionId,
      agentId: this.agentId,
      replacements: storedReplacements,
    });
    this.contentReplacements.push(...storedReplacements);
  }

  reset(): void {
    const firstWindowId = randomUUID();
    this.appendEntry({ type: "reset", sessionId: this.sessionId, agentId: this.agentId, createdAt: new Date().toISOString() });
    this.resumedMessages.length = 0;
    this.execution = undefined;
    this.displayEntries.length = 0;
    this.displayCount = 0; this.demoMode = undefined;
    this.timings.clear();
    this.contentReplacements.length = 0;
    this.title = undefined;
    this.titleKind = undefined;
    this.hasInitialTitle = false;
    this.hasTitleRefinement = false;
    this.lastCompaction = undefined;
    this.windowNumber = 1;
    this.firstWindowId = firstWindowId;
    this.previousWindowId = undefined;
    this.windowId = firstWindowId;
  }

  snapshot(): SessionStoreSnapshot {
    return {
      ...(this.mode ? { mode: this.mode } : {}),
      updatedAt: this.updatedAt,
      createdAt: this.createdAt,
      sessionId: this.sessionId,
      sessionDir: this.sessionDir,
      transcriptPath: this.transcriptPath,
      ...withSessionTitles(this.title, this.customTitle),
      titleKind: this.titleKind,
      hasInitialTitle: this.hasInitialTitle,
      hasTitleRefinement: this.hasTitleRefinement,
      resumedMessages: this.resumedMessages.length,
      contentReplacements: this.contentReplacements.length,
      fastMode: this.fastMode,
      ...(this.sessionPrompt ? { sessionPrompt: { ...this.sessionPrompt } } : {}),
      contextWindowTokens: this.contextWindowTokens,
      windowNumber: this.windowNumber,
      ...(this.lastCompaction ? { lastCompaction: cloneCompactionReport(this.lastCompaction) } : {}),
      firstWindowId: this.firstWindowId,
      previousWindowId: this.previousWindowId,
      windowId: this.windowId,
      ...(this.appPrompt ? { appPrompt: cloneAppPrompt(this.appPrompt) } : {}),
    };
  }

  /** Debounced cache, never a replacement for the fsynced transcript. */
  async flushResumeCache(): Promise<void> {
    if (!this.lazyDisplay || this.writeFailed || this.cacheInvalid) return;
    clearTimeout(this.cacheTimer); this.cacheTimer = undefined;
    const stat = fs.statSync(this.transcriptPath);
    if (transcriptStamp(stat) !== this.cacheSourceStamp) { this.cacheInvalid = true; return; }
    // Serialized once, synchronously: this is the snapshot (later appends cannot leak in) and the cache payload.
    const payload = JSON.stringify({
      messages: this.resumedMessages, displayEntries: [], replacements: this.contentReplacements,
      mode: this.mode, entries: 0, displayStart: this.displayStart, displayCount: this.displayCount, demoMode: this.demoMode,
      lastCompactOffset: this.lastCompactOffset, execution: this.execution,
      title: this.title, titleKind: this.titleKind, hasInitialTitle: this.hasInitialTitle, hasTitleRefinement: this.hasTitleRefinement,
      appPrompt: this.appPrompt, sessionPrompt: this.sessionPrompt, fastMode: this.fastMode,
      modelSelectionCleared: this.modelSelectionCleared, sessionModel: this.sessionModel, providerEpoch: this.providerEpoch, contextWindowTokens: this.contextWindowTokens,
      workspace: this.recordedWorkspace,
      lastCompaction: this.lastCompaction, windowNumber: this.windowNumber, firstWindowId: this.firstWindowId,
      previousWindowId: this.previousWindowId, windowId: this.windowId,
    });
    this.cacheWrite = this.cacheWrite.catch(() => undefined).then(() => writeResumeCacheText(this.transcriptPath, this.agentId, payload, stat));
    await this.cacheWrite;
  }

  private scheduleDurableSync(): void {
    this.durableDirty = true;
    if (this.durableSync) return;
    this.durableSync = (async () => {
      while (this.durableDirty) {
        this.durableDirty = false;
        let handle: fsp.FileHandle | undefined;
        try {
          handle = await fsp.open(this.transcriptPath, "r+");
          await handle.sync();
        } catch (error) {
          // A deleted session has nothing left to make durable; any other failure stops further writes.
          if (!isNodeError(error) || error.code !== "ENOENT") this.writeFailed = true;
        } finally {
          await handle?.close().catch(() => undefined);
        }
      }
    })().finally(() => { this.durableSync = undefined; });
  }

  /** Creates the folder of a session that was opened but never written; a butler's mode is its first record. */
  private materialize(): void {
    const pending = this.unwritten!;
    checkSessionPaths(this.sessionDir);
    // A butler is created, never converted: an id written by someone else meanwhile is not adopted. (Normal
    // stores of one id share its transcript, one record per agent, as before.)
    if (pending.mode && fs.existsSync(this.transcriptPath)) throw new Error("Session ID already exists.");
    fs.mkdirSync(this.sessionDir, { recursive: true });
    checkSessionPaths(this.sessionDir);
    this.unwritten = undefined;
    if (pending.mode) this.appendEntry({ type: "session-created", mode: pending.mode, sessionId: this.sessionId, agentId: this.agentId });
  }

  private appendEntry(entry: SessionTranscriptEntry): void {
    if (this.writeFailed) throw new Error("Session transcript writes disabled after write failure; reopen the session");
    if (this.unwritten) this.materialize();
    // A pending workspace goes in first (after a butler's creation record, which stays the first record).
    if (this.pendingWorkspace && entry.type !== "workspace" && entry.type !== "session-created") this.flushPendingWorkspace();
    const text = JSON.stringify(entry) + "\n";
    checkSessionPaths(this.sessionDir);
    // open() created the directory. A missing directory/transcript means the session was deleted:
    // late writers (title work of a switched-away engine, timers) must fail, never resurrect it.
    if (!fs.existsSync(this.sessionDir) || (this.cacheSourceStamp !== undefined && !fs.existsSync(this.transcriptPath))) {
      throw new Error("Session was deleted");
    }
    let descriptor: number | undefined;
    let writtenStat: fs.Stats | undefined;
    let beforeStat: fs.Stats | undefined;
    try {
      descriptor = fs.openSync(this.transcriptPath, "a");
      const stat = fs.fstatSync(descriptor);
      beforeStat = stat;
      if (!stat.isFile() || stat.nlink > 1) throw new Error("Unsafe session transcript");
      if (this.cacheSourceStamp ? transcriptStamp(stat) !== this.cacheSourceStamp : stat.size !== 0) this.cacheInvalid = true;
      transcriptWrites++;
    // The write stays synchronous (ordering, immediate visibility to readers, errors thrown to the caller);
      // fsync — milliseconds per append on the shared event loop — runs in the background (scheduleDurableSync).
      fs.writeFileSync(descriptor, text, "utf8");
      writtenStat = fs.fstatSync(descriptor);
      if (writtenStat.size !== stat.size + Buffer.byteLength(text)) this.cacheInvalid = true;
      this.cacheSourceStamp = transcriptStamp(writtenStat);
      this.updatedAt = new Date().toISOString();
      if (entry.type === "reset") { this.displayStart = stat.size + Buffer.byteLength(text); this.lastCompactOffset = -1; }
      if (entry.type === "compact") this.lastCompactOffset = stat.size;
      if (this.lazyDisplay) {
        clearTimeout(this.cacheTimer);
        this.cacheTimer = setTimeout(() => { void this.flushResumeCache().catch(() => undefined); }, 500);
        this.cacheTimer.unref();
      }
    } catch (error) {
      // Reopen to repair a partial tail; never turn it into a corrupt complete line.
      this.writeFailed = true;
      throw error;
    } finally {
      if (descriptor !== undefined) {
        try {
          fs.closeSync(descriptor);
          // Windows publishes last-write timestamps on close. Reject intervening appends/replacement.
          const closed = fs.statSync(this.transcriptPath);
          if (!writtenStat || closed.size !== writtenStat.size || closed.ino !== writtenStat.ino || (process.platform !== "win32" && closed.dev !== writtenStat.dev)) this.cacheInvalid = true;
          this.cacheSourceStamp = transcriptStamp(closed);
          if (beforeStat && writtenStat) recordUserArchiveAppend(this.transcriptPath, entry, beforeStat, closed, Buffer.byteLength(text));
          if (beforeStat && writtenStat) { this.advanceAfterAppend(entry, beforeStat.size, closed.size, Buffer.byteLength(text)); this.scheduleDurableSync(); }
        }
        catch (error) { this.writeFailed = true; throw error; }
      }
    }
    if (!this.transcriptWritten) {
      this.transcriptWritten = true;
      try { this.onMaterialize?.(); } catch { /* the host's bookkeeping never fails a write */ }
    }
  }
}

const inflightLists = new Map<string, { generation: number; promise: Promise<SessionSummary[]> }>();
/** Appends and deletions by this process; a list scan started before the latest one is not shared. */
let transcriptWrites = 0;

interface LoadedTranscript {
  mode?: SessionMode;
  sourceStamp?: string;
  displayStart: number;
  displayCount: number;
  demoMode?: string;
  lastCompactOffset: number;
  execution?: ExecutionState;
  timings: Map<string, TimingRecord>;
  messages: Message[];
  displayEntries: SessionDisplayEntry[];
  replacements: ContentReplacementRecord[];
  entries: number;
  title?: string;
  titleKind?: SessionTitleKind;
  hasInitialTitle: boolean;
  hasTitleRefinement: boolean;
  appPrompt?: AppPromptValue;
  sessionPrompt?: SessionPromptState;
  fastMode: boolean;
  modelSelectionCleared?: boolean;
  sessionModel?: SessionModelSelection;
  providerEpoch?: ProviderEpoch;
  contextWindowTokens?: number;
  workspace?: SessionWorkspaceRecord;
  lastCompaction?: CompactionReport;
  windowNumber: number;
  firstWindowId?: string;
  previousWindowId?: string;
  windowId?: string;
}

interface SessionSummaryWithUpdatedAtMs extends SessionSummary {
  updatedAt: string;
  updatedAtMs: number;
}

function isSessionSummaryWithUpdatedAtMs(summary: SessionSummaryWithUpdatedAtMs | undefined): summary is SessionSummaryWithUpdatedAtMs {
  return summary !== undefined;
}

async function findLatestSessionId(options: SessionStoreOptions): Promise<string | undefined> {
  const [latest] = await SessionStore.list({ cwd: options.cwd, rootDir: options.rootDir, agentId: options.agentId, limit: 1 });
  return latest?.sessionId;
}

interface LoadTranscriptOptions {
  lazyDisplay?: boolean;
  repairUnterminatedTail?: boolean;
}

async function loadTranscript(transcriptPath: string, agentId?: string, options: LoadTranscriptOptions = {}): Promise<LoadedTranscript> {
  const originalStat = await fsp.stat(transcriptPath).catch(() => undefined);
  if (options.lazyDisplay && agentId) {
    const cached = await readResumeCache<Omit<LoadedTranscript, "timings">>(transcriptPath, agentId);
    if (cached && Array.isArray(cached.messages) && Array.isArray(cached.replacements) && Number.isSafeInteger(cached.displayStart) && Number.isSafeInteger(cached.displayCount)) {
      return { ...cached, sourceStamp: originalStat && transcriptStamp(originalStat), displayEntries: [], timings: new Map() };
    }
  }
  const loaded = createEmptyLoadedTranscript();
  let lineNumber = 0;
  for await (const line of transcriptLines(transcriptPath)) {
    lineNumber++;
    if (!line.text.trim()) continue;
    let entry: SessionTranscriptEntry;
    try { entry = parseTranscriptEntry(line.text, transcriptPath, lineNumber); }
    catch (error) {
      // Repair only an incomplete last line, never silently discard a corrupt durable record.
      const handle = await fsp.open(transcriptPath, "r");
      let complete: boolean;
      try { const byte = Buffer.alloc(1); await handle.read(byte, 0, 1, line.end - 1); complete = byte[0] === 10; }
      finally { await handle.close(); }
      if (complete || !options.repairUnterminatedTail) throw error;
      await truncateAndSync(transcriptPath, line.start); break;
    }
    if (agentId && entry.agentId !== agentId) continue;
    loaded.entries += 1;
    if (entry.type === "session-created" && entry.mode === "butler") loaded.mode = entry.mode;
    if (entry.type === "reset") {
      loaded.displayStart = line.end; loaded.displayCount = 0; loaded.demoMode = undefined; loaded.lastCompactOffset = -1;
      loaded.execution = undefined;
      loaded.messages.length = 0;
      loaded.displayEntries.length = 0;
      loaded.timings.clear();
      loaded.replacements.length = 0;
      loaded.title = undefined;
      loaded.titleKind = undefined;
      loaded.hasInitialTitle = false;
      loaded.hasTitleRefinement = false;
      loaded.lastCompaction = undefined;
      loaded.windowNumber = 1;
      loaded.firstWindowId = undefined;
      loaded.previousWindowId = undefined;
      loaded.windowId = undefined;
    }
    if (entry.type === "compact") {
      loaded.displayCount++; loaded.lastCompactOffset = line.start;
      if (loaded.execution) delete loaded.execution.resumeCompaction;
      loaded.messages.length = 0;
      loaded.replacements.length = 0;
      if (entry.replacementMessages) loaded.messages.push(...entry.replacementMessages.map(cloneMessage));
      const boundaryReport = entry.replacementMessages
        ?.slice()
        .reverse()
        .find((message) => message.metadata?.compactBoundary === true)
        ?.metadata?.compactionReport as CompactionReport | undefined;
      loaded.lastCompaction = entry.report
        ? cloneCompactionReport(entry.report)
        : boundaryReport ? cloneCompactionReport(boundaryReport) : undefined;
      if (!options.lazyDisplay) loaded.displayEntries.push({
        type: "compact",
        createdAt: entry.createdAt,
        reason: entry.reason,
        ...(loaded.lastCompaction ? { report: cloneCompactionReport(loaded.lastCompaction) } : {}),
      });
      if (entry.windowNumber !== undefined) loaded.windowNumber = entry.windowNumber;
      if (entry.firstWindowId) loaded.firstWindowId = entry.firstWindowId;
      loaded.previousWindowId = entry.previousWindowId;
      if (entry.windowId) loaded.windowId = entry.windowId;
    }
    if (entry.type === "execution" && isExecutionState(entry.execution)) loaded.execution = { ...entry.execution };
    if (entry.type === "timing") {
      if (!isTimingRecord(entry.timing)) throw new Error("Invalid persisted timing record");
      if (!options.lazyDisplay) loaded.timings.set(entry.timing.id, { ...entry.timing });
    }
    if (entry.type === "message") {
      const message = entry.message;
      loaded.displayCount++;
      if (typeof message.metadata?.demoMode === "string") loaded.demoMode = message.metadata.demoMode;
      if (message.metadata?.displayOnly !== true) loaded.messages.push(message);
      if (!options.lazyDisplay) loaded.displayEntries.push({ type: "message", message });
    }
    if (entry.type === "content-replacement") loaded.replacements.push(...entry.replacements);
    if (entry.type === "title") {
      const normalizedTitle = normalizeTitle(entry.title);
      if (normalizedTitle) {
        const kind = entry.kind ?? "initial";
        loaded.title = normalizedTitle;
        loaded.titleKind = kind;
        if (kind === "initial") loaded.hasInitialTitle = true;
        if (kind === "refinement") {
          loaded.hasInitialTitle = true;
          loaded.hasTitleRefinement = true;
        }
      }
    }
    if (entry.type === "app-prompt") loaded.appPrompt = entry.appPrompt ? cloneAppPrompt(entry.appPrompt) : undefined;
    if (entry.type === "session-prompt") {
      const prompt = entry.prompt;
      if (!prompt || typeof prompt.revision !== "string" || !prompt.revision.trim() || (prompt.content !== null && typeof prompt.content !== "string")) {
        throw new Error("invalid persisted session prompt");
      }
      validateSessionPromptState(prompt);
      loaded.sessionPrompt = { ...prompt };
    }
    if (entry.type === "fast-mode") loaded.fastMode = entry.enabled === true;
    if (entry.type === "model-selection-cleared") loaded.modelSelectionCleared = entry.cleared === true;
    if (entry.type === "session-model" && typeof entry.model?.model === "string" && entry.model.model.trim()) loaded.sessionModel = { ...entry.model };
    if (entry.type === "provider-epoch" && typeof entry.epoch?.id === "string" && typeof entry.epoch.key === "string") loaded.providerEpoch = { id: entry.epoch.id, key: entry.epoch.key };
    if (entry.type === "context-window" && Number.isInteger(entry.tokens) && entry.tokens > 0) loaded.contextWindowTokens = entry.tokens;
    // A reset clears the conversation, not where the session works.
    if (entry.type === "workspace") loaded.workspace = normalizeWorkspaceRecord(entry) ?? loaded.workspace;
  }
  // Normalize an otherwise valid unterminated final record before future append.
  const endStat = await fsp.stat(transcriptPath).catch(() => undefined);
  if (endStat?.size && options.repairUnterminatedTail) {
    const handle = await fsp.open(transcriptPath, "r"); const byte = Buffer.alloc(1);
    try { await handle.read(byte, 0, 1, endStat.size - 1); } finally { await handle.close(); }
    if (byte[0] !== 10) await appendAndSync(transcriptPath, "\n");
  }
  if (options.lazyDisplay && agentId) {
    const { timings: _timings, ...state } = loaded;
    await writeResumeCache(transcriptPath, agentId, state, originalStat);
  }
  loaded.sourceStamp = originalStat && transcriptStamp(originalStat);
  return loaded;
}

/**
 * Pages end at message boundaries. Tool result/use pairs are kept together across a page edge.
 * One collector serves the sync and async readers, so both return identical pages.
 */
function displayPageCollector(transcriptPath: string, agentId: string, displayStart: number, size: number, before: number | undefined, limit: number, maxBytes: number) {
  let cursor = before ?? size;
  if (!Number.isSafeInteger(cursor) || cursor < displayStart || cursor > size) throw new Error("Invalid history cursor");
  const entries: SessionDisplayEntry[] = [], offsets: number[] = [], timings = new Map<string, TimingRecord>();
  const pendingTools = new Set<string>();
  let bytes = 0, scanned = 0;
  return {
    get cursor() { return cursor; },
    /** Returns true when the page is complete. */
    take(line: TranscriptLine): boolean {
      cursor = line.start; scanned += line.end - line.start;
      if (!line.text.trim()) return false;
      const entry = parseTranscriptEntry(line.text, transcriptPath, line.start);
      if (entry.agentId !== agentId) return false;
      if (entry.type === "timing" && isTimingRecord(entry.timing) && !timings.has(entry.timing.id)) timings.set(entry.timing.id, restoredTiming(entry.timing));
      const display = displayEntry(entry);
      if (display) {
        entries.push(display); offsets.push(line.start); bytes += line.end - line.start;
        if (entry.type === "message") for (const block of entry.message.blocks) {
          if (block.type === "tool_result") pendingTools.add(block.toolUseId);
          if (block.type === "tool_use") pendingTools.delete(block.id);
        }
      }
      return ((entries.length >= limit || bytes >= maxBytes) && !pendingTools.size) || (scanned >= 4 * 1024 * 1024 && !pendingTools.size);
    },
    finish(epoch: string): SessionDisplayPage {
      return { entries: entries.reverse(), offsets: offsets.reverse(), timings: [...timings.values()], before: cursor, hasMore: cursor > displayStart, epoch };
    },
  };
}

// On filesystems without birth time Node may report ctime, which changes on every append.
// File identity and the last reset boundary stay stable as the transcript grows.
const pageEpoch = (stat: fs.Stats | undefined, displayStart: number) => `${stat?.dev ?? 0}:${stat?.ino ?? 0}:${displayStart}`;

function readDisplayPage(transcriptPath: string, agentId: string, displayStart: number, before?: number, limit = 100, maxBytes = 512 * 1024): SessionDisplayPage {
  const stat = fs.existsSync(transcriptPath) ? fs.statSync(transcriptPath) : undefined;
  const size = stat?.size ?? 0;
  const page = displayPageCollector(transcriptPath, agentId, displayStart, size, before, limit, maxBytes);
  if (size) for (const line of reverseTranscriptLines(transcriptPath, page.cursor, displayStart)) if (page.take(line)) break;
  return page.finish(pageEpoch(stat, displayStart));
}

async function readDisplayPageAsync(transcriptPath: string, agentId: string, displayStart: number, before?: number, limit = 100, maxBytes = 512 * 1024): Promise<SessionDisplayPage> {
  const stat = await fsp.stat(transcriptPath).catch(() => undefined);
  const size = stat?.size ?? 0;
  const page = displayPageCollector(transcriptPath, agentId, displayStart, size, before, limit, maxBytes);
  if (size) for await (const line of reverseTranscriptLinesAsync(transcriptPath, page.cursor, displayStart)) if (page.take(line)) break;
  return page.finish(pageEpoch(stat, displayStart));
}

/** Runs are contiguous, so scan back to the previous run, never the whole archive. */
function latestRunCollector(transcriptPath: string, agentId: string, restore: boolean) {
  const records = new Map<string, TimingRecord>();
  let runId: string | undefined;
  return {
    /** Returns true at the boundary of the previous run. */
    take(line: TranscriptLine): boolean {
      if (!line.text.includes("\"timing\"")) return false;
      const entry = parseTranscriptEntry(line.text, transcriptPath, line.start);
      if (entry.agentId !== agentId || entry.type !== "timing") return false;
      return takeLatestRunTiming(records, entry.timing, runId, (id) => { runId = id; }, restore);
    },
    finish(): TimingRecord[] { return [...records.values()].filter(record => record.runId === runId).reverse(); },
  };
}

function takeLatestRunTiming(records: Map<string, TimingRecord>, timing: TimingRecord, runId: string | undefined, setRunId: (id: string) => void, restore: boolean): boolean {
  if (runId !== undefined && timing.runId !== runId) return true;
  if (runId === undefined && timing.kind === "query") setRunId(timing.runId);
  if (!records.has(timing.id)) records.set(timing.id, restore ? restoredTiming(timing) : { ...timing });
  return false;
}

/** The latest-run selection over in-memory records in file order (oldest first): same rule as the file scan. */
function latestRunOf(log: readonly TimingRecord[], restore: boolean): TimingRecord[] {
  const records = new Map<string, TimingRecord>();
  let runId: string | undefined;
  for (let index = log.length - 1; index >= 0; index--) {
    if (takeLatestRunTiming(records, log[index]!, runId, (id) => { runId = id; }, restore)) break;
  }
  return [...records.values()].filter(record => record.runId === runId).reverse();
}

function readLatestRunTimings(transcriptPath: string, agentId: string, displayStart: number, size: number, restore = true): TimingRecord[] {
  const run = latestRunCollector(transcriptPath, agentId, restore);
  for (const line of reverseTranscriptLines(transcriptPath, size, displayStart)) if (run.take(line)) break;
  return run.finish();
}

async function readLatestRunTimingsAsync(transcriptPath: string, agentId: string, displayStart: number, size: number, restore = true): Promise<TimingRecord[]> {
  const run = latestRunCollector(transcriptPath, agentId, restore);
  for await (const line of reverseTranscriptLinesAsync(transcriptPath, size, displayStart)) if (run.take(line)) break;
  return run.finish();
}

/**
 * Read-only display view of a session transcript (e.g. a subagent's child session) for observers.
 * Never opens a writer, repairs tails or writes caches; the owning SessionStore stays the only writer.
 */
export class SessionTranscriptView {
  readonly transcriptPath: string;
  private lastCompact?: { size: number; offset: number };
  constructor(readonly sessionDir: string, private readonly agentId: string) {
    this.transcriptPath = path.join(sessionDir, "transcript.jsonl");
  }
  getDisplayPage(before?: number, limit = 100, maxBytes = 512 * 1024): SessionDisplayPage {
    checkSessionPaths(this.sessionDir);
    return readDisplayPage(this.transcriptPath, this.agentId, 0, before, limit, maxBytes);
  }
  getDisplayEntries(): SessionDisplayEntry[] {
    const entries: SessionDisplayEntry[] = [];
    for (let page = this.getDisplayPage(); ; page = this.getDisplayPage(page.before)) {
      entries.unshift(...page.entries);
      if (!page.hasMore) return entries;
    }
  }
  async getDisplayPageAsync(before?: number, limit = 100, maxBytes = 512 * 1024): Promise<SessionDisplayPage> {
    await checkSessionPathsAsync(this.sessionDir);
    return readDisplayPageAsync(this.transcriptPath, this.agentId, 0, before, limit, maxBytes);
  }
  /** Messages after the last compaction (the agent's current context), read back only to that point. */
  async messagesSinceLastCompactAsync(): Promise<Message[]> {
    await checkSessionPathsAsync(this.sessionDir);
    const size = (await fsp.stat(this.transcriptPath).catch(() => undefined))?.size ?? 0;
    const messages: Message[] = [];
    if (size) for await (const line of reverseTranscriptLinesAsync(this.transcriptPath, size, 0)) {
      if (!line.text.trim()) continue;
      const entry = parseTranscriptEntry(line.text, this.transcriptPath, line.start);
      if (entry.agentId !== this.agentId) continue;
      if (entry.type === "compact") break;
      if (entry.type === "message") messages.push(entry.message);
    }
    return messages.reverse();
  }
  /** Fills the same size-keyed memo as getLastCompactOffset(), so later synchronous calls do not rescan. */
  async getLastCompactOffsetAsync(): Promise<number> {
    const size = (await fsp.stat(this.transcriptPath).catch(() => undefined))?.size ?? 0;
    if (this.lastCompact?.size !== size) {
      let offset = -1;
      if (size) for await (const line of reverseTranscriptLinesAsync(this.transcriptPath, size, 0)) {
        if (!line.text.includes("\"compact\"")) continue;
        const entry = parseTranscriptEntry(line.text, this.transcriptPath, line.start);
        if (entry.agentId === this.agentId && entry.type === "compact") { offset = line.start; break; }
      }
      this.lastCompact = { size, offset };
    }
    return this.lastCompact.offset;
  }
  /** Newest displayed message matching `predicate`, scanning back from the end and stopping at the first match. */
  async findDisplayMessageAsync(predicate: (message: Message) => boolean): Promise<Message | undefined> {
    await checkSessionPathsAsync(this.sessionDir);
    const size = (await fsp.stat(this.transcriptPath).catch(() => undefined))?.size ?? 0;
    if (size) for await (const line of reverseTranscriptLinesAsync(this.transcriptPath, size, 0)) {
      if (!line.text.includes("\"message\"")) continue;
      const entry = parseTranscriptEntry(line.text, this.transcriptPath, line.start);
      if (entry.agentId === this.agentId && entry.type === "message" && predicate(entry.message)) return entry.message;
    }
    return undefined;
  }
  async getLatestRunTimingsAsync(running = false): Promise<TimingRecord[]> {
    const size = (await fsp.stat(this.transcriptPath).catch(() => undefined))?.size ?? 0;
    return size ? readLatestRunTimingsAsync(this.transcriptPath, this.agentId, 0, size, !running) : [];
  }
  /** Interrupted runs are restored only when the owner is not running (a live run's records stay live). */
  getLatestRunTimings(running = false): TimingRecord[] {
    const size = fs.existsSync(this.transcriptPath) ? fs.statSync(this.transcriptPath).size : 0;
    return size ? readLatestRunTimings(this.transcriptPath, this.agentId, 0, size, !running) : [];
  }
  getLastCompactOffset(): number {
    const size = fs.existsSync(this.transcriptPath) ? fs.statSync(this.transcriptPath).size : 0;
    if (this.lastCompact?.size !== size) {
      let offset = -1;
      if (size) for (const line of reverseTranscriptLines(this.transcriptPath, size, 0)) {
        if (!line.text.includes("\"compact\"")) continue;
        const entry = parseTranscriptEntry(line.text, this.transcriptPath, line.start);
        if (entry.agentId === this.agentId && entry.type === "compact") { offset = line.start; break; }
      }
      this.lastCompact = { size, offset };
    }
    return this.lastCompact.offset;
  }
}

function displayEntry(entry: SessionTranscriptEntry): SessionDisplayEntry | undefined {
  if (entry.type === "message") return { type: "message", message: entry.message };
  if (entry.type !== "compact") return;
  const boundary = entry.replacementMessages?.slice().reverse().find(m => m.metadata?.compactBoundary === true);
  const report = entry.report ?? boundary?.metadata?.compactionReport as CompactionReport | undefined;
  return { type: "compact", createdAt: entry.createdAt, reason: entry.reason, ...(report ? { report: cloneCompactionReport(report) } : {}) };
}

function parseTranscriptEntry(line: string, transcriptPath: string, lineNumber: number): SessionTranscriptEntry {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (error) {
    throw new Error(`Malformed session transcript at ${transcriptPath}:${lineNumber}`, { cause: error });
  }
  if (!value || typeof value !== "object" || typeof (value as { type?: unknown }).type !== "string" || typeof (value as { agentId?: unknown }).agentId !== "string") {
    throw new Error(`Invalid session transcript entry at ${transcriptPath}:${lineNumber}`);
  }
  return value as SessionTranscriptEntry;
}

async function appendAndSync(filePath: string, text: string): Promise<void> {
  const handle = await fsp.open(filePath, "a");
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function truncateAndSync(filePath: string, length: number): Promise<void> {
  const handle = await fsp.open(filePath, "r+");
  try {
    await handle.truncate(length);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

function createEmptyLoadedTranscript(): LoadedTranscript {
  return {
    displayStart: 0, displayCount: 0, lastCompactOffset: -1,
    messages: [],
    timings: new Map(),
    displayEntries: [],
    replacements: [],
    entries: 0,
    hasInitialTitle: false,
    hasTitleRefinement: false,
    fastMode: false,
    windowNumber: 1,
  };
}

/** Trusted root pair used by storage, journals, scoped titles/flags and per-user routers. */
export function sessionRoots(normalRoot: string) {
  const normal = path.resolve(normalRoot);
  return { normal, butler: path.basename(normal).toLowerCase() === "sessions" ? path.join(path.dirname(normal), "butlers") : normal + "-butlers" };
}
/** An ID can have only one physical owner. Never follow directory symlinks while probing. */
export function locateSessionRoot(normalRoot: string, id: string): string | undefined {
  if (normalizeRequestedSessionId(id) !== id) throw new Error("Invalid session ID.");
  const owners = Object.values(sessionRoots(normalRoot)).filter(root => {
    const dir = path.join(root, id); checkSessionDirectory(root); checkSessionDirectory(dir);
    return fs.existsSync(dir);
  });
  if (owners.length > 1) throw new Error("Conflicting session ID in both storage roots.");
  return owners[0];
}
export function resolveSessionRoot(options: Pick<SessionStoreOptions, "cwd" | "rootDir">): string {
  if (options.rootDir) return path.resolve(options.rootDir);
  return path.join(getNeoctlHome(), "sessions");
}

function createSessionId(): string {
  return `${new Date().toISOString().replace(/[:.]/g, "-")}-${os.hostname()}-${Math.random().toString(36).slice(2, 8)}`;
}

function cloneMessage(message: Message): Message {
  return jsonClone(message);
}

function cloneCompactionReport(report: CompactionReport): CompactionReport {
  return { ...report };
}

function cloneDisplayEntry(entry: SessionDisplayEntry): SessionDisplayEntry {
  if (entry.type === "message") return { type: "message", message: cloneMessage(entry.message) };
  return {
    type: "compact",
    createdAt: entry.createdAt,
    reason: entry.reason,
    ...(entry.report ? { report: cloneCompactionReport(entry.report) } : {}),
  };
}

function shouldPersistMessage(message: Message): boolean {
  if (message.role === "progress") return false;
  if (message.metadata?.systemInit === true) return false;
  return true;
}

/** The user's title wins over the automatic one; the automatic one stays available for restoring it. */
function withSessionTitles(autoTitle: string | undefined, customTitle: string | undefined): Pick<SessionSummary, "title" | "customTitle" | "autoTitle"> {
  if (!customTitle) return { title: autoTitle };
  return { title: customTitle, customTitle, ...(autoTitle ? { autoTitle } : {}) };
}

// Stored titles written before cleaning existed are cleaned as they load.
function normalizeTitle(title: string | undefined): string | undefined {
  return cleanSessionTitle(title);
}

export function normalizeRequestedSessionId(sessionId: string | undefined): string | undefined {
  const normalized = sessionId?.trim();
  if (!normalized) return undefined;
  if (normalized === "." || normalized === ".." || /[\\/:*?"<>|\x00-\x1f]/u.test(normalized)
      || /[. ]$/u.test(normalized) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(normalized)) {
    throw new Error("invalid session id: " + sessionId);
  }
  return normalized;
}

function normalizeWorkspaceRecord(value: unknown): SessionWorkspaceRecord | undefined {
  const record = value as Partial<SessionWorkspaceRecord> | undefined;
  if (!record || typeof record.cwd !== "string" || !record.cwd.trim()) return undefined;
  const paths = Array.isArray(record.paths) ? record.paths.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [record.cwd];
  return { cwd: record.cwd, paths };
}

function sameWorkspaceRecord(left: SessionWorkspaceRecord, right: SessionWorkspaceRecord | undefined): boolean {
  return !!right && left.cwd === right.cwd && left.paths.length === right.paths.length && left.paths.every((item, index) => item === right.paths[index]);
}

function cloneAppPrompt(appPrompt: AppPromptValue): AppPromptValue {
  return { ...appPrompt };
}

/** Caller-selected roots remain supported; check root/session boundaries, not ancestor aliases. */
function checkSessionPaths(sessionDir: string): void {
  checkSessionDirectory(path.dirname(sessionDir));
  checkSessionDirectory(sessionDir);
  try {
    const stat = fs.lstatSync(path.join(sessionDir, "transcript.jsonl"));
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) throw new Error("Unsafe session transcript");
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") throw error;
  }
}

async function checkSessionPathsAsync(sessionDir: string): Promise<void> {
  for (const directory of [path.dirname(sessionDir), sessionDir]) {
    const stat = await fsp.lstat(directory).catch((error: unknown) => { if (isNodeError(error) && error.code === "ENOENT") return undefined; throw error; });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error("Unsafe session directory");
  }
  const transcript = await fsp.lstat(path.join(sessionDir, "transcript.jsonl")).catch((error: unknown) => { if (isNodeError(error) && error.code === "ENOENT") return undefined; throw error; });
  if (transcript && (!transcript.isFile() || transcript.isSymbolicLink() || transcript.nlink > 1)) throw new Error("Unsafe session transcript");
}

function checkSessionDirectory(directory: string): void {
  try {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe session directory");
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") throw error;
  }
}
