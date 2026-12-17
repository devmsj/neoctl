import { DutyStore, DUTY_STATUSES, DUTY_ID_PATTERN, DUTY_LIMITS } from "../../agents/duty-store.js";
import path from "node:path";
import { WAKE_LIMITS, wakeHost, type ProbeCondition } from "../../agents/wake-scheduler.js";
import type { ToolRegistry } from "../registry.js";
import type { JsonSchema, Tool, ToolUseContext } from "../tool.js";

export const BUTLER_ONLY = ["wake_me", "cancel_wake", "list_wakes", "duty_set", "duty_list", "duty_remove"] as const;

function tool(name: typeof BUTLER_ONLY[number], description: string, properties: Record<string, JsonSchema>, required: string[],
  run: (args: Record<string, unknown>, session: NonNullable<ToolUseContext["session"]>, context: ToolUseContext) => unknown): Tool<Record<string, unknown>> {
  return { name, description, inputSchema: { type: "object", properties, required, additionalProperties: false },
    metadata: { readOnly: name === "list_wakes" || name === "duty_list", concurrent: false, visible: true },
    async call(args, context) {
      if (context.isSubagent || context.session?.mode !== "butler") return { ok: false, output: { error: "Only the main agent of a butler session can manage its duties and alarms." } };
      if (name.startsWith("duty_") && Object.keys(args).some(key => !Object.hasOwn(properties, key))) return { ok: false, output: { error: "Unexpected input field." } };
      try { return { ok: true, output: run(args, context.session, context) }; }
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
    result: { type: "string", maxLength: DUTY_LIMITS.result, description: "For the user, in their language: the first line is a one-sentence conclusion or decision request shown in the duty list; optional further lines add detail. Do not supply a timestamp." },
  }, ["id"], (args, s) => {
    const duty = new DutyStore(s.sessionDir).set(args); store(s).dutyUpdated(s.sessionId, duty.id);
    return { id: duty.id, status: duty.status, updatedAt: duty.updatedAt, ...(duty.status === "done" ? remaining(s, duty.id) : {}) };
  }),
  tool("duty_list", "List this session's duties and their recorded result history, newest results first.", {}, [], (_, s) => new DutyStore(s.sessionDir).list()),
  tool("duty_remove", "Delete a mistakenly created duty from this session. Linked alarms are not cancelled.", { id: dutyId }, ["id"], (args, s) => {
    const id = new DutyStore(s.sessionDir).remove(args.id); store(s).dutyUpdated(s.sessionId, id);
    return { id, removed: true, ...remaining(s, id) };
  }),
  tool("wake_me", "Schedule a runtime wake for this session and end this turn. Specify exactly one of after or at. "
    + "Add `every` to repeat. To watch something closely, add `probe` (a shell command the runtime runs on that schedule without you) and `when`: you are woken only when the condition holds. "
    + `Floors: without a probe, every >= ${WAKE_LIMITS.repeatMinS()} s; a probe runs at most every ${WAKE_LIMITS.probeMinS()} s. Intervals under ${WAKE_LIMITS.denseRepeatS} s (probe: ${WAKE_LIMITS.denseProbeS} s) need a window (until or for); its end wakes you once more. Alarm wakes are capped at ${WAKE_LIMITS.budgetPerHour()} per hour.`, {
    after: { type: "number", exclusiveMinimum: 0, description: "Delay in seconds until the first run." },
    at: { type: "string", description: "Absolute ISO 8601 timestamp with a time zone for the first run." },
    every: { type: "number", exclusiveMinimum: 0, description: "Repeat interval in seconds, counted from the first run." },
    until: { type: "string", description: "ISO 8601 timestamp with a time zone: when the repeat ends. One final wake is delivered when the window closes." },
    for: { type: "number", exclusiveMinimum: 0, description: "Window length in seconds from the first run (alternative to until)." },
    probe: { type: "string", maxLength: 2000, description: "Shell command the runtime runs on each repeat in the session's working directory and execution backend. You are woken only when `when` holds; put the judgement into the command when the built-in conditions are too coarse." },
    when: { type: "string", enum: ["changed", "failed"], description: "Probe condition: \"changed\" (first success sets the baseline; first failure, recovery or changed output wakes you) or \"failed\" (non-zero exit or timeout). Default \"changed\". Use `match` instead for a pattern." },
    match: { type: "string", maxLength: 200, description: "Probe condition: regular expression the output must match to wake you (alternative to `when`)." },
    duty: { ...dutyId, description: "Optional ID of an existing duty in this session. The alarm stores it as taskKey." },
    note: { type: "string", maxLength: 1000, description: "Short agenda to handle on waking." },
  }, ["note"], ({ after, at, every, until, for: span, probe, when, match, note, duty }, s, context) => {
    if ((after === undefined) === (at === undefined)) throw new Error("Specify exactly one of after or at.");
    if (after !== undefined && (typeof after !== "number" || !Number.isFinite(after) || after <= 0)) throw new Error("after must be a positive number of seconds.");
    const timestamp = /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i;
    if (at !== undefined && (typeof at !== "string" || !timestamp.test(at))) throw new Error("at must be an ISO timestamp with a time zone.");
    if (duty !== undefined && typeof duty !== "string") throw new Error("Duty ID must be a string.");
    if (every !== undefined && (typeof every !== "number" || !Number.isFinite(every) || every <= 0)) throw new Error("every must be a positive number of seconds.");
    if (until !== undefined && span !== undefined) throw new Error("Specify at most one of until or for.");
    if (until !== undefined && (typeof until !== "string" || !timestamp.test(until))) throw new Error("until must be an ISO timestamp with a time zone.");
    if (span !== undefined && (typeof span !== "number" || !Number.isFinite(span) || span <= 0)) throw new Error("for must be a positive number of seconds.");
    if ((when !== undefined || match !== undefined) && probe === undefined) throw new Error("when and match only apply to a probe.");
    if (when !== undefined && match !== undefined) throw new Error("Specify at most one of when or match.");
    if (probe !== undefined && typeof probe !== "string") throw new Error("probe must be a shell command string.");
    if (match !== undefined && typeof match !== "string") throw new Error("match must be a regular expression string.");
    if (when !== undefined && when !== "changed" && when !== "failed") throw new Error("when must be \"changed\" or \"failed\".");
    const condition: ProbeCondition = match !== undefined ? { match } : when === "failed" ? "failed" : "changed";
    if (probe !== undefined && !context.tools.get("terminal_run")) throw new Error("Probes run as shell commands; terminal_run is not available in this session.");
    const due = typeof after === "number" ? Date.now() + after * 1000 : Date.parse(at as string);
    const cwd = context.appState?.snapshot().cwd;
    const r = store(s).schedule(s.sessionId, due, typeof note === "string" ? note : "", duty, {
      ...(every !== undefined ? { every } : {}),
      ...(until !== undefined ? { until: Date.parse(until as string) } : span !== undefined ? { until: due + (span as number) * 1000 } : {}),
      ...(probe !== undefined ? { probe: { cmd: probe, when: condition, ...(cwd ? { cwd } : {}) } } : {}),
    });
    return { wakeId: r.id, dueAt: r.dueAt, ...(r.taskKey ? { taskKey: r.taskKey } : {}), ...(r.every ? { every: r.every } : {}), ...(r.until ? { until: r.until } : {}), ...(r.probe ? { probe: { cmd: r.probe.cmd, when: r.probe.when } } : {}) };
  }),
  tool("cancel_wake", "Cancel one active alarm belonging to this session.", { wakeId: { type: "string", description: "Alarm ID returned by wake_me." } }, ["wakeId"], ({ wakeId }, s) => store(s).cancel(s.sessionId, String(wakeId))),
  tool("list_wakes", "List this session's alarms, including pending delivery reasons.", {}, [], (_, s) => store(s).list(s.sessionId).map(({ id: wakeId, ...rest }) => ({ wakeId, ...rest }))),
];

/** The butler keeps the full execution registry (delegation is a preference, not a restriction) plus its
 * duty and alarm tools. Applied to the main query's actual execution registry; child leases remain independent. */
export function butlerTools(full: ToolRegistry): ToolRegistry {
  const tools = full.clone();
  for (const tool of butlerOnlyTools) { tools.unregister(tool.name); tools.register(tool); }
  return tools;
}
