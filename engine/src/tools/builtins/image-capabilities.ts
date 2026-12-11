import type { JsonSchema } from "../tool.js";
import { validateJsonSchema } from "../schema.js";

export const IMAGE_MODELS = ["gpt-image-2.5-sunburst", "gpt-image-2.5-flare", "gpt-image-2"] as const;
export type OpenAIImageModel = typeof IMAGE_MODELS[number];
export const DEFAULT_OPENAI_IMAGE_MODEL: OpenAIImageModel = "gpt-image-2.5-sunburst";
export const IMAGE_QUALITIES = ["auto", "low", "medium", "high", "xhigh", "max"] as const;
export const IMAGE_SIZE_RULES = "auto or WIDTHxHEIGHT: both edges multiples of 16, each <=3840, aspect ratio <=3:1, total pixels 655360..8294400";
/** What the model sees: what the tool does and returns. The image service and its model are not part of it. */
export const IMAGE_TOOL_DESCRIPTION = "Generates new images from a text prompt (mode=generate) or edits existing images (mode=edit). The image generator does not see this conversation; the prompt is all it receives. Edit sources are imageRefs (conversation image ids such as img_1), inline image/images, or the latest conversation image when none is given. Results list each image's id, actual size and format measured from the file, and saved path; warnings list where the output differs from the request. transparent is reported only when verified from the pixels.";

/** Quality tiers the configured model accepts; the model only ever sees these. */
export function imageQualities(model: string | undefined): readonly string[] {
  return model?.trim() === "gpt-image-2" ? ["auto", "low", "medium", "high"] : IMAGE_QUALITIES;
}

export interface ImageWarning {
  code: string;
  field: string;
  message: string;
  requested?: unknown;
  actual?: unknown;
  remedy?: string;
}

const sourceSchema: JsonSchema = {
  type: "object", additionalProperties: false,
  properties: Object.fromEntries(["base64", "data", "dataUrl", "mimeType", "name", "label"].map(key => [key, { type: "string" }])),
};
export const IMAGE_INPUT_SCHEMA: JsonSchema = {
  type: "object", additionalProperties: false, required: ["semanticName", "prompt"],
  properties: {
    mode: { type: "string", enum: ["generate", "edit"], description: "generate (default) creates new images; edit changes source images." },
    semanticName: { type: "string", description: "Meaningful Chinese or English name, used for the image label and filename. Generic names (image, 图片, output, result, gen, img) are rejected." },
    prompt: { type: "string", description: "Complete description of the image: subject, scene, layout, style and any text it contains. In edit mode: what changes and what stays." },
    model: { type: "string", enum: [...IMAGE_MODELS], description: "Image model; set by the image generation settings." },
    quality: { type: "string", enum: [...IMAGE_QUALITIES], description: "Detail level. auto (default) lets the generator choose; higher tiers take longer." },
    size: { type: "string", description: `${IMAGE_SIZE_RULES}. Default auto. Examples: 1024x1024, 1536x1024, 1024x1536, 2048x2048, 3840x2160.` },
    outputFormat: { type: "string", enum: ["png", "jpeg", "webp"], description: "Default png. jpeg has no transparency." },
    background: { type: "string", enum: ["auto", "opaque", "transparent"], description: "Default auto. transparent requires png or webp." },
    moderation: { type: "string", enum: ["auto", "low"], description: "Content filter: auto (default) or low (less strict)." },
    n: { type: "integer", minimum: 1, maximum: 4, description: "Number of images, 1-4. Default 1." },
    image: { ...sourceSchema, description: "One inline edit source: exactly one of base64, data or dataUrl; PNG, JPEG or WebP; raw base64 needs mimeType; at most 50 MiB." },
    images: { type: "array", minItems: 1, maxItems: 16, items: sourceSchema, description: "Inline edit sources; at most 16 sources in total across image, images and imageRefs." },
    imageRefs: { type: "array", minItems: 1, maxItems: 16, items: { type: "string" }, description: "Conversation image ids such as img_1. An unknown or ambiguous id is an error." },
    useLatestImage: { type: "boolean", description: "Default true: in edit mode without other sources, the latest conversation image is the source." },
    outputDir: { type: "string", description: "Output directory. Default: the session image directory." },
    outputPath: { type: "string", description: "Filename hint for a single image (n=1); the extension follows the actual format. Takes precedence over outputDir." },
  },
};

/** The parameters the model sees: no model choice, and only the quality tiers the configured model accepts. */
export function imageToolInputSchema(model: string | undefined): JsonSchema {
  const { model: _hidden, ...properties } = IMAGE_INPUT_SCHEMA.properties!;
  return { ...IMAGE_INPUT_SCHEMA, properties: { ...properties, quality: { ...properties.quality, enum: [...imageQualities(model)] } } };
}

