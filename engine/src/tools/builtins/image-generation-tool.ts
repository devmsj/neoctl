import { executionFs, executionExistsSync } from "../../execution/filesystem.js";
import { dockerEnabled, executionCwd } from "../../execution/docker.js";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { assertModelNotRemoved } from "../../model/context-window.js";
import { getContextImageStore, imageRegistryForContext, resolveContextImage } from "../../core/session-images.js";
import { getNeoctlHome } from "../../paths.js";
import type { Tool, ToolResult, ToolUseContext } from "../tool.js";
import type { Message } from "../../types/messages.js";
import { DEFAULT_OPENAI_IMAGE_MODEL, IMAGE_TOOL_DESCRIPTION, imageToolInputSchema, normalizeImageInput, imageInputWarnings, imageValidationError, type ImageWarning } from "./image-capabilities.js";
import { decodeImageBase64, inspectImageBytes, outputWarnings, type ImageByteMetadata } from "./image-output-verification.js";
export { DEFAULT_OPENAI_IMAGE_MODEL } from "./image-capabilities.js";
export type { OpenAIImageModel } from "./image-capabilities.js";

export type ImageGenerationSize = "auto" | `${number}x${number}`;
export type ImageGenerationQuality = "auto" | "low" | "medium" | "high" | "xhigh" | "max";
export type ImageGenerationFormat = "png" | "jpeg" | "webp";
export type OpenAIImageGenerationResponseFormat = ImageGenerationFormat | "jpg";
export type ImageGenerationBackground = "auto" | "transparent" | "opaque";
export type ImageGenerationModeration = "auto" | "low";
export type ImageToolMode = "generate" | "edit";

export interface ImageEditInputImage {
  /** Base64 image bytes, either raw or a data URL. */
  base64?: string;
  /** Alias for base64. */
  data?: string;
  /** Full data:image/...;base64,... URL. */
  dataUrl?: string;
  /** Required when base64/data is raw base64. Inferred from dataUrl when omitted. */
  mimeType?: string;
  /** Optional filename sent to the image edit endpoint. */
  name?: string;
  /** Optional UI/history label for diagnostics. */
  label?: string;
}

export interface ImageGenerationToolInput {
  /** generate creates a new image; edit modifies one or more existing images. */
  mode?: ImageToolMode;
  /** Required semantic image name used as the conversation label and default output filename. */
  semanticName: string;
  prompt: string;
  model?: string;
  size?: ImageGenerationSize;
  quality?: ImageGenerationQuality;
  outputFormat?: ImageGenerationFormat;
  background?: ImageGenerationBackground;
  moderation?: ImageGenerationModeration;
  n?: number;
  /** Single explicit source image for mode=edit. */
  image?: ImageEditInputImage;
  /** Multiple explicit source images for mode=edit. */
  images?: ImageEditInputImage[];
  /** Labels of prior conversation image blocks to edit. */
  imageRefs?: string[];
  /** In edit mode, use the latest prior conversation image when no image/imageRefs are provided. Defaults to true. */
  useLatestImage?: boolean;
  /** Directory where generated image files should be saved. Defaults to a session/agent image directory. */
  outputDir?: string;
  /** Single-image path hint; semanticName and verified format determine the filename. Requires n=1. */
  outputPath?: string;
}

export interface ImageGenerationResult extends ImageByteMetadata {
  index: number;
  imageId?: string;
  imageAlias?: string;
  base64: string;
  dataUrl: string;
  revisedPrompt?: string;
  /** Stable conversation label, e.g. gen#1. */
  label?: string;
  /** Absolute path to the saved binary image file, if persisted. */
  path?: string;
  /** Absolute path to the saved base64 payload used by load_image history reloads. */
  storagePath?: string;
}

export interface ImageGenerationToolTiming {
  /** Unix epoch milliseconds captured immediately before the OpenAI image request starts. */
  startedAt: number;
  /** ISO-8601 timestamp captured from startedAt for UI display. */
  startedAtIso: string;
  /** Unix epoch milliseconds captured when the tool finishes or fails. */
  finishedAt: number;
  /** ISO-8601 timestamp captured from finishedAt for UI display. */
  finishedAtIso: string;
  /** Total elapsed time in milliseconds. */
  duration: number;
  /** Alias of duration for consumers that expect elapsed milliseconds. */
  elapsed: number;
  /** Explicit millisecond aliases for consumers that prefer unit-suffixed names. */
  durationMs: number;
  elapsedMs: number;
}

