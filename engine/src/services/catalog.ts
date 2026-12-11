import { DEFAULT_OPENAI_IMAGE_MODEL, IMAGE_MODELS } from "../tools/builtins/image-capabilities.js";

/**
 * Optional services behind a capability (image generation, web search). Data only: configuration, validation,
 * routing and the settings UI read it; ./runtime.ts holds the implementations. A new service is one entry here
 * plus one implementation there.
 */
export type ServiceCapability = "image" | "search";
export interface ServiceInfo {
  id: string;
  label: string;
  /** Connection protocol the service calls through, routed by the priority list via its model. */
  protocol?: "openai" | "anthropic";
  /** Calls with the key of a connection chosen in the service settings, without a model (a plain search API). */
  usesConnection?: boolean;
  /** Models the service accepts (image services). Absent with a protocol: any general model on that protocol. */
  models?: readonly string[];
  defaultModel?: string;
  /** Other ids accepted in settings. */
  aliases?: readonly string[];
}

export const CAPABILITY_SERVICES: Readonly<Record<ServiceCapability, readonly ServiceInfo[]>> = {
  image: [
    { id: "openai-images", label: "OpenAI Images", protocol: "openai", models: IMAGE_MODELS, defaultModel: DEFAULT_OPENAI_IMAGE_MODEL },
  ],
  search: [
    { id: "openai", label: "OpenAI", protocol: "openai", aliases: ["gpt"] },
    { id: "claude", label: "Claude", protocol: "anthropic", aliases: ["anthropic"] },
    { id: "deepseek", label: "DeepSeek", usesConnection: true },
    { id: "exa", label: "Exa" },
  ],
};

export function findService(capability: ServiceCapability, id: string | undefined): ServiceInfo | undefined {
  const key = id?.trim().toLowerCase();
  return key ? CAPABILITY_SERVICES[capability].find(s => s.id === key || s.aliases?.includes(key)) : undefined;
}

/** Every model some image service accepts: these are image models, never chat models. */
export const IMAGE_SERVICE_MODELS: readonly string[] = [...new Set(CAPABILITY_SERVICES.image.flatMap(s => s.models ?? []))];

/** The image service accepting `model`, if any. */
export function imageServiceForModel(model: string): ServiceInfo | undefined {
  return CAPABILITY_SERVICES.image.find(s => s.models?.includes(model.trim()));
}