/** A rejected parameter, stated without the image model (which the caller does not choose). */
export function imageValidationError(_model: string, field: string, reason: string): string {
  return `image_create: ${field} ${reason}.`;
}

export function validImageSize(value: unknown): boolean {
  if (value === "auto") return true;
  if (typeof value !== "string" || !/^\d{3,4}x\d{3,4}$/u.test(value)) return false;
  const [w, h] = value.split("x").map(Number) as [number, number];
  return w > 0 && h > 0 && w <= 3840 && h <= 3840 && w % 16 === 0 && h % 16 === 0
    && Math.max(w, h) / Math.min(w, h) <= 3 && w * h >= 655360 && w * h <= 8294400;
}

/** Validate unknown values before any trim, coercion, network request or file write. */
export function normalizeImageInput(value: unknown, configuredModel?: string): Record<string, unknown> {
  const record = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const model = typeof record.model === "string" ? record.model.trim() : configuredModel?.trim() || DEFAULT_OPENAI_IMAGE_MODEL;
  const fail = (field: string, reason: string): never => { throw new Error(imageValidationError(model, field, reason)); };
  const clean = value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(record).filter(([, v]) => v !== undefined)) : value;
  const validation = validateJsonSchema(clean, IMAGE_INPUT_SCHEMA);
  if (!validation.ok) fail("input", validation.message);
  if (!IMAGE_MODELS.includes(model as OpenAIImageModel)) fail("model", "is not supported: image generation is not configured correctly");
  const input: Record<string, unknown> = { mode: "generate", size: "auto", quality: "auto", outputFormat: "png", background: "auto", moderation: "auto", n: 1, useLatestImage: true, ...(clean as Record<string, unknown>), model };
  if (typeof input.prompt !== "string" || !input.prompt.trim()) fail("prompt", "must be a non-empty string");
  if ([...(input.prompt as string)].length > 32000) fail("prompt", "must not exceed 32000 characters");
  if (!validImageSize(input.size)) fail("size", `must be ${IMAGE_SIZE_RULES}; received ${JSON.stringify(input.size)}`);
  if (!imageQualities(model).includes(String(input.quality))) fail("quality", `${input.quality} is not available; available: ${imageQualities(model).join(", ")}`);
  if (input.background === "transparent" && input.outputFormat === "jpeg") fail("outputFormat", "jpeg cannot store transparency; use png or webp with background=transparent, or request background=opaque");
  if (!Number.isInteger(input.n) || Number(input.n) < 1 || Number(input.n) > 4) fail("n", "must be an integer between 1 and 4");
  if (record.useLatestImage !== undefined && typeof record.useLatestImage !== "boolean") fail("useLatestImage", "must be boolean");
  for (const key of ["outputDir", "outputPath"] as const) {
    const v = record[key];
    if (v !== undefined && (typeof v !== "string" || !v.trim() || /[\u0000-\u001f]/u.test(v))) fail(key, "must be a non-empty path without control characters");
  }
  if (record.outputPath !== undefined && input.n !== 1) fail("outputPath", "requires n=1; use outputDir for multiple images");
  for (const key of ["images", "imageRefs"] as const) {
    const v = record[key];
    if (v !== undefined && (!Array.isArray(v) || v.length < 1 || v.length > 16)) fail(key, "must contain 1..16 entries");
  }
  if (Array.isArray(record.imageRefs) && record.imageRefs.some(ref => typeof ref !== "string" || !ref.trim())) fail("imageRefs", "must contain non-empty strings");
  const count = (record.image ? 1 : 0) + (Array.isArray(record.images) ? record.images.length : 0) + (Array.isArray(record.imageRefs) ? record.imageRefs.length : 0);
  if (count > 16) fail("images", "maximum 16 total source images including image, images and imageRefs");
  return input;
}

export function imageInputWarnings(input: Record<string, unknown>): ImageWarning[] {
  const warnings: ImageWarning[] = [];

  if (input.mode === "generate" && (input.image || input.images || input.imageRefs)) warnings.push({ code: "UNUSED_EDIT_SOURCES", field: "mode", message: "Sources were provided in generate mode and will not be sent. This is a new image, not an edit.", remedy: "Use mode=edit to preserve or modify source images." });
  if (input.outputDir && input.outputPath) warnings.push({ code: "OUTPUT_PATH_PRECEDENCE", field: "outputDir", message: "Both outputDir and outputPath were supplied; outputPath takes precedence." });
  return warnings;
}