export interface ImageGenerationToolOutput extends ImageGenerationToolTiming {
  provider: "openai";
  mode: ImageToolMode;
  model: string;
  prompt: string;
  semanticName: string;
  size: ImageGenerationSize;
  quality: ImageGenerationQuality;
  outputFormat: ImageGenerationFormat;
  background: ImageGenerationBackground;
  returnedImages: number;
  sourceImages?: number;
  imageRefs?: string[];
  images: ImageGenerationResult[];
  /** Explicit request, never confused with actual image properties. */
  requested: Record<string, unknown>;
  /** Upstream report, not independent proof of model/compute. */
  actual: Record<string, unknown>;
  warnings: ImageWarning[];
  raw?: unknown;
}

export interface CreateOpenAIImageGenerationToolOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
}

const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com";
const DEFAULT_IMAGE_MODEL = DEFAULT_OPENAI_IMAGE_MODEL;
export const DEFAULT_IMAGE_TIMEOUT_MS = 360_000;

/**
 * image_create for the "openai-images" service (services/runtime.ts), backed by the OpenAI Images API.
 * The tool exists only when an image service is configured; without one the runtime prompt states that
 * image generation is unavailable.
 */
export function createOpenAIImageGenerationTool(options: CreateOpenAIImageGenerationToolOptions = {}): Tool<ImageGenerationToolInput> {
  const configured = options.model?.trim();
  const normalize = (value: unknown): ImageGenerationToolInput => {
    // A configured model is the settings' choice: a model argument from the caller does not override it.
    const raw = configured && value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>), model: undefined } : value;
    const input = normalizeImageInput(raw, configured || process.env.OPENAI_IMAGE_MODEL?.trim()) as unknown as ImageGenerationToolInput;
    const slug = semanticNameSlug(input.semanticName);
    if (!slug) throw new Error(imageValidationError(input.model!, "semanticName", "must be a meaningful non-generic Chinese or English name"));
    for (const [index, source] of [input.image, ...(input.images ?? [])].filter((v): v is ImageEditInputImage => v !== undefined).entries()) {
      try { resolveInputImage(source, index); }
      catch (error) { throw new Error(imageValidationError(input.model!, `images[${index}]`, error instanceof Error ? error.message : String(error))); }
    }
    return { ...input, semanticName: slug };
  };
  return {
    name: "image_create",
    description: IMAGE_TOOL_DESCRIPTION,
    inputSchema: imageToolInputSchema(configured || process.env.OPENAI_IMAGE_MODEL?.trim() || DEFAULT_IMAGE_MODEL),
    metadata: {
      readOnly: false,
      concurrent: true,
      visible: true,
      maxResultSizeChars: 24000,
    },
    validate(input) {
      // Full model-aware validation belongs in validateInput so callers get a structured failure.
      return input as ImageGenerationToolInput;
    },
    validateInput(input, context) {
      try {
        const normalized = normalize(input);
        if (normalized.mode === "edit") validateEditSources(normalized, context);
        return { ok: true, value: normalized };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
    isConcurrencySafe() {
      return true;
    },
    async call(input, context, callOptions): Promise<ToolResult> {
      try { input = normalize(input); assertModelNotRemoved(input.model || DEFAULT_IMAGE_MODEL); }
      catch (error) { return { ok: false, output: { provider: "openai", error: error instanceof Error ? error.message : String(error) } }; }
      const warnings = imageInputWarnings(input as unknown as Record<string, unknown>);
      const apiKey = resolveApiKey(options.apiKey);
      if (!apiKey) {
        return {
          ok: false,
          output: {
            provider: "openai",
            error: IMAGE_FAILURE.config,
            detail: "OpenAI image generation requires OPENAI_IMAGE_API_KEY or OPENAI_API_KEY.",
          },
        };
      }

      const model = input.model?.trim() || DEFAULT_IMAGE_MODEL;
      const timeoutMs = options.timeoutMs ?? parsePositiveNumber(process.env.OPENAI_IMAGE_TIMEOUT_MS) ?? parsePositiveNumber(process.env.MODEL_TIMEOUT_MS) ?? DEFAULT_IMAGE_TIMEOUT_MS;

      const mode = input.mode ?? "generate";
      callOptions.onProgress?.({ toolName: "image_create", message: `${mode === "edit" ? "Editing" : "Generating"} image with OpenAI ${model}` });
      const startedAt = Date.now();
      try {
        const baseUrl = normalizeImageBaseUrl(options.baseUrl?.trim() || process.env.OPENAI_IMAGE_BASE_URL?.trim() || process.env.OPENAI_BASE_URL?.trim() || DEFAULT_OPENAI_BASE_URL);
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) throw new Error("Image timeoutMs must be positive and <=2147483647");
        if (context.abortSignal?.aborted) throw new Error("Image request aborted before execution");
        const editSources = mode === "edit" ? validateEditSources(input, context) : [];
        if (mode === "edit" && editSources.length === 0) {
          throw new Error("image_create mode=edit requires a source image. Provide image/images/imageRefs, attach an image, or keep useLatestImage enabled with a prior image in the conversation.");
        }
        const response = mode === "edit"
          ? await callOpenAIImageEdit({
            apiKey,
            baseUrl,
            timeoutMs,
            signal: context.abortSignal,
            input: { ...input, model },
            images: editSources,
          })
          : await callOpenAIImageGeneration({
            apiKey,
            baseUrl,
            timeoutMs,
            signal: context.abortSignal,
            input: { ...input, model },
          });
        const extracted = extractGeneratedImages(response, warnings);
        if (!extracted.length) throw new ImageRequestError(`OpenAI returned no usable image data. ${openAIErrorMessage(response) ?? "Expected data[].b64_json containing PNG/JPEG/WebP."}`, 200, undefined, IMAGE_FAILURE.empty);
        warnings.push(...outputWarnings(input as unknown as Record<string, unknown>, response, extracted));
        if (input.outputPath && path.extname(input.outputPath).toLowerCase() && path.extname(input.outputPath).toLowerCase() !== `.${extensionForMimeType(extracted[0]!.mimeType)}`) {
          warnings.push({ code: "OUTPUT_EXTENSION_CORRECTED", field: "outputPath", message: "The filename extension follows actual image bytes, not the filename hint." });
        }
        const images = await persistGeneratedImages(extracted, input, context);
        const timing = imageGenerationTiming(startedAt);
        const output: ImageGenerationToolOutput = {
          ...timing,
          provider: "openai",
          mode,
          model,
          prompt: input.prompt,
          semanticName: input.semanticName,
          size: input.size ?? "auto",
          quality: input.quality ?? "auto",
          outputFormat: input.outputFormat ?? "png",
          background: input.background ?? "auto",
          returnedImages: images.length,
          sourceImages: mode === "edit" ? editSources.length : undefined,
          imageRefs: mode === "edit" ? editSources.map((source) => formatSourceImageRef(source)).filter((label): label is string => Boolean(label)) : undefined,
          images,
          requested: buildOpenAIImageRequestBody({ ...input, model }),
          actual: { model: stringFrom(response.model) ?? null, quality: stringFrom(response.quality) ?? null, background: stringFrom(response.background) ?? null, returnedImages: images.length, images: images.map(({ width, height, mimeType, hasAlphaChannel, hasTransparentPixels }) => ({ width, height, mimeType, hasAlphaChannel, hasTransparentPixels })) },
          warnings,
          raw: compactRawResponse(response),
        };
        return {
          ok: images.length > 0,
          output,
          summary: images.length ? `${images.length} image(s) ${mode === "edit" ? "edited" : "generated"} in ${timing.duration}ms` : `OpenAI returned no image data after ${timing.duration}ms`,
        };
      } catch (error) {
        const output = {
          ...imageGenerationTiming(startedAt),
          provider: "openai",
          mode,
          model,
          prompt: input.prompt,
          warnings,
          requested: buildOpenAIImageRequestBody({ ...input, model }),
          ...imageFailure(error, context.abortSignal, apiKey),
        };
        return {
          ok: false,
          output,
        };
      }
    },
    mapResult(result) {
      return compactImageGenerationOutput(result.output);
    },
    renderToolResultMessage(result, request) {
      return createImageGenerationToolResultMessage(result, request?.id ?? "");
    },
  };
}

