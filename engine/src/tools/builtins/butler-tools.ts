import path from "node:path";
import { wakeHost } from "../../agents/wake-scheduler.js";
import type { ToolRegistry } from "../registry.js";
import type { JsonSchema, Tool, ToolUseContext } from "../tool.js";

export const BUTLER_ONLY = ["wake_me", "cancel_wake", "list_wakes"] as const;
const allowed = new Set<string>([...BUTLER_ONLY, "file_read", "file_list", "file_search", "web_search", "image_inspect", "plan_update",
  "subagent_run", "subagent_get", "subagent_list", "subagent_message", "subagent_output", "subagent_resume", "subagent_stop"]);

function tool(name: typeof BUTLER_ONLY[number], description: string, properties: Record<string, JsonSchema>, required: string[],
  run: (args: Record<string, unknown>, session: NonNullable<ToolUseContext["session"]>) => unknown): Tool<Record<string, unknown>> {
  return { name, description, inputSchema: { type: "object", properties, required, additionalProperties: false },
    metadata: { readOnly: name === "list_wakes", concurrent: false, visible: true },
    async call(args, context) {
      if (context.isSubagent || context.session?.mode !== "butler") return { ok: false, output: { error: "Only the butler main agent can manage its alarms." } };
      try { return { ok: true, output: run(args, context.session) }; }
      catch (error) { return { ok: false, output: { error: error instanceof Error ? error.message : "Alarm operation failed." } }; }
    },
  };
}
const store = (s: NonNullable<ToolUseContext["session"]>) => wakeHost(path.dirname(s.sessionDir)).scheduler;
const wakeTools = [
  tool("wake_me", "Schedule a runtime wake for this session and end this turn. Specify exactly one of after or at.", {
    after: { type: "number", exclusiveMinimum: 0, description: "Delay in seconds from now." },
    at: { type: "string", description: "Absolute ISO 8601 timestamp with a time zone." },
    note: { type: "string", maxLength: 1000, description: "Short English agenda to handle on waking." },
  }, ["note"], ({ after, at, note }, s) => {
    if ((after === undefined) === (at === undefined)) throw new Error("Specify exactly one of after or at.");
    if (after !== undefined && (typeof after !== "number" || !Number.isFinite(after) || after <= 0)) throw new Error("after must be a positive number of seconds.");
    if (at !== undefined && (typeof at !== "string" || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(at))) throw new Error("at must be an ISO timestamp with a time zone.");
    const r = store(s).schedule(s.sessionId, typeof after === "number" ? Date.now() + after * 1000 : Date.parse(at as string), typeof note === "string" ? note : "");
    return { wakeId: r.id, dueAt: r.dueAt };
  }),
  tool("cancel_wake", "Cancel one active alarm belonging to this session.", { wakeId: { type: "string", description: "Alarm ID returned by wake_me." } }, ["wakeId"], ({ wakeId }, s) => store(s).cancel(s.sessionId, String(wakeId))),
  tool("list_wakes", "List this session's alarms, including pending delivery reasons.", {}, [], (_, s) => store(s).list(s.sessionId).map(({ id: wakeId, ...rest }) => ({ wakeId, ...rest }))),
];

/** Applied to the main query's actual execution registry, not just the provider schema. Child leases remain independent. */
export function butlerTools(full: ToolRegistry): ToolRegistry {
  const tools = full.clone();
  for (const name of tools.names({ includeDisabled: true })) if (!allowed.has(name)) tools.unregister(name);
  for (const alarm of wakeTools) { tools.unregister(alarm.name); tools.register(alarm); }
  return tools;
}
