import { PromptConfigStore } from "./prompt-config.js";
import { resolve } from "node:path";
import type { AppPromptStore } from "../app/app-prompt.js";
import type { ToolUseContext } from "../tools/tool.js";
import type { Message } from "../types/messages.js";
import {
  buildDefaultSystemPromptSections,
  buildEffectiveSystemPrompt,
  type EffectiveSystemPromptOptions,
  type PromptSection,
} from "./prompts.js";

export interface ContextBuildInput extends EffectiveSystemPromptOptions {
  agentId: string;
  messages: readonly Message[];
  cwd?: string;
  enabledTools?: readonly string[];
  toolUseContext?: ToolUseContext;
}

/** Entries a context manager adds to the user context message; the default manager adds none. */
export interface UserContext {
  /** @deprecated Runtime time is supplied by the query loop, not user context. */
  currentDate?: string;
  [key: string]: unknown;
}

export interface SystemContext {
  cwd: string;
  platform: NodeJS.Platform;
  sessionDir?: string;
}

export interface RuntimeContext {
  systemPrompt: string;
  promptSections: PromptSection[];
  userContext: UserContext;
  systemContext: SystemContext;
}

export interface ContextManager {
  build(input: ContextBuildInput): Promise<RuntimeContext>;
}

export interface DefaultContextManagerOptions {
  /** File-backed global baseline; provide an isolated store for embedded runtimes/tests. */
  promptConfigStore?: PromptConfigStore;
  cwd?: string;
  /** @deprecated Kept for source compatibility; the query loop supplies current time. */
  currentDate?: () => string;
}

export interface AppPromptContextManagerOptions {
  sectionName?: string;
  cacheStable?: boolean;
}

export class AdditionalPromptContextManager implements ContextManager {
  private sections: PromptSection[];

  constructor(
    private readonly base: ContextManager,
    sections: readonly PromptSection[] = [],
  ) {
    this.sections = normalizeAdditionalPromptSections(sections);
  }

  setSections(sections: readonly PromptSection[]): void {
    this.sections = normalizeAdditionalPromptSections(sections);
  }

  async build(input: ContextBuildInput): Promise<RuntimeContext> {
    const runtimeContext = await this.base.build(input);
    if (this.sections.length === 0) return runtimeContext;
    const enabled = new Set(input.enabledTools ?? []);
    const promptSections = [...runtimeContext.promptSections, ...this.sections.filter((section) => section.requiresTools?.every((name) => enabled.has(name)) ?? true)];
    return {
      ...runtimeContext,
      promptSections,
      systemPrompt: buildEffectiveSystemPrompt(promptSections, input),
    };
  }
}

function normalizeAdditionalPromptSections(sections: readonly PromptSection[]): PromptSection[] {
  return sections
      .filter((section) => section.name.trim() && section.content.trim())
      .map((section) => ({ ...section, name: section.name.trim(), content: section.content.trim() }));
}

export class DefaultContextManager implements ContextManager {
  private readonly cwd: string;
  private readonly promptConfigStore: PromptConfigStore;
  private systemContextCache?: { cwd: string; sessionDir?: string; value: SystemContext };

  constructor(private readonly options: DefaultContextManagerOptions = {}) {
    this.cwd = resolve(options.cwd ?? process.cwd());
    this.promptConfigStore = options.promptConfigStore ?? new PromptConfigStore();
  }

  async build(input: ContextBuildInput): Promise<RuntimeContext> {
    const cwd = resolve(input.cwd ?? this.cwd);
    const promptSections = [
      ...buildDefaultSystemPromptSections(input.enabledTools ?? [], (await this.promptConfigStore.read()).content),
      {
        name: "Runtime",
        cacheStable: false,
        content: `agentId=${input.agentId}`,
      },
    ];

    const systemPrompt = buildEffectiveSystemPrompt(promptSections, input);
    // Project instruction files are not read for the model.
    const userContext: UserContext = {};
    const sessionDir = input.toolUseContext?.session?.sessionDir;
    const systemContext = this.getSystemContext(cwd, sessionDir ? resolve(sessionDir) : undefined);

    return { systemPrompt, promptSections, userContext, systemContext };
  }

  private getSystemContext(cwd: string, sessionDir?: string): SystemContext {
    const cached = this.systemContextCache;
    if (cached?.cwd === cwd && cached.sessionDir === sessionDir) return cached.value;
    const value: SystemContext = {
      cwd,
      platform: process.platform,
      ...(sessionDir ? { sessionDir } : {}),
    };
    this.systemContextCache = { cwd, sessionDir, value };
    return value;
  }
}

export class NoopContextManager extends DefaultContextManager {}

export class AppPromptContextManager implements ContextManager {
  constructor(
    private readonly base: ContextManager,
    private readonly appPromptStore: AppPromptStore,
    private readonly options: AppPromptContextManagerOptions = {},
  ) {}

  async build(input: ContextBuildInput): Promise<RuntimeContext> {
    const runtimeContext = await this.base.build(input);
    const activePrompt = this.appPromptStore.getAppPrompt();
    if (!activePrompt) return runtimeContext;
    const promptSections = [
      ...runtimeContext.promptSections,
      {
        name: this.options.sectionName ?? formatAppPromptSectionName(activePrompt.title),
        cacheStable: this.options.cacheStable ?? false,
        content: activePrompt.content,
      },
    ];
    return {
      ...runtimeContext,
      promptSections,
      systemPrompt: buildEffectiveSystemPrompt(promptSections, input),
    };
  }
}

function formatAppPromptSectionName(title: string | undefined): string {
  return title ? `Application Prompt: ${title}` : "Application Prompt";
}