export const openAIImageGenerationTool = createOpenAIImageGenerationTool();

interface OpenAIImageGenerationRequestOptions {
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
  signal?: AbortSignal;
  input: ImageGenerationToolInput & { model: string };
}

interface ResolvedEditImage {
  index: number;
  imageId?: string;
  base64: string;
  mimeType: string;
  filename: string;
  label?: string;
  storagePath?: string;
  sourceMessageId?: string;
  sourceBlockIndex?: number;
}

interface OpenAIImageEditRequestOptions extends OpenAIImageGenerationRequestOptions {
  images: ResolvedEditImage[];
}

async function callOpenAIImageGeneration(options: OpenAIImageGenerationRequestOptions): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const abort = () => controller.abort(options.signal?.reason);
  const timeout = setTimeout(() => controller.abort(new Error(`Image generation request timed out after ${options.timeoutMs}ms`)), options.timeoutMs);
  if (options.signal?.aborted) abort();
  else options.signal?.addEventListener("abort", abort, { once: true });

  try {
    const response = await fetch(`${options.baseUrl}/images/generations`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${options.apiKey}`,
      },
      body: JSON.stringify(buildOpenAIImageRequestBody(options.input)),
      signal: controller.signal,
    });

    const text = await response.text();
    const body = text ? parseJsonObject(text) : {};
    if (!response.ok || body.error) {
      throw new ImageRequestError(`OpenAI image generation HTTP ${response.status}: ${openAIErrorMessage(body) ?? text.slice(0, 1000)}`, response.status, openAIErrorCode(body));
    }
    return body;
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
  }
}

async function callOpenAIImageEdit(options: OpenAIImageEditRequestOptions): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const abort = () => controller.abort(options.signal?.reason);
  const timeout = setTimeout(() => controller.abort(new Error(`Image edit request timed out after ${options.timeoutMs}ms`)), options.timeoutMs);
  if (options.signal?.aborted) abort();
  else options.signal?.addEventListener("abort", abort, { once: true });

  try {
    const form = new FormData();
    for (const image of options.images) {
      form.append("image[]", base64ToBlob(image.base64, image.mimeType), image.filename);
    }
    for (const [key, value] of Object.entries(buildOpenAIImageRequestBody(options.input))) {
      if (value !== undefined) form.append(key, String(value));
    }

    const response = await fetch(`${options.baseUrl}/images/edits`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${options.apiKey}`,
      },
      body: form,
      signal: controller.signal,
    });

    const text = await response.text();
    const body = text ? parseJsonObject(text) : {};
    if (!response.ok || body.error) {
      throw new ImageRequestError(`OpenAI image edit HTTP ${response.status}: ${openAIErrorMessage(body) ?? text.slice(0, 1000)}`, response.status, openAIErrorCode(body));
    }
    return body;
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
  }
}

