import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { INTERRUPTED_TASK_ERROR, loadTasks, loadTasksAsync, persistTask, type LoadedTasks, type TaskLoadSummary, type RecoverableTask } from "./task-persistence.js";
import { createParentAgentMessage, userDisplayText, type Message } from "../types/messages.js";
import { advanceParentCursor, formatProgressDelta, progressDelta, type ProgressMilestone } from "../agents/progress-journal.js";
import { agentRunDurationMs, writeLocalAgentTaskOutput, type AgentMessageReceipt, type AgentToolResult, type LocalAgentTask, type LocalAgentTaskStatus } from "../agents/local-agent-task.js";

export class TaskStore {
  private readonly tasks = new Map<string, LocalAgentTask>();
  private readonly agentNames = new Map<string, string>();
  private readonly waiters = new Set<() => void>();
  private readonly subscribers = new Set<() => void>();

  private sessionDir?: string;
  private readonly loadedSessions = new Set<string>();
  /** Loaded by preloadSession and not yet reported: the next bindSession of that session returns it. */
  private readonly preloadedSummaries = new Map<string, TaskLoadSummary>();
  private readonly preloading = new Map<string, Promise<void>>();

  /** Activate a view; background tasks in other sessions retain their lifecycle. */
  bindSession(sessionDir?: string): TaskLoadSummary {
    this.sessionDir = sessionDir ? resolve(sessionDir) : undefined;
    let summary: TaskLoadSummary = { loaded: 0, interrupted: 0, errors: [] };
    if (this.sessionDir && !this.loadedSessions.has(this.sessionDir)) {
      summary = this.register(this.sessionDir, loadTasks(this.sessionDir));
    } else if (this.sessionDir && this.preloadedSummaries.has(this.sessionDir)) {
      summary = this.preloadedSummaries.get(this.sessionDir)!;
      this.preloadedSummaries.delete(this.sessionDir);
    }
    this.notify();
    return summary;
  }

  /**
   * Reads a session's task records off the event loop ahead of bindSession, which then finds them loaded:
   * a session with many agents opens without blocking every other session on their files.
   */
  preloadSession(sessionDir?: string): Promise<void> {
    if (!sessionDir) return Promise.resolve();
    const dir = resolve(sessionDir);
    if (this.loadedSessions.has(dir)) return Promise.resolve();
    let pending = this.preloading.get(dir);
    if (!pending) {
      pending = loadTasksAsync(dir).then((loaded) => {
        // A synchronous bindSession may have loaded it meanwhile; never register twice.
        if (!this.loadedSessions.has(dir)) this.preloadedSummaries.set(dir, this.register(dir, loaded));
      }, () => undefined).finally(() => this.preloading.delete(dir));
      this.preloading.set(dir, pending);
    }
    return pending;
  }

  private register(sessionDir: string, loaded: LoadedTasks): TaskLoadSummary {
    const summary: TaskLoadSummary = { ...loaded.summary, errors: [...loaded.summary.errors] };
    for (const task of loaded.tasks) {
      if (this.tasks.has(task.id)) {
        summary.loaded--; summary.errors.push("Skipped conflicting task identifier");
        continue;
      }
      this.tasks.set(task.id, task);
      // Only recovered changes are written back; unchanged records already match the disk.
      if (loaded.changed.has(task)) try { persistTask(task); } catch { summary.errors.push("Unable to persist recovered task state"); }
    }
    this.loadedSessions.add(sessionDir);
    this.activeOwners = undefined;
    return summary;
  }

  loadSession(sessionDir: string): TaskLoadSummary { return this.bindSession(sessionDir); }
  get activeSessionDir(): string | undefined { return this.sessionDir; }
  getActive(id: string): LocalAgentTask | undefined {
    const task = this.get(id);
    return task && this.isActive(task) ? task : undefined;
  }
  private isActive(task: LocalAgentTask): boolean { return task.ownerSessionDir === this.sessionDir; }

  private readonly persistenceTimers = new Map<string, NodeJS.Timeout>();

