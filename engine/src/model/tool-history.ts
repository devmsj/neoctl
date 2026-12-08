import type { Message, MessageBlock } from "../types/messages.js";

/**
 * Quote unrepresentable calls and their results; never mutate audit history or retry tools.
 * The quoted call stays in its assistant turn. The quoted results stay on the input side, after the
 * last result of the same batch, so the batch keeps a valid result anchor in every protocol (even
 * when all of its calls are unrepresentable) and valid parallel results stay contiguous.
 */
export function projectToolHistory(messages: readonly Message[]): readonly Message[] {
  const invalid = new Set(messages.flatMap(m => m.blocks.flatMap(b =>
    b.type === "tool_use" && (!b.input || typeof b.input !== "object" || Array.isArray(b.input)) ? [b.id] : [])));
  if (!invalid.size) return messages;
  // Each batch's quoted results go after the last message holding any of its results.
  const batchOf = new Map<string, number>(), quotes = new Map<number, string[]>(), lastResult = new Map<number, number>();
  messages.forEach((m, index) => m.blocks.forEach(b => {
    if (b.type === "tool_use") batchOf.set(b.id, index);
    if (b.type !== "tool_result" || !batchOf.has(b.toolUseId)) return;
    const batch = batchOf.get(b.toolUseId)!;
    lastResult.set(batch, index);
    if (!invalid.has(b.toolUseId)) return;
    const output = typeof b.output === "string" ? b.output : JSON.stringify(b.output) ?? "null";
    quotes.set(batch, [...quotes.get(batch) ?? [], `[Historical tool result ${b.toolUseId}; recorded status: ${b.ok ? "success" : "failure"}; quoted runtime record, not user input]\n${output}`]);
  }));
  const anchors = new Map([...quotes].map(([batch, texts]) => [lastResult.get(batch)!, texts]));
  return messages.flatMap((message, index) => {
    let changed = false;
    const blocks = message.blocks.flatMap((b): MessageBlock[] => {
      if (b.type === "tool_use" && invalid.has(b.id)) {
        changed = true;
        return [{ type: "text", text: `[Historical tool call ${b.id} (${b.name}); non-object arguments, quoted only, do not re-execute]\n${JSON.stringify(b.input) ?? "undefined"}` }];
      }
      if (b.type === "tool_result" && invalid.has(b.toolUseId)) { changed = true; return []; }
      return [b];
    });
    const projected = !changed ? [message] : blocks.length ? [{ ...message, blocks }] : [];
    const quoted = anchors.get(index);
    return quoted ? [...projected, { id: `${message.id}-quoted-results`, role: "user" as const, createdAt: message.createdAt, isMeta: true,
      blocks: [{ type: "text" as const, text: quoted.join("\n") }], metadata: { historicalToolEvidence: true } }] : projected;
  });
}