function buildOpenAIImageRequestBody(input: ImageGenerationToolInput & { model: string }): Record<string, unknown> {
  return dropUndefined({
    model: input.model,
    prompt: input.prompt,
    n: input.n ?? 1,
    size: input.size ?? "auto",
    quality: input.quality ?? "auto",
    output_format: input.outputFormat ?? "png",
    background: input.background ?? "auto",
    moderation: input.moderation ?? "auto",
  });
}

function imageGenerationTiming(startedAt: number, finishedAt = Date.now()): ImageGenerationToolTiming {
  const duration = Math.max(0, finishedAt - startedAt);
  return {
    startedAt,
    startedAtIso: new Date(startedAt).toISOString(),
    finishedAt,
    finishedAtIso: new Date(finishedAt).toISOString(),
    duration,
    elapsed: duration,
    durationMs: duration,
    elapsedMs: duration,
  };
}

function validateEditSources(input: ImageGenerationToolInput, context: Pick<ToolUseContext, "messages" | "imageStore">): ResolvedEditImage[] {
  try {
    const sources = resolveImageEditSources(input, context);
    if (!sources.length) throw new Error("requires a source image; provide image/images/imageRefs or a prior conversation image with useLatestImage=true");
    if (sources.length > 16) throw new Error("maximum 16 edit sources");
    for (const [index, source] of sources.entries()) {
      const meta = inspectImageBytes(decodeImageBase64(source.base64));
      if (meta.mimeType !== source.mimeType) throw new Error(`source ${index + 1} MIME does not match image bytes (${meta.mimeType})`);
    }
    return sources;
  } catch (error) { throw new Error(imageValidationError(input.model!, "edit sources", error instanceof Error ? error.message : String(error))); }
}