  activateSession(sessionDir?: string): TaskLoadSummary { return this.bindSession(sessionDir); }
  getInSession(id: string, sessionDir?: string): LocalAgentTask | undefined {
    const task = this.get(id);
    return task?.ownerSessionDir === (sessionDir ? resolve(sessionDir) : undefined) ? task : undefined;
  }
  private readonly explicitlyOwnedTasks = new WeakSet<LocalAgentTask>();
  attachTask(task: LocalAgentTask, sessionDir?: string): void {
    this.explicitlyOwnedTasks.add(task);
    task.ownerSessionDir = sessionDir ? resolve(sessionDir) : undefined;
    this.upsert(task);
  }
  /** Progress only: coalesce token deltas; message and lifecycle methods remain durable. */
  updateProgress(task: LocalAgentTask): void { this.upsert(task, { persist: false }); }
  flush(): void {
    for (const [id, timer] of this.persistenceTimers) {
      clearTimeout(timer);
      const task = this.get(id);
      if (task) persistTask(task);
      this.persistenceTimers.delete(id);
    }
  }

  upsert(task: LocalAgentTask, options: { persist?: boolean } = {}): void {
    // Callers mutate the task before upserting; invalidate first so a failed write cannot leave the index stale.
    this.activeOwners = undefined;
    const existing = this.tasks.get(task.id);
    if (existing && existing !== task && existing.ownerSessionDir !== task.ownerSessionDir) throw new Error("Conflicting task owner");
    if (!existing && task.ownerSessionDir === undefined && !this.explicitlyOwnedTasks.has(task)) task.ownerSessionDir = this.sessionDir;
    if (task.ownerSessionDir) task.ownerSessionDir = resolve(task.ownerSessionDir);
    if ([...this.tasks.values()].some((other) => other.id !== task.id && other.ownerSessionDir === task.ownerSessionDir && other.agentId === task.agentId)) throw new Error("Conflicting agent identifier");
    task.updatedAt = new Date().toISOString();
    if (options.persist === false && existing && task.ownerSessionDir) {
      if (!this.persistenceTimers.has(task.id)) {
        const timer = setTimeout(() => {
          this.persistenceTimers.delete(task.id);
          const current = this.get(task.id);
          try { if (current) persistTask(current, { durable: false }); }
          catch { /* Progress is best effort; the next durable boundary retries. */ }
        }, 500);
        timer.unref();
        this.persistenceTimers.set(task.id, timer);
      }
    } else {
      const timer = this.persistenceTimers.get(task.id);
      if (timer) clearTimeout(timer);
      this.persistenceTimers.delete(task.id);
      persistTask(task);
    }
    this.tasks.set(task.id, task);
    this.notify();
  }

  get(id: string): LocalAgentTask | undefined {
    return this.tasks.get(id);
  }

  getByAgentId(agentId: string): LocalAgentTask | undefined {
    return this.list().find((task) => task.agentId === agentId);
  }

  list(): LocalAgentTask[] { return this.listInSession(this.sessionDir); }

  recoverableInterruptedTasks(sessionDir?: string): LocalAgentTask[] {
    return this.listInSession(sessionDir ?? this.sessionDir).filter((task) => !task.notified && isRecoverableInterruptedTask(task));
  }

