import type { Message, MessageBlock } from "../types/messages.js";

type ImageBlock = Extract<MessageBlock, { type: "image" }>;

/**
 * A user message re-preserved by context compaction as history (not the pending latest request).
 * Such messages are carried into every new window, so their images would otherwise be re-sent
 * on every request forever (pinned user attachments accumulate across compactions).
 */
export function isHistoricalUserMessage(message: Message): boolean {
  return message.metadata?.compactUserHistory === true && message.metadata?.compactPendingUser !== true;
}

/** The unique, tool-resolvable reference of a stored image: its session alias, else its immutable id. */
export function imageReference(block: ImageBlock): string | undefined {
  return block.imageAlias?.trim() || block.imageId?.trim() || undefined;
}

/**
 * Exactly what the model sees in place of a historical user image. It sits at the image's original position
 * inside the <historical_user_message>, names the per-message display label (e.g. "[img#1]", which is NOT unique
 * across messages) next to the unique reference, and tells the model how to load the pixels on demand.
 */
export function historicalImagePlaceholder(block: ImageBlock): string {
  const ref = imageReference(block);
  const label = block.label?.trim();
  const details = [label && label !== ref ? `shown as ${label} in this message` : "", block.mimeType].filter(Boolean).join(", ");
  if (!ref) return `[Image${details ? ` (${details})` : ""} attached by the user in this historical message; pixels are not included after context compaction and no stored reference is available.]`;
  return `[Image ${ref} (${details}) attached by the user in this historical message. Pixels are not included after context compaction; to view it, call image_inspect with imageRefs ["${ref}"].]`;
}

/** Replace image pixels of a historical user message with on-demand placeholders; other blocks stay unchanged. */
export function omitHistoricalUserImagePixels(message: Message): Message {
  if (!isHistoricalUserMessage(message) || !message.blocks.some(block => block.type === "image")) return message;
  return {
    ...message,
    blocks: message.blocks.map(block => block.type === "image" ? { type: "text", text: historicalImagePlaceholder(block) } : block),
    metadata: { ...message.metadata, historicalImagePixelsOmitted: true },
  };
}
