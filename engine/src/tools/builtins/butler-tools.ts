import { DutyStore, DUTY_STATUSES, DUTY_ID_PATTERN, DUTY_LIMITS } from "../../agents/duty-store.js";
import path from "node:path";
import { wakeHost } from "../../agents/wake-scheduler.js";
import type { ToolRegistry } from "../registry.js";
import type { JsonSchema, Tool, ToolUseContext } from "../tool.js";

export const BUTLER_ONLY = ["wake_me", "cancel_wake", "list_wakes", "duty_set", "duty_list", "duty_remove"] as const;
const allowed = new Set<string>([...BUTLER_ONLY, "file_read", "file_list", "file_search", "web_search", "image_inspect", "plan_update",
  "subagent_run", "subagent_get", "subagent_list", "subagent_message", "subagent_output", "subagent_resume", "subagent_stop"]);

function tool(name: typeof BUTLER_ONLY[number], description: string, properties: Record<string, JsonSchema>, required: string[],
  run: (args: Record<string, unknown>, session: NonNullable<ToolUseContext["session"]>) => unknown): Tool<Record<string, unknown>> {
  return { name, description, inputSchema: { type: "object", properties, required, additionalProperties: false },
    metadata: { readOnly: name === "list_wakes" || name === "duty_list", concurrent: false, visible: true },
    async call(args, context) {
      if (context.isSubagent || context.session?.mode !== "butler") return { ok: false, output: { error: "Only the main agent of a butler session can manage its duties and alarms." } };
      if (name.startsWith("duty_") && Object.keys(args).some(key => !Object.hasOwn(properties, key))) return { ok: false, output: { error: "Unexpected input field." } };
      try { return { ok: true, output: run(args, context.session) }; }
      catch (error) { return { ok: false, output: { error: error instanceof Error ? error.message : "Butler tool operation failed." } }; }
    },
  };
}
const store = (s: NonNullable<ToolUseContext["session"]>) => wakeHost(path.dirname(s.sessionDir)).scheduler;
const dutyId: JsonSchema = { type: "string", pattern: DUTY_ID_PATTERN, description: "Stable duty ID within this session, such as blog-uptime." };
function remaining(s: NonNullable<ToolUseContext["session"]>, id: string) {
  const alarms = store(s).linkedAlarms(s.sessionId, id);
  return alarms.length ? { warning: "Linked alarms remain active. Cancel them separately if no longer needed.", alarms } : {};
}
const butlerOnlyTools = [
  tool("duty_set", "Create or patch a duty in this session. Set title and status when creating it. Only supplied fields change; each result appends a timestamped history entry.", {
    id: dutyId,
    title: { type: "string", maxLength: DUTY_LIMITS.title, description: "Duty title in the user's language." },
    cadence: { type: "string", maxLength: DUTY_LIMITS.cadence, description: "Free-text schedule or one-time description. This does not create alarms." },
    status: { type: "string", enum: [...DUTY_STATUSES], description: "Explicit current status of this duty." },
    result: { type: "string", maxLength: DUTY_LIMITS.result, description: "One concise conclusion or decision request in the user's language. Do not supply a timestamp." },
  }, ["id"], (args, s) => {
    const duty = new DutyStore(s.sessionDir).set(args); store(s).invalidate(s.sessionId);
    return { id: duty.id, status: duty.status, updatedAt: duty.updatedAt, ...(duty.status === "done" ? remaining(s, duty.id) : {}) };
  }),
  tool("duty_list", "List this session's duties and their recorded result history, newest results first.", {}, [], (_, s) => new DutyStore(s.sessionDir).list()),
  tool("duty_remove", "Delete a mistakenly created duty from this session. Linked alarms are not cancelled.", { id: dutyId }, ["id"], (args, s) => {
    const id = new DutyStore(s.sessionDir).remove(args.id); store(s).invalidate(s.sessionId);
    return { id, removed: true, ...remaining(s, id) };
  }),
  tool("wake_me", "Schedule a runtime wake for this session and end this turn. Specify exactly one of after or at.", {
    after: { type: "number", exclusiveMinimum: 0, description: "Delay in seconds from now." },
    at: { type: "string", description: "Absolute ISO 8601 timestamp with a time zone." },
    duty: { ...dutyId, description: "Optional ID of an existing duty in this session. The alarm stores it as taskKey." },
    note: { type: "string", maxLength: 1000, description: "Short English agenda to handle on waking." },
  }, ["note"], ({ after, at, note, duty }, s) => {
    if ((after === undefined) === (at === undefined)) throw new Error("Specify exactly one of after or at.");
    if (after !== undefined && (typeof after !== "number" || !Number.isFinite(after) || after <= 0)) throw new Error("after must be a positive number of seconds.");
    if (at !== undefined && (typeof at !== "string" || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(at))) throw new Error("at must be an ISO timestamp with a time zone.");
    if (duty !== undefined && typeof duty !== "string") throw new Error("Duty ID must be a string.");
    const r = store(s).schedule(s.sessionId, typeof after === "number" ? Date.now() + after * 1000 : Date.parse(at as string), typeof note === "string" ? note : "", duty);
    return { wakeId: r.id, dueAt: r.dueAt, ...(r.taskKey ? { taskKey: r.taskKey } : {}) };
  }),
  tool("cancel_wake", "Cancel one active alarm belonging to this session.", { wakeId: { type: "string", description: "Alarm ID returned by wake_me." } }, ["wakeId"], ({ wakeId }, s) => store(s).cancel(s.sessionId, String(wakeId))),
  tool("list_wakes", "List this session's alarms, including pending delivery reasons.", {}, [], (_, s) => store(s).list(s.sessionId).map(({ id: wakeId, ...rest }) => ({ wakeId, ...rest }))),
];

/** Applied to the main query's actual execution registry, not just the provider schema. Child leases remain independent. */
export function butlerTools(full: ToolRegistry): ToolRegistry {
  const tools = full.clone();
  for (const name of tools.names({ includeDisabled: true })) if (!allowed.has(name)) tools.unregister(name);
  for (const tool of butlerOnlyTools) { tools.unregister(tool.name); tools.register(tool); }
  return tools;
}
