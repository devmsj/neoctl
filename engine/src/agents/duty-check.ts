import { createAgentSystemNotice, type Message } from "../types/messages.js";

/**
 * One butler run's duty bookkeeping: which duties the run was *about* (an alarm linked to them woke the butler, or a
 * worker belonging to them finished, failed or blocked) and which the butler actually recorded with duty_set or
 * duty_remove. Facts only, no inference about duty status.
 *
 * When the model is about to end the run with a concerned duty unrecorded, the runtime reminds it once and runs one
 * more turn (the same recovery pattern as a subagent's missing report). Whatever is still unrecorded after the run is
 * reported to the caller, which marks those duties stale for the user's view.
 */
export class DutyTurnCheck {
  private readonly concerned = new Map<string, string>();
  private readonly recorded = new Set<string>();
  /** tool_use id → duty id of a pending duty_set/duty_remove, confirmed by its ok tool result. */
  private readonly pendingWrites = new Map<string, string>();
  private reminded = false;

  constructor(wake?: { duties?: readonly string[] }) {
    for (const id of wake?.duties ?? []) this.concerned.set(id, "its alarm woke you");
  }

  /** Every message the run appends passes through here (notifications, assistant tool calls, tool results). */
  observe(message: Message): void {
    const notification = message.metadata?.taskNotification as { duty?: unknown; status?: unknown; type?: unknown } | undefined;
    if (notification && typeof notification.duty === "string" && notification.type !== "progress") {
      this.concerned.set(notification.duty, `a subagent working on it ended (${String(notification.status)})`);
    }
    for (const block of message.blocks) {
      if (block.type === "tool_use" && (block.name === "duty_set" || block.name === "duty_remove")) {
        const id = (block.input as { id?: unknown } | undefined)?.id;
        if (typeof id === "string") this.pendingWrites.set(block.id, id);
      } else if (block.type === "tool_result" && block.ok) {
        const id = this.pendingWrites.get(block.toolUseId);
        if (id !== undefined) { this.recorded.add(id); this.pendingWrites.delete(block.toolUseId); }
      }
    }
  }

  /** Concerned duties without a successful record so far. */
  missing(): string[] {
    return [...this.concerned.keys()].filter((id) => !this.recorded.has(id));
  }

  /** The one-time reminder for query.beforeTurnEnd: a runtime notice, or undefined to let the run end. */
  reminder(): Message | undefined {
    const missing = this.missing();
    if (this.reminded || !missing.length) return undefined;
    this.reminded = true;
    const items = missing.map((id) => `- ${id}: ${this.concerned.get(id)}`).join("\n");
    return createAgentSystemNotice([
      "Before this turn ends, the duty list is still unchanged for:",
      items,
      "Record the outcome for each with duty_set now (first line of result: one sentence for the user; a status change if any), even when the outcome is \"no change\" or \"still in progress\". Do not schedule another alarm if you already set one in this turn. Then end the turn.",
    ].join("\n"), "duty_update_required");
  }

  wasReminded(): boolean { return this.reminded; }
}