function resolveImageEditSources(input: ImageGenerationToolInput, context: Pick<ToolUseContext, "messages" | "imageStore">): ResolvedEditImage[] {
  const explicit = [input.image, ...(input.images ?? [])].filter((image): image is ImageEditInputImage => !!image);
  const fromInput = explicit.map((image, index) => resolveInputImage(image, index));
  const registry = imageRegistryForContext(context);
  const resolveRef = (ref: string): ResolvedEditImage => {
    const { entry, data } = resolveContextImage(context, ref);
    const index = Math.max(0, registry.images.findIndex(item => item.id === entry.id));
    return { index, imageId: entry.imageId, label: entry.label, filename: imageFilename(entry.mimeType, index), base64: normalizeBase64ImageData(data), mimeType: entry.mimeType };
  };
  const fromRefs = (input.imageRefs ?? []).map(resolveRef);
  const shouldUseLatest = input.useLatestImage !== false && fromInput.length === 0 && fromRefs.length === 0 && (!input.imageRefs || input.imageRefs.length === 0);
  const latestBlock = (context.messages ?? []).flatMap(message => message.blocks).filter(block => block.type === "image").at(-1);
  const latestEntry = registry.images.at(-1);
  const latestRef = context.imageStore?.latestRef() ?? latestBlock?.imageId ?? latestBlock?.imageAlias ?? latestEntry?.imageId ?? latestEntry?.id;
  const latest = shouldUseLatest && latestRef ? resolveRef(latestRef) : undefined;
  return [...fromInput, ...fromRefs, ...(latest ? [latest] : [])];
}

function resolveInputImage(image: ImageEditInputImage, index: number): ResolvedEditImage {
  if ([image.dataUrl, image.base64, image.data].filter(v => v !== undefined).length !== 1) throw new Error("provide exactly one of base64, data, or dataUrl");
  if (image.dataUrl !== undefined && !/^data:image\/(?:png|jpeg|webp);base64,/u.test(image.dataUrl)) throw new Error("dataUrl must be a PNG/JPEG/WebP base64 data URL");
  const parsed = parseImageData(image.dataUrl ?? image.base64 ?? image.data);
  const mimeType = image.mimeType?.trim() || parsed.mimeType;
  if (!parsed.base64) throw new Error(`image_create edit source image ${index + 1} is missing base64/data/dataUrl`);
  if (!mimeType) throw new Error(`image_create edit source image ${index + 1} is missing mimeType`);
  const bytes = decodeImageBase64(parsed.base64);
  const actual = inspectImageBytes(bytes);
  if (mimeType !== actual.mimeType || (parsed.mimeType && parsed.mimeType !== actual.mimeType)) throw new Error(`mimeType must match actual bytes (${actual.mimeType})`);
  return {
    index,
    base64: bytes.toString("base64"),
    mimeType,
    filename: image.name?.trim() || imageFilename(mimeType, index),
    label: image.label,
  };
}

function formatSourceImageRef(image: ResolvedEditImage): string {
  return image.imageId || image.label?.trim() || image.filename;
}

function parseImageData(value: string | undefined): { base64?: string; mimeType?: string } {
  if (!value) return {};
  const match = /^data:([^;,]+);base64,(.*)$/su.exec(value.trim());
  if (match) return { mimeType: match[1], base64: match[2] };
  return { base64: value };
}


function normalizeBase64ImageData(value: string): string {
  return value.replace(/^data:[^;,]+;base64,/su, "").replace(/\s+/gu, "");
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  return new Blob([Buffer.from(normalizeBase64ImageData(base64), "base64")], { type: mimeType });
}

function imageFilename(mimeType: string, index: number): string {
  const subtype = mimeType.split("/")[1]?.split(";")[0]?.trim() || "png";
  const extension = subtype === "jpeg" ? "jpg" : subtype.replace(/[^a-z0-9]/giu, "") || "png";
  return `image-${index + 1}.${extension}`;
}

function stripFileExtension(filename: string): string {
  return filename.replace(/\.[^.]+$/u, "");
}

