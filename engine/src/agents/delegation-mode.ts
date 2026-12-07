import type { ToolUseContext } from "../tools/tool.js";

export type DelegationMode = "sync" | "background";

/** The caller's session, not its chosen worker definition, supplies the default. `parallel` never selects a mode. */
export function resolveDelegationMode(
  input: { mode?: DelegationMode; run_in_background?: boolean },
  context: Pick<ToolUseContext, "session"> | undefined,
): DelegationMode {
  if (input.run_in_background === true || input.mode === "background") return "background";
  if (input.run_in_background === false || input.mode === "sync") return "sync";
  return context?.session?.mode === "butler" ? "background" : "sync";
}
