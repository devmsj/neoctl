import { PromptConfigStore } from "./prompt-config.js";
import { executionExistsSync as existsSync, executionFs, executionReadFileSync as readFileSync } from "../execution/filesystem.js";
import { join, resolve } from "node:path";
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
  omitProjectMemory?: boolean;
}

export interface UserContext {
  /** @deprecated Runtime time is supplied by the query loop, not user context. */
  currentDate?: string;
  projectMemory?: string;
  memoryFiles?: string[];
  workspaceMemory?: { path: string; content: string }[];
}

export interface SystemContext {
  cwd: string;
  platform: NodeJS.Platform;
  sessionDir?: string;
}

export interface ProjectMemoryDocument {
  name: string;
  path: string;
  content: string;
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
  memoryFileNames?: readonly string[];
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
    // Omitted memory is not read at all (workspace sessions read their paths' documents themselves).
    const userContext = input.omitProjectMemory ? {} : await this.getUserContext(cwd);
    const sessionDir = input.toolUseContext?.session?.sessionDir;
    const systemContext = this.getSystemContext(cwd, sessionDir ? resolve(sessionDir) : undefined);

    return { systemPrompt, promptSections, userContext, systemContext };
  }

  private async getUserContext(cwd: string): Promise<UserContext> {
    const memory = await readProjectMemory(cwd, this.options.memoryFileNames ?? DEFAULT_MEMORY_FILE_NAMES);
    return {
      ...(memory.content ? { projectMemory: memory.content, memoryFiles: memory.files } : {}),
    };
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

export const DEFAULT_MEMORY_FILE_NAMES = [
  "AGENTS.md",
  "AGENT.md",
  "CLAUDE.md",
  "GEMINI.md",
  ".cursorrules",
  ".windsurfrules",
  ".agent/memory.md",
  ".codex/memory.md",
  ".github/copilot-instructions.md",
];

export function readProjectMemoryDocuments(cwd: string, memoryFileNames: readonly string[] = DEFAULT_MEMORY_FILE_NAMES): ProjectMemoryDocument[] {
  const documents: ProjectMemoryDocument[] = [];
  for (const name of memoryFileNames) {
    const path = join(cwd, name);
    if (!existsSync(path)) continue;
    const content = readFileSync(path, "utf8").trim();
    if (!content) continue;
    documents.push({ name, path, content });
  }
  return documents;
}

/**
 * Same documents as readProjectMemoryDocuments, read concurrently without blocking the event loop. With the container
 * backend every probe is a round trip to the container, so a synchronous probe per candidate name stalls the server.
 */
export async function readProjectMemoryDocumentsAsync(cwd: string, memoryFileNames: readonly string[] = DEFAULT_MEMORY_FILE_NAMES): Promise<ProjectMemoryDocument[]> {
  const contents = await Promise.all(memoryFileNames.map(async (name) => {
    const path = join(cwd, name);
    try { return { name, path, content: (await executionFs.readFile(path, "utf8")).trim() }; }
    catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code === "ENOENT" || code === "ENOTDIR") return undefined;
      throw error;
    }
  }));
  return contents.filter((document): document is ProjectMemoryDocument => !!document?.content);
}

async function readProjectMemory(cwd: string, memoryFileNames: readonly string[]): Promise<{ content?: string; files?: string[] }> {
  const documents = await readProjectMemoryDocumentsAsync(cwd, memoryFileNames);
  const parts = documents.map((document) => `### ${document.name}\n${document.content}`);
  const files = documents.map((document) => document.path);
  return parts.length ? { content: parts.join("\n\n"), files } : {};
}

function formatAppPromptSectionName(title: string | undefined): string {
  return title ? `Application Prompt: ${title}` : "Application Prompt";
}