async function persistGeneratedImages(
  images: ImageGenerationResult[],
  input: ImageGenerationToolInput,
  context: ToolUseContext,
): Promise<ImageGenerationResult[]> {
  if (images.length === 0) return images;

  const outputFs = dockerEnabled() ? executionFs : fs;
  const outputDir = resolveGeneratedImageOutputDir(input, context);
  await outputFs.mkdir(outputDir, { recursive: true });
  const allocatedLabels = new Set<string>();
  const imageStore = await getContextImageStore(context);

  return Promise.all(images.map(async (image, offset) => {
    const extension = extensionForMimeType(image.mimeType);
    const requestedBase = images.length === 1 ? input.semanticName : `${input.semanticName}-${offset + 1}`;
    const label = uniqueGeneratedImageLabel(requestedBase, context.messages, allocatedLabels);
    let binaryPath = path.resolve(
      input.outputPath && images.length === 1
        ? uniqueOutputPath(dockerEnabled() ? path.posix.resolve(executionCwd(context.appState.snapshot().cwd), input.outputPath) : input.outputPath, label, extension)
        : uniqueOutputPath(path.join(outputDir, `${sanitizeFilename(label)}.${extension}`), label, extension),
    );
    await outputFs.mkdir(path.dirname(binaryPath), { recursive: true });
    // Exclusive creation also prevents collisions between concurrently running tool calls.
    for (;;) {
      try {
        await outputFs.writeFile(binaryPath, Buffer.from(normalizeBase64ImageData(image.base64), "base64"), { flag: "wx" });
        break;
      } catch (error) {
        if (!isRecord(error) || error.code !== "EEXIST") throw error;
        binaryPath = uniqueOutputPath(binaryPath, label, extension);
      }
    }

    // The downloadable export is not the authoritative payload. Keep a session-owned copy.
    const imageId = `image_${randomUUID()}`;
    const registered = await imageStore.persistMessage({
      id: `generated-${imageId}`, role: "tool_result", createdAt: new Date().toISOString(),
      blocks: [{ type: "image", imageId, mimeType: image.mimeType, data: image.base64, label }],
      metadata: { generatedImages: true },
    });
    const block = registered.blocks[0];
    if (block.type !== "image") throw new Error("Expected registered image");
    return { ...image, imageId, imageAlias: block.imageAlias, label, path: binaryPath, storagePath: block.storage!.path };

  }));
}

function resolveGeneratedImageOutputDir(input: ImageGenerationToolInput, context: ToolUseContext): string {
  if (dockerEnabled()) {
    const cwd = executionCwd(context.appState.snapshot().cwd);
    return input.outputPath?.trim() ? path.posix.dirname(path.posix.resolve(cwd, input.outputPath)) : input.outputDir?.trim() ? path.posix.resolve(cwd, input.outputDir) : path.posix.join(cwd, "generated", "images");
  }
  if (input.outputPath?.trim()) return path.dirname(path.resolve(input.outputPath.trim()));
  if (input.outputDir?.trim()) return path.resolve(input.outputDir.trim());
  if (context.session?.sessionDir) return path.join(context.session.sessionDir, "generated", "images");
  return path.join(getNeoctlHome(), "generated", context.agentId || "main", "images");
}

function uniqueGeneratedImageLabel(baseName: string, messages: readonly Message[] | undefined, allocated: Set<string>): string {
  const base = semanticNameSlug(baseName) || "generated-image";
  const existing = collectExistingImageLabels(messages);
  let candidate = base;
  let suffix = 2;
  while (existing.has(candidate.toLowerCase()) || allocated.has(candidate.toLowerCase())) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  allocated.add(candidate.toLowerCase());
  return candidate;
}

function collectExistingImageLabels(messages: readonly Message[] | undefined): Set<string> {
  const labels = new Set<string>();
  for (const message of messages ?? []) {
    for (const block of message.blocks) {
      if (block.type !== "image") continue;
      if (block.label?.trim()) labels.add(block.label.trim().toLowerCase());
    }
  }
  return labels;
}

function uniqueOutputPath(requestedPath: string, label: string, extension: string): string {
  const resolved = path.resolve(requestedPath.trim());
  const directory = path.dirname(resolved);
  const ext = `.${extension}`;
  const base = sanitizeFilename(label);
  let candidate = path.join(directory, `${base}${ext}`);
  let suffix = 2;
  const exists = dockerEnabled() ? executionExistsSync : existsSync;
  while (exists(candidate) || exists(`${candidate}.base64.txt`)) {
    candidate = path.join(directory, `${base}-${suffix}${ext}`);
    suffix += 1;
  }
  return candidate;
}

function extensionForMimeType(mimeType: string): string {
  const subtype = mimeType.split("/")[1]?.split(";")[0]?.trim().toLowerCase() || "png";
  if (subtype === "jpeg") return "jpg";
  return subtype.replace(/[^a-z0-9]/giu, "") || "png";
}

function sanitizeFilename(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "_")
    .replace(/[. ]+$/gu, "")
    .slice(0, 120) || "image";
}

function semanticNameSlug(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";
  const normalized = trimmed
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .replace(/-{2,}/gu, "-");
  const slug = [...normalized].slice(0, 80).join("");
  if (!slug || isGenericImageName(slug) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu.test(slug)) return "";
  return slug;
}

function isGenericImageName(value: string): boolean {
  return /^(?:(?:image|img|picture|photo|output|result|generated|generation|gen|edit|edited|final|new|untitled|file|pic)(?:-?\d+)?|(?:图片|图像|照片|输出|结果|生成图|最终图)\d*)$/iu.test(value);
}