  /** Explicit query scope; undefined means unowned, never the foreground view. */
  listInSession(sessionDir?: string): LocalAgentTask[] {
    const owner = sessionDir ? resolve(sessionDir) : undefined;
    return [...this.tasks.values()].filter((task) => task.ownerSessionDir === owner).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  activeCount(): number {
    return this.list().filter((task) => !this.isTerminal(task)).length;
  }

  /** Owner sessions with an unfinished task; rebuilt only after a change, so frequent status reads stay O(1). */
  private activeOwners?: Set<string | undefined>;
  hasActiveTasks(sessionDir?: string): boolean {
    this.activeOwners ??= new Set([...this.tasks.values()].filter((task) => !this.isTerminal(task)).map((task) => task.ownerSessionDir));
    return this.activeOwners.has(sessionDir ? resolve(sessionDir) : undefined);
  }

  subscribe(listener: () => void): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  registerName(name: string, agentId: string): void {
    this.agentNames.set(`${this.sessionDir ?? ""}\0${name}`, agentId);
    const task = this.getByAgentId(agentId);
    if (task) { task.names = [...new Set([...(task.names ?? []), name])]; this.upsert(task); }
  }

  resolveAgentName(nameOrId: string): string | undefined {
    return this.list().find((task) => task.names?.includes(nameOrId))?.agentId ?? this.agentNames.get(`${this.sessionDir ?? ""}\0${nameOrId}`) ?? (this.getByAgentId(nameOrId) ? nameOrId : undefined);
  }

  appendMessage(taskId: string, message: Message): void {
    const task = this.require(taskId);
    task.messages.push(message);
    this.upsert(task);
  }

  queueMessage(agentNameOrId: string, text: string): { ok: true; task: LocalAgentTask; receipt: AgentMessageReceipt } | { ok: false; error: string } {
    return this.queueMessageInSession(agentNameOrId, text, this.sessionDir);
  }

  queueMessageInSession(agentNameOrId: string, text: string, sessionDir?: string): { ok: true; task: LocalAgentTask; receipt: AgentMessageReceipt } | { ok: false; error: string } {
    const owner = sessionDir ? resolve(sessionDir) : undefined;
    // Only this session's tasks are candidates: another session's task/agent ids and names are unknown here.
    const tasks = this.listInSession(owner).filter(task => task.type === "agent");
    // Exact identifiers first (task_id, then agent_id), then the alias/name; an alias never shadows an id.
    const byName = () => {
      const named = tasks.find((task) => task.names?.includes(agentNameOrId))?.agentId ?? this.agentNames.get(`${owner ?? ""}\0${agentNameOrId}`);
      return named ? tasks.find((task) => task.agentId === named) : undefined;
    };
    const task = tasks.find((candidate) => candidate.taskId === agentNameOrId)
      ?? tasks.find((candidate) => candidate.agentId === agentNameOrId)
      ?? byName();
    if (!task) return { ok: false, error: `Unknown agent or task: ${agentNameOrId}` };
    if (task.pendingMessages.length >= 256) return { ok: false, error: "Agent inbox is full (256 pending messages); retry after delivery or resume" };
    if (text.length > 16 * 1024) return { ok: false, error: "Agent message exceeds 16384 characters; split it into smaller messages" };
    const message = createParentAgentMessage(text, "message");
    const receipt: AgentMessageReceipt = { id: randomUUID(), messageId: message.id, status: "queued", queuedAt: new Date().toISOString(), runGeneration: task.runGeneration };
    task.pendingMessages.push(message);
    (task.messageReceipts ??= []).push(receipt);
    try { this.upsert(task); }
    catch {
      task.pendingMessages = task.pendingMessages.filter((entry) => entry.id !== message.id);
      task.messageReceipts = task.messageReceipts?.filter((entry) => entry.id !== receipt.id);
      return { ok: false, error: "Unable to persist queued agent message" };
    }
    return { ok: true, task, receipt };
  }

  drainPendingMessages(taskId: string): Message[] {
    const task = this.get(taskId);
    if (!task || task.pendingMessages.length === 0) return [];
    const drained = task.pendingMessages.splice(0);
    try { this.upsert(task); }
    catch { task.pendingMessages = drained; throw new Error("Unable to persist inbox drain"); }
    return drained;
  }

  /** Synchronous handoff at the next model-request boundary, never during tool execution. */
  deliverPendingMessages(taskId: string, runGeneration: number): Message[] {
    const task = this.get(taskId);
    if (!task || task.runGeneration !== runGeneration || task.status !== "running" || task.abortController?.signal.aborted) return [];
    let count = 0;
    let characters = 0;
    for (const message of task.pendingMessages) {
      // Budget what the parent wrote; the fixed source envelope does not count.
      const size = message.blocks.reduce((total, block) => total + (block.type === "text" ? userDisplayText(message, block.text).length : JSON.stringify(block).length), 0);
      if (characters + size > 32 * 1024) break;
      characters += size;
      count += 1;
    }
    const recoveryTask = task as RecoverableTask;
    const previousRecovery = recoveryTask.deliveryRecoveryMessages;
    const previousPending = [...task.pendingMessages];
    const previousMessages = [...task.messages];
    const previousReceipts = structuredClone(task.messageReceipts);
    const messages = task.pendingMessages.splice(0, count);
    if (!messages.length) return messages;
    recoveryTask.deliveryRecoveryMessages = [...(previousRecovery ?? []), ...messages.map((message) => ({ message, runGeneration }))];
    const now = new Date().toISOString();
    const receipts = task.messageReceipts ??= [];
    for (const message of messages) {
      let receipt = receipts.find((entry) => entry.messageId === message.id);
      if (!receipt) {
        receipt = { id: randomUUID(), messageId: message.id, status: "queued", queuedAt: now, runGeneration };
        receipts.push(receipt);
      }
      Object.assign(receipt, { status: "delivered", deliveredAt: now, runGeneration });
      task.messages.push(message);
    }
    const delivered = receipts.filter((entry) => entry.status === "delivered").slice(-128);
    task.messageReceipts = receipts.filter((entry) => entry.status === "queued" || delivered.includes(entry));
    try { this.upsert(task); }
    catch {
      recoveryTask.deliveryRecoveryMessages = previousRecovery;
      task.pendingMessages = previousPending;
      task.messages = previousMessages;
      task.messageReceipts = previousReceipts;
      throw new Error("Unable to persist inbox delivery");
    }
    return messages;
  }

  /** Call after durable transcript append and BEFORE compaction/model execution.
   * A stale generation cannot acknowledge a newer handoff. Failure must stop the run.
   */
  confirmDelivery(taskId: string, messageIds: readonly string[], runGeneration: number): void {
    const task = this.require(taskId) as RecoverableTask;
    if (task.runGeneration !== runGeneration) return;
    const previous = task.deliveryRecoveryMessages;
    if (!previous?.length) return;
    const ids = new Set(messageIds);
    task.deliveryRecoveryMessages = previous.filter((entry) => entry.runGeneration !== runGeneration || !ids.has(entry.message.id));
    if (task.deliveryRecoveryMessages.length === previous.length) return;
    try { this.upsert(task); }
    catch { task.deliveryRecoveryMessages = previous; throw new Error("Unable to persist delivery confirmation"); }
  }

  /** Only unconfirmed outbox entries may be retried. Missing historical receipt IDs
   * may simply have been compacted, so they NEVER imply an undelivered message.
   * persistedMessageIds can include IDs from the complete append-only transcript log.
   */
  reconcileMessages(taskId: string, transcript: readonly Message[], persistedMessageIds: Iterable<string> = transcript.map((message) => message.id)): void {
    const task = this.require(taskId) as RecoverableTask;
    const present = new Set(persistedMessageIds);
    const previousRecovery = task.deliveryRecoveryMessages;
    const previousPending = task.pendingMessages;
    const previousMessages = task.messages;
    const previousReceipts = structuredClone(task.messageReceipts);
    task.pendingMessages = task.pendingMessages.filter((message) => !present.has(message.id));
    for (const entry of previousRecovery ?? []) {
      const receipt = task.messageReceipts?.find((receipt) => receipt.messageId === entry.message.id);
      if (present.has(entry.message.id)) {
        if (receipt) receipt.status = "delivered";
      } else {
        if (!task.pendingMessages.some((message) => message.id === entry.message.id)) task.pendingMessages.push(entry.message);
        if (receipt) { receipt.status = "queued"; receipt.deliveredAt = undefined; }
      }
    }
    for (const receipt of task.messageReceipts ?? []) {
      if (present.has(receipt.messageId)) receipt.status = "delivered";
    }
    task.deliveryRecoveryMessages = [];
    task.messages = [...transcript];
    try { this.upsert(task); }
    catch {
      task.deliveryRecoveryMessages = previousRecovery;
      task.pendingMessages = previousPending;
      task.messages = previousMessages;
      task.messageReceipts = previousReceipts;
      throw new Error("Unable to persist delivery reconciliation");
    }
  }

  prepareResume(taskId: string, abortController: AbortController): LocalAgentTask {
    const task = this.require(taskId);
    if (task.type !== "agent" || !this.isTerminal(task)) throw new Error("Only terminal agent tasks can be resumed");
    const previousController = task.abortController;
    task.runHistory = [...(task.runHistory ?? []), {
      runGeneration: task.runGeneration, status: task.status, result: task.result,
      error: task.error, progress: structuredClone(task.progress), completedAt: task.completedAt,
      startedAt: task.startedAt, durationMs: agentRunDurationMs(task),
      archivedAt: new Date().toISOString(),
    }].slice(-8);
    task.runGeneration += 1;
    task.status = "pending";
    task.abortController = abortController;
    task.result = undefined;
    task.error = undefined;
    task.progress = { totalEvents: 0, totalToolUseCount: 0 };
    task.completedAt = undefined;
    task.startedAt = undefined;
    task.durationMs = undefined;
    task.awaitingSyncDelivery = false;
    task.notified = false;
    // Replace the stable output file so it cannot masquerade as the new generation's result.
    this.persistTerminalOutput(task);
    this.upsert(task);
    previousController?.abort("Superseded by resumed generation");
    return task;
  }

  collectUnnotifiedCompletions(...scope: [sessionDir?: string]): LocalAgentTask[] {
    const owner = scope.length ? (scope[0] ? resolve(scope[0]) : undefined) : this.sessionDir;
    return [...this.tasks.values()].filter(
      (task) => task.ownerSessionDir === owner && this.isTerminal(task) && !task.notified && !isRecoverableInterruptedTask(task),
    );
  }

  markRunning(taskId: string, runGeneration?: number): void {
    const task = this.require(taskId);
    if ((runGeneration !== undefined && task.runGeneration !== runGeneration) || task.status !== "pending") return;
    this.patch(taskId, { status: "running", startedAt: new Date().toISOString(), completedAt: undefined, durationMs: undefined });
  }

  complete(taskId: string, result: AgentToolResult, runGeneration?: number): void {
    this.patchTerminal(taskId, { status: "completed", result }, runGeneration);
  }

  fail(taskId: string, error: string, result?: AgentToolResult, runGeneration?: number): void {
    this.patchTerminal(taskId, { status: "failed", error, result: result ? { ...result, status: "incomplete" } : undefined }, runGeneration);
  }

  kill(taskId: string, reason = "Task stopped", result?: AgentToolResult, runGeneration?: number): void {
    const task = this.require(taskId);
    if (runGeneration !== undefined && task.runGeneration !== runGeneration) return;
    if (this.isTerminal(task) && task.status !== "killed") return;
    const controller = task.abortController;
    // Freeze before notifying/aborting: synchronous callbacks may resume the task.
    this.patchTerminal(taskId, { status: "killed", error: reason, result: result ? { ...result, status: "incomplete" } : undefined }, runGeneration);
    controller?.abort(reason);
  }

  markNotified(taskId: string, runGeneration?: number): void {
    const task = this.require(taskId);
    if (runGeneration !== undefined && task.runGeneration !== runGeneration) return;
    if ((task.notified && !task.awaitingSyncDelivery) || !this.isTerminal(task)) return;
    // Collection is read-only. Commit the acknowledgement before exposing it in
    // memory; a failed atomic write must leave the completion retryable.
    const acknowledged = { ...task, awaitingSyncDelivery: false, notified: true, updatedAt: new Date().toISOString() };
    // The completion notification carries the final report: the main agent has now seen this run.
    advanceParentCursor(acknowledged);
    persistTask(acknowledged);
    task.awaitingSyncDelivery = false;
    task.notified = true;
    task.updatedAt = acknowledged.updatedAt;
    task.parentCursor = acknowledged.parentCursor;
    this.notify();
  }

  /**
   * Running agents with something the main agent should know (a new report or a run of failed tool calls), as
   * compact deltas. Collecting consumes them: each update reaches the main agent once. Tool churn and isolated
   * failures are never pushed.
   */
  collectProgressUpdates(...scope: [sessionDir?: string]): { taskId: string; agentId: string; content: string; duty?: string }[] {
    const owner = scope.length ? (scope[0] ? resolve(scope[0]) : undefined) : this.sessionDir;
    const updates: { taskId: string; agentId: string; content: string; duty?: string }[] = [];
    for (const task of this.tasks.values()) {
      if (task.ownerSessionDir !== owner || task.type !== "agent" || this.isTerminal(task)) continue;
      const delta = progressDelta(task);
      if (!delta.semantic) continue;
      advanceParentCursor(task);
      this.updateProgress(task);
      updates.push({ taskId: task.taskId, agentId: task.agentId, content: formatProgressDelta(delta), ...(task.duty ? { duty: task.duty } : {}) });
    }
    return updates;
  }

  /**
   * Undelivered events that justify waking an idle main agent, as stable keys (each event wakes at most once):
   * finished runs (completed, including a blocking incomplete report, or failed) and running agents with a new
   * final/blocking report. Progress drafts, repeated-failure alerts of running agents and stopped (killed) runs never wake:
   * they still reach the main agent before its next model request. Read-only.
   */
  wakeCandidates(sessionDir?: string): string[] {
    const owner = sessionDir ? resolve(sessionDir) : undefined;
    const keys: string[] = [];
    for (const task of this.tasks.values()) {
      if (task.ownerSessionDir !== owner || task.type !== "agent") continue;
      if (this.isTerminal(task)) {
        if (!task.notified && wakesOnTerminalStatus(task.status)) keys.push(`${task.taskId}:${task.runGeneration}:${task.status}`);
        continue;
      }
      const blocking = progressDelta(task).milestones.filter((milestone) => wakesOnReportStatus(milestone.status)).at(-1);
      if (blocking) keys.push(`${task.taskId}:${task.runGeneration}:report:${blocking.seq}`);
    }
    return keys;
  }

  /** Resolve when the task has a semantic update for the main agent (milestone, failure, status) or ends. */
  waitForProgress(taskId: string, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<LocalAgentTask | undefined> {
    const ready = (task: LocalAgentTask | undefined) => !task || this.isTerminal(task) || progressDelta(task).semantic;
    const existing = this.get(taskId);
    if (ready(existing) || options.signal?.aborted) return Promise.resolve(existing);
    return new Promise((resolve) => {
      let timeout: NodeJS.Timeout | undefined;
      const done = (task: LocalAgentTask | undefined) => {
        if (timeout) clearTimeout(timeout);
        this.waiters.delete(listener);
        options.signal?.removeEventListener("abort", abort);
        resolve(task);
      };
      const listener = () => { const task = this.get(taskId); if (ready(task)) done(task); };
      const abort = () => done(this.get(taskId));
      if (options.timeoutMs) timeout = setTimeout(() => done(this.get(taskId)), Math.max(0, options.timeoutMs));
      options.signal?.addEventListener("abort", abort, { once: true });
      this.waiters.add(listener);
    });
  }

  isTerminal(task: LocalAgentTask): boolean {
    return isTerminalStatus(task.status);
  }

  waitForTerminal(taskId: string, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<LocalAgentTask | undefined> {
    const existing = this.get(taskId);
    if (!existing) return Promise.resolve(undefined);
    if (this.isTerminal(existing) || options.signal?.aborted) return Promise.resolve(existing);

    return new Promise((resolve) => {
      const deadline = options.timeoutMs ? Date.now() + options.timeoutMs : undefined;
      let timeout: NodeJS.Timeout | undefined;
      const done = (task: LocalAgentTask | undefined) => {
        if (timeout) clearTimeout(timeout);
        this.waiters.delete(listener);
        options.signal?.removeEventListener("abort", abort);
        resolve(task);
      };
      const listener = () => {
        const task = this.get(taskId);
        if (!task || this.isTerminal(task)) done(task);
      };
      const abort = () => done(this.get(taskId));
      if (deadline) timeout = setTimeout(() => done(this.get(taskId)), Math.max(0, deadline - Date.now()));
      options.signal?.addEventListener("abort", abort, { once: true });
      this.waiters.add(listener);
    });
  }

  private patch(taskId: string, fields: Partial<LocalAgentTask>): void {
    const task = this.require(taskId);
    Object.assign(task, fields);
    this.upsert(task);
  }

  private patchTerminal(taskId: string, fields: Partial<LocalAgentTask>, runGeneration?: number): void {
    const task = this.require(taskId);
    if (runGeneration !== undefined && task.runGeneration !== runGeneration) return;
    if (this.isTerminal(task)) {
      // A stopped runner may finish finalizing its allowed report after kill().
      // Enrich only that exact terminal generation; never restart its clock/status.
      if (runGeneration === undefined || task.status !== fields.status || task.result || !fields.result || fields.status === "completed") return;
      task.result = fields.result;
    } else {
      const completedAt = new Date().toISOString();
      const durationMs = task.status === "running" ? agentRunDurationMs(task, Date.parse(completedAt)) : undefined;
      Object.assign(task, fields, { completedAt, durationMs });
    }
    this.persistTerminalOutput(task);
    this.upsert(task);
  }

  private persistTerminalOutput(task: LocalAgentTask): void {
    try {
      writeLocalAgentTaskOutput(task);
    } catch (error) {
      task.error = task.error ?? `Failed to write output file: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private require(taskId: string): LocalAgentTask {
    const task = this.get(taskId);
    if (!task) throw new Error(`Unknown task: ${taskId}`);
    return task;
  }

  private notify(): void {
    for (const waiter of [...this.waiters]) waiter();
    for (const subscriber of [...this.subscribers]) subscriber();
  }
}

/**
 * The single definition of what wakes an idle main agent, shared by wakeCandidates and the text the main agent
 * is shown (background launch receipt, tool rules), so the promise and the behaviour cannot drift apart.
 */
export const WAKE_POLICY = {
  /** Finished runs that wake. A stopped (killed) run never does: whoever stopped it already knows. */
  terminalStatuses: ["completed", "failed"] as const satisfies readonly LocalAgentTaskStatus[],
  /** Report statuses of a still-running agent that do NOT wake; every other one (completed, incomplete = blocked) does. */
  reportStatuses: { draft: false, completed: true, incomplete: true } satisfies Record<ProgressMilestone["status"], boolean>,
};

export function wakesOnTerminalStatus(status: LocalAgentTaskStatus): boolean {
  return (WAKE_POLICY.terminalStatuses as readonly string[]).includes(status);
}

export function wakesOnReportStatus(status: ProgressMilestone["status"]): boolean {
  return WAKE_POLICY.reportStatuses[status];
}

/** Human/model-readable wake conditions generated from WAKE_POLICY. */
export function describeWakeConditions(): string {
  const reports = Object.entries(WAKE_POLICY.reportStatuses);
  const wakingReports = reports.filter(([, wakes]) => wakes).map(([status]) => status);
  const silentReports = reports.filter(([, wakes]) => !wakes).map(([status]) => status).join("/");
  return `After your turn ends, an idle session with automatic wakes enabled is eligible for a wake when this task reaches ${WAKE_POLICY.terminalStatuses.join(" or ")}`
    + `, or if it sends a ${wakingReports.join("/")} (blocking) report; ${silentReports} reports and stopped (killed) runs never wake you`
    + " (pending notifications reach you before your next model request, even if a wake is suppressed or capped). No polling needed: end your turn and act when the notification arrives.";
}

export function isTerminalStatus(status: LocalAgentTaskStatus): boolean {
  return status === "completed" || status === "failed" || status === "killed";
}

export function isRecoverableInterruptedTask(task: LocalAgentTask): boolean {
  return task.type === "agent" && task.status === "killed" && task.error === INTERRUPTED_TASK_ERROR;
}

export const globalTaskStore = new TaskStore();
