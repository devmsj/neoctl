export interface ImageResultMetadata {
  model?: string;
  size?: string;
  quality?: string;
  outputFormat?: string;
  background?: string;
  prompt?: string;
  mode?: string;
  semanticName?: string;
  provider?: string;
  sourceImages?: number;
  revisedPrompt?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  images: Array<{ label?: string; width?: number; height?: number; mimeType?: string; hasAlphaChannel?: boolean; hasTransparentPixels?: boolean }>;
}

/** Explicit allowlist: never send image payloads, credentials or local storage paths to UI metadata. */
export function imageResultMetadata(output: unknown): ImageResultMetadata | undefined {
  if (!output || typeof output !== "object" || Array.isArray(output)) return undefined;
  const data = output as Record<string, unknown>;
  if (!Array.isArray(data.images)) return undefined;
  const text = (value: unknown) => typeof value === "string" ? value : undefined;
  const dimension = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
  const flag = (value: unknown) => typeof value === "boolean" ? value : undefined;
  return {
    model: text(data.model), size: text(data.size), quality: text(data.quality), outputFormat: text(data.outputFormat),
    background: text(data.background), prompt: text(data.prompt), mode: text(data.mode), semanticName: text(data.semanticName),
    provider:text(data.provider),sourceImages:typeof data.sourceImages==='number'?data.sourceImages:undefined,
    revisedPrompt:text(data.revisedPrompt),startedAt:text(data.startedAt),finishedAt:text(data.finishedAt),
    durationMs:typeof (data.duration ?? data.durationMs ?? data.duration_ms)==='number'?Number(data.duration ?? data.durationMs ?? data.duration_ms):undefined,
    // Current results state an image's actual size as "WxH" and its format; older ones carried width/height/mimeType.
    images: data.images.map(value => {
      const image = value && typeof value === "object" ? value as Record<string, unknown> : {};
      const size = typeof image.size === "string" ? /^(\d+)x(\d+)$/u.exec(image.size) : null;
      return {
        label: text(image.label),
        width: dimension(image.width) ?? (size ? Number(size[1]) : undefined),
        height: dimension(image.height) ?? (size ? Number(size[2]) : undefined),
        mimeType: text(image.mimeType) ?? (typeof image.format === "string" ? `image/${image.format}` : undefined),
        hasAlphaChannel: flag(image.hasAlphaChannel),
        hasTransparentPixels: flag(image.hasTransparentPixels) ?? flag(image.transparent),
      };
    }),
  };
}