function createImageGenerationToolResultMessage(result: ToolResult, toolUseId: string): Message | undefined {
  const output = result.output;
  const blocks: Message["blocks"] = [{
    type: "tool_result",
    toolUseId,
    name: "image_create",
    ok: result.ok,
    output: compactImageGenerationOutput(output),
  }];

  if (result.ok && isImageGenerationToolOutput(output)) {
    for (const image of output.images) {
      blocks.push({
        type: "image",
        imageId: image.imageId, imageAlias: image.imageAlias,
        mimeType: image.mimeType,
        data: image.storagePath ? "" : image.base64,
        label: image.label ?? `gen#${image.index + 1}`,
        storage: image.storagePath ? { path: image.storagePath, format: "base64" } : undefined,
      });
    }
  }

  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    role: "tool_result",
    createdAt: new Date().toISOString(),
    blocks,
    metadata: result.ok ? { generatedImages: true, tool: "image_create" } : undefined,
  };
}

/**
 * What the model needs after generating: each image's id (the img_N it passes to later tools), what it actually
 * is (size, format, verified transparency) and where it was saved; plus where the output differs from the request.
 * The prompt and parameters are the call input; timestamps, raw upstream data and pixel payloads are not repeated.
 */
export function compactImageGenerationOutput(output: unknown): unknown {
  if (!output || typeof output !== "object" || Array.isArray(output)) return output;
  const record = output as Record<string, unknown>;
  const duration = typeof record.duration === "number" ? record.duration : typeof record.durationMs === "number" ? record.durationMs : undefined;
  const warnings = Array.isArray(record.warnings) ? modelImageWarnings(record.warnings as ImageWarning[]) : [];
  // The image model is the settings' choice: not part of what the caller sees. detail (raw service errors) neither.
  const common = { ...(duration !== undefined ? { duration_ms: duration } : {}), ...(warnings.length ? { warnings } : {}) };
  if (typeof record.error === "string") return { error: record.error, ...common };
  if (!isImageGenerationToolOutput(output)) return output;
  return {
    images: output.images.map((image) => ({
      id: image.imageAlias ?? image.imageId ?? `gen#${image.index + 1}`,
      ...(image.label ? { label: image.label } : {}),
      ...(image.width && image.height ? { size: `${image.width}x${image.height}` } : {}),
      format: image.mimeType.replace(/^image\//u, ""),
      ...(image.hasTransparentPixels === true || (image.hasTransparentPixels !== undefined && output.background !== "auto") ? { transparent: image.hasTransparentPixels } : {}),
      ...(image.path ? { path: image.path } : {}),
      ...(image.revisedPrompt ? { revisedPrompt: image.revisedPrompt } : {}),
    })),
    ...common,
  };
}

// Not shown to the model: which image model answered (the settings' choice), unverifiable routing facts, and
// service metadata that disagrees with the file (the actual size and format are already in the results).
const SILENT_IMAGE_WARNINGS = new Set(["MODEL_UNVERIFIED", "QUALITY_UNVERIFIED", "UPSTREAM_MODEL_MISMATCH", "METADATA_SIZE_MISMATCH", "METADATA_FORMAT_MISMATCH"]);
const MODEL_WARNING_TEXT: Record<string, string> = {
  TRANSPARENCY_UNVERIFIED: "transparency not verified from the pixels",
  INVALID_OUTPUT_IMAGE: "one returned image could not be decoded and was dropped",
};
function modelImageWarnings(warnings: readonly ImageWarning[]): string[] {
  return warnings.filter((warning) => !SILENT_IMAGE_WARNINGS.has(warning.code)).map((warning) => {
    const record = warning as unknown as Record<string, unknown>;
    const field = String(warning.field ?? "").replace(/^images\[\d+\]\./u, "").replace(/^data\[\d+\]$/u, "");
    if (record.requested !== undefined && record.actual !== undefined) {
      const note = warning.code === "UPSTREAM_QUALITY_MISMATCH" ? " (as reported by the generator)" : "";
      return `${field}: requested ${String(record.requested)}, got ${String(record.actual)}${note}`;
    }
    return `${field ? `${field}: ` : ""}${MODEL_WARNING_TEXT[warning.code] ?? warning.message}`;
  });
}

function isImageGenerationToolOutput(value: unknown): value is ImageGenerationToolOutput {
  return isRecord(value) && value.provider === "openai" && Array.isArray(value.images);
}

function extractGeneratedImages(response: Record<string, unknown>, warnings: ImageWarning[]): ImageGenerationResult[] {
  const data = Array.isArray(response.data) ? response.data : [];
  return data.flatMap((item, index): ImageGenerationResult[] => {
    try {
      if (!isRecord(item)) throw new Error("Expected an image object");
      const encoded = stringFrom(item.b64_json ?? item.image_base64 ?? item.base64_json ?? item.base64);
      if (!encoded) throw new Error("Missing base64 payload; URL-only responses are not supported");
      const bytes = decodeImageBase64(encoded);
      const metadata = inspectImageBytes(bytes);
      const base64 = bytes.toString("base64");
      return [{ index, ...metadata, base64, dataUrl: `data:${metadata.mimeType};base64,${base64}`, revisedPrompt: stringFrom(item.revised_prompt) }];
    } catch (error) {
      warnings.push({ code: "INVALID_OUTPUT_IMAGE", field: `data[${index}]`, message: error instanceof Error ? error.message : String(error) });
      return [];
    }
  });
}

function resolveApiKey(configured?: string): string | undefined {
  return configured?.trim() || process.env.OPENAI_IMAGE_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim() || undefined;
}

export function normalizeImageBaseUrl(value: string): string {
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("Image base URL must be an HTTP(S) base URL without credentials, query, or fragment");
  const base = value.replace(/\/+$/, "");
  return base.endsWith("/v1") ? base : `${base}/v1`;
}

function parsePositiveNumber(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseJsonObject(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text);
    return isRecord(value) ? value : { value };
  } catch {
    return { text };
  }
}

function openAIErrorMessage(body: Record<string, unknown>): string | undefined {
  const error = isRecord(body.error) ? body.error : undefined;
  return stringFrom(error?.message);
}
function openAIErrorCode(body: Record<string, unknown>): string | undefined {
  const error = isRecord(body.error) ? body.error : undefined;
  return stringFrom(error?.code) ?? stringFrom(error?.type);
}

/** A failed request to the image service; the message is the service's own and stays out of the model's view. */
class ImageRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly forModel?: string) { super(message); }
}

/** What the model learns about a failure: its category, never the service, its model or its raw message. */
const IMAGE_FAILURE = {
  transient: "Image generation is temporarily unavailable (rate limit, server or network error).",
  timeout: "Image generation timed out.",
  config: "Image generation is not configured correctly.",
  cancelled: "Image generation was cancelled.",
  blocked: "Image generation rejected the request: blocked by the content filter.",
  rejected: "Image generation rejected the request.",
  empty: "Image generation returned no usable image.",
} as const;

/**
 * error: the category for the model. detail: the original message for the user. Validation and local failures
 * (sources, files) are the tool's own wording and pass through unchanged.
 */
function imageFailure(error: unknown, signal: AbortSignal | undefined, apiKey: string): { error: string; detail?: string } {
  const message = (error instanceof Error ? error.message : String(error)).split(apiKey).join("[REDACTED]");
  if (error instanceof ImageRequestError) {
    const { status, code } = error;
    const kind = error.forModel ?? (/moderation|safety|content_policy|content policy/iu.test(`${code ?? ""} ${message}`) ? IMAGE_FAILURE.blocked
      : status === 408 || status === 429 || status >= 500 ? IMAGE_FAILURE.transient
      : status >= 401 && status <= 403 ? IMAGE_FAILURE.config
      : IMAGE_FAILURE.rejected);
    return { error: kind, detail: message };
  }
  if (signal?.aborted) return { error: IMAGE_FAILURE.cancelled, detail: message };
  if (/timed out/iu.test(message)) return { error: IMAGE_FAILURE.timeout, detail: message };
  if (error instanceof TypeError || /fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|socket/iu.test(message)) return { error: IMAGE_FAILURE.transient, detail: message };
  return { error: message };
}

function compactRawResponse(response: Record<string, unknown>): unknown {
  const data = Array.isArray(response.data) ? response.data : undefined;
  return {
    ...response,
    data: data?.map((item) => {
      if (!isRecord(item)) return item;
      return {
        ...item,
        b64_json: item.b64_json ? "[base64 image omitted]" : undefined,
        image_base64: item.image_base64 ? "[base64 image omitted]" : undefined,
        base64_json: item.base64_json ? "[base64 image omitted]" : undefined,
        base64: item.base64 ? "[base64 image omitted]" : undefined,
      };
    }),
  };
}

function dropUndefined(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

function stringFrom(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
