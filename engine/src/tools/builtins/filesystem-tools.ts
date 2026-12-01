import { readArchivedUserMessage } from "../../session/user-message-archive.js";
import { executionFs as fs } from "../../execution/filesystem.js";
import path from "node:path";
import type { Tool, ToolResult, ToolUseContext } from "../tool.js";
import { resolveToolResultBudget } from "../runtime-input.js";

export interface ReadFileToolInput {
  path: string;
  offset: number;
  limit: number;
}

export interface ListDirectoryToolInput {
  path?: string;
  recursive: boolean;
  includeHidden: boolean;
  maxEntries: number;
  maxDepth?: number;
  exclude: string[];
}

export const readFileTool: Tool<ReadFileToolInput> = {
  name: "file_read",
  description: "Read a text file by line range. Use offset and limit to inspect specific locations without loading the whole file. Content lines are `N<TAB>text`; the line number and tab are not part of the file. Continue after endLine when endLine < totalLines.",
  inputSchema: {
    type: "object",
    properties: {
      description: { type: "string", description: "Optional model-facing reason for this read request. Ignored by the tool." },
      path: { type: "string", description: "Absolute or cwd-relative file path to read." },
      offset: { type: "integer", description: "1-based starting line. Defaults to 1." },
      limit: { type: "integer", description: "Number of lines to return, 1-500. Defaults to 120." },
    },
    required: ["path"],
    additionalProperties: false,
  },
  metadata: {
    readOnly: true,
    concurrent: true,
    visible: true,
    searchHint: "read a file line range",
    ignoreUnknownInputProperties: true,
  },
  validate(input) {
    const record = input as Partial<ReadFileToolInput>;
    return {
      path: record.path ?? "",
      offset: record.offset ?? 1,
      limit: record.limit ?? 120,
    };
  },
  validateInput(input) {
    if (!input.path.trim()) return { ok: false, message: "read.path cannot be empty" };
    if (!Number.isInteger(input.offset) || input.offset < 1) return { ok: false, message: "read.offset must be a positive integer" };
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 500) {
      return { ok: false, message: "read.limit must be between 1 and 500" };
    }
    return { ok: true, value: input };
  },
  isConcurrencySafe() {
    return true;
  },
  async call(input, context) {
    if (input.path.startsWith("neo://session/")) return readArchivedUserMessage(input, context);
    const root = workingDirectory(context);
    const target = resolveTarget(root, input.path);
    const stat = await fs.stat(target).catch(() => undefined);
    if (!stat) return { ok: false, output: { error: `read.path does not exist: ${target}` } };
    if (!stat.isFile()) return { ok: false, output: { error: `read.path is not a file: ${target}` } };
    if (stat.size > 8 * 1024 * 1024) {
      return { ok: false, output: { error: `read.path is too large to read directly: ${stat.size} bytes`, path: target, size: stat.size } };
    }

    const buffer = await fs.readFile(target);
    if (looksBinary(buffer)) {
      return { ok: false, output: { error: "read.path appears to be binary; use list/grep metadata instead", path: target, size: stat.size } };
    }

    const text = buffer.toString("utf8").replace(/^\uFEFF/, "");
    const lines = text.split(/\r\n|\n|\r/);
    const totalLines = lines.length === 1 && lines[0] === "" ? 0 : lines.length;
    const startIndex = Math.min(Math.max(0, input.offset - 1), totalLines);
    const endIndex = Math.min(totalLines, startIndex + input.limit);
    const selected = lines.slice(startIndex, endIndex);
    const output: ReadFileOutput = {
      path: target,
      startLine: selected.length ? startIndex + 1 : undefined,
      endLine: selected.length ? startIndex + selected.length : undefined,
      totalLines,
      content: selected.map((line, index) => `${startIndex + index + 1}\t${line}`).join("\n"),
    };
    return { ok: true, output, summary: selected.length ? `lines ${output.startLine}-${output.endLine} of ${totalLines}` : `0 lines of ${totalLines}` };
  },
  mapResult(result, request) {
    const target = (request.input as { path?: unknown } | undefined)?.path;
    if (typeof target === "string" && target.startsWith("neo://session/")) return result.output;
    return fitReadOutput(result.output, resolveToolResultBudget(request.input, this));
  },
};

/** Lines are `N<TAB>text`; the range is endLine/totalLines, so callers continue with offset=endLine+1. */
export interface ReadFileOutput {
  path: string;
  startLine?: number;
  endLine?: number;
  totalLines: number;
  content: string;
}

const READ_LINE_MAX_CHARS = 2000;

/** Keep whole lines within the effective budget instead of replacing the read with a persisted preview. */
function fitReadOutput(output: unknown, budget: number): unknown {
  if (!isReadOutput(output) || output.startLine === undefined) return output;
  if (JSON.stringify(output).length <= budget) return output;
  const lines = output.content.split("\n").map((line) => {
    const tab = line.indexOf("\t");
    const text = line.slice(tab + 1);
    return text.length > READ_LINE_MAX_CHARS ? `${line.slice(0, tab + 1 + READ_LINE_MAX_CHARS)}…[+${text.length - READ_LINE_MAX_CHARS} chars]` : line;
  });
  const overhead = JSON.stringify({ ...output, content: "" }).length + 16;
  let used = overhead;
  let count = 0;
  for (const line of lines) {
    const cost = JSON.stringify(line).length - 1;
    if (count > 0 && used + cost > budget) break;
    used += cost;
    count += 1;
  }
  return { ...output, endLine: output.startLine + count - 1, content: lines.slice(0, count).join("\n") };
}

function isReadOutput(value: unknown): value is ReadFileOutput {
  return !!value && typeof value === "object" && typeof (value as ReadFileOutput).content === "string" && typeof (value as ReadFileOutput).totalLines === "number";
}

export const listDirectoryTool: Tool<ListDirectoryToolInput> = {
  name: "file_list",
  description: "List a file or directory. Recursive listings are bounded and skip heavy directories by default; use exclude/maxDepth to control scope. Each entry is one line relative to path: two spaces of indent per depth, directories end with \"/\", files show their size.",
  inputSchema: {
    type: "object",
    properties: {
      description: { type: "string", description: "Optional model-facing reason for this list request. Ignored by the tool." },
      path: { type: "string", description: "Absolute or cwd-relative file/directory path. Defaults to current working directory." },
      recursive: { type: "boolean", description: "Recursively inventory descendants. Defaults to false." },
      includeHidden: { type: "boolean", description: "Include dotfiles and hidden-looking names. Defaults to false." },
      maxEntries: { type: "integer", description: "Maximum entries to return, 1-500. Defaults to 120." },
      maxDepth: { type: "integer", description: "Maximum recursive depth below the target directory. 0 means only direct children. Defaults to 4 when recursive, 0 otherwise." },
      exclude: {
        type: "array",
        items: { type: "string" },
        description: "Directory or file name/path fragments to skip. Defaults to heavy directories such as .git, node_modules, dist, build, coverage.",
      },
    },
    additionalProperties: false,
  },
  metadata: {
    readOnly: true,
    concurrent: true,
    visible: true,
    searchHint: "list directory entries and file counts",
    ignoreUnknownInputProperties: true,
  },
  mapResult(result, request) {
    return shrinkDirectoryOutputForTransport(result.output, resolveToolResultBudget(request.input, this));
  },
  validate(input) {
    const record = input as Partial<ListDirectoryToolInput>;
    return {
      path: record.path,
      recursive: record.recursive ?? false,
      includeHidden: record.includeHidden ?? false,
      maxEntries: record.maxEntries ?? 120,
      maxDepth: record.maxDepth,
      exclude: record.exclude ?? DEFAULT_LIST_EXCLUDES,
    };
  },
  validateInput(input) {
    if (input.path !== undefined && !input.path.trim()) return { ok: false, message: "list.path cannot be empty" };
    if (!Number.isInteger(input.maxEntries) || input.maxEntries < 1 || input.maxEntries > 500) {
      return { ok: false, message: "list.maxEntries must be between 1 and 500" };
    }
    if (input.maxDepth !== undefined && (!Number.isInteger(input.maxDepth) || input.maxDepth < 0 || input.maxDepth > 50)) {
      return { ok: false, message: "list.maxDepth must be between 0 and 50" };
    }
    if (input.exclude.some((entry) => !entry.trim())) return { ok: false, message: "list.exclude entries cannot be empty" };
    return { ok: true, value: input };
  },
  isConcurrencySafe() {
    return true;
  },
  async call(input, context) {
    const root = workingDirectory(context);
    const target = resolveTarget(root, input.path ?? ".");
    const stat = await fs.stat(target).catch(() => undefined);
    if (!stat) return { ok: false, output: { error: `list.path does not exist: ${target}` } };

    if (stat.isFile()) {
      return {
        ok: true,
        output: { path: target, type: "file", size: stat.size, mtime: stat.mtime.toISOString(), extension: path.extname(target) || undefined },
        summary: "file",
      };
    }

    if (!stat.isDirectory()) {
      return { ok: false, output: { error: `list.path is not a regular file or directory: ${target}` } };
    }

    return listDirectory(target, input);
  },
};

async function listDirectory(target: string, input: ListDirectoryToolInput): Promise<ToolResult> {
  const entries: string[] = [];
  const extensionCounts = new Map<string, number>();
  const excludedCounts = new Map<string, number>();
  const maxDepth = input.maxDepth ?? (input.recursive ? 4 : 0);
  const exclude = input.exclude.length ? input.exclude : DEFAULT_LIST_EXCLUDES;
  let totalFiles = 0;
  let totalDirectories = 0;
  let truncated = false;

  const visit = async (dir: string, depth: number): Promise<void> => {
    const children = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    children.sort(compareDirectoryEntries);

    for (const child of children) {
      if (!input.includeHidden && child.name.startsWith(".")) continue;
      const fullPath = path.join(dir, child.name);
      const excludedBy = findExcludeMatch(target, fullPath, child.name, exclude);
      if (excludedBy) {
        excludedCounts.set(excludedBy, (excludedCounts.get(excludedBy) ?? 0) + 1);
        continue;
      }
      const childStat = await fs.stat(fullPath).catch(() => undefined);
      if (!childStat) continue;

      if (child.isDirectory()) totalDirectories += 1;
      if (child.isFile()) {
        totalFiles += 1;
        const extension = path.extname(child.name).toLowerCase() || "[no extension]";
        extensionCounts.set(extension, (extensionCounts.get(extension) ?? 0) + 1);
      }

      if (entries.length < input.maxEntries) {
        entries.push(formatListEntry(child.name, depth, child.isDirectory() ? "directory" : child.isFile() ? "file" : "other", childStat.size));
      } else {
        truncated = true;
      }

      if (input.recursive && child.isDirectory() && depth < maxDepth) await visit(fullPath, depth + 1);
    }
  };

  await visit(target, 0);

  const sortedCounts = (counts: Map<string, number>) => Object.fromEntries([...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])));
  const output: DirectoryOutput = { path: target, type: "directory", files: totalFiles, dirs: totalDirectories, entries };
  if (truncated) output.truncated = true;
  if (excludedCounts.size) output.excluded = sortedCounts(excludedCounts);
  if (input.recursive && extensionCounts.size) output.extensions = sortedCounts(extensionCounts);
  return { ok: true, output, summary: `${totalFiles} file(s), ${totalDirectories} directory(s)${truncated ? ", truncated" : ""}` };
}

/** One line per entry: two spaces per depth, directories end with "/", files carry a size after two spaces. */
function formatListEntry(name: string, depth: number, type: "directory" | "file" | "other", size: number): string {
  const indent = "  ".repeat(depth);
  if (type === "directory") return `${indent}${name}/`;
  return type === "file" ? `${indent}${name}  ${formatByteSize(size)}` : `${indent}${name}`;
}

function formatByteSize(size: number): string {
  if (size < 1024) return `${size}B`;
  const units = ["KB", "MB", "GB"];
  let value = size / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10}${units[unit]}`;
}

const DEFAULT_LIST_EXCLUDES = [
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  ".vite",
  ".cache",
  ".idea",
  ".vscode",
  ".agent-tasks",
];

function workingDirectory(context: ToolUseContext): string {
  const snapshot = context.appState.snapshot();
  return path.resolve(snapshot.cwd ?? process.cwd());
}

function resolveTarget(root: string, targetPath: string): string {
  return path.isAbsolute(targetPath) ? path.normalize(targetPath) : path.resolve(root, targetPath);
}

function findExcludeMatch(root: string, fullPath: string, name: string, exclude: readonly string[]): string | undefined {
  const relative = path.relative(root, fullPath).split(path.sep).join("/");
  return exclude.find((entry) => {
    const normalized = entry.replace(/\\/g, "/").replace(/\/+$/, "");
    return name === normalized || relative === normalized || relative.startsWith(`${normalized}/`) || relative.includes(`/${normalized}/`);
  });
}

function compareDirectoryEntries(left: { isDirectory(): boolean; isFile(): boolean; name: string }, right: { isDirectory(): boolean; isFile(): boolean; name: string }): number {
  return entrySortRank(left) - entrySortRank(right) || left.name.localeCompare(right.name);
}

function entrySortRank(entry: { isDirectory(): boolean; isFile(): boolean; name: string }): number {
  const typeRank = entry.isDirectory() ? 0 : entry.isFile() ? 2 : 3;
  const hiddenRank = entry.name.startsWith(".") ? 1 : 0;
  return typeRank + hiddenRank;
}

function shrinkDirectoryOutputForTransport(output: unknown, maxChars: number): unknown {
  if (!isDirectoryOutput(output)) return output;
  if (JSON.stringify(output).length <= maxChars) return output;
  const compacted: DirectoryOutput = { ...output, truncated: true, entries: [] };
  let used = JSON.stringify(compacted).length;
  for (const entry of output.entries) {
    const cost = JSON.stringify(entry).length + 1;
    if (used + cost > maxChars) break;
    compacted.entries.push(entry);
    used += cost;
  }
  return compacted;
}

function isDirectoryOutput(output: unknown): output is DirectoryOutput {
  return typeof output === "object" && output !== null && (output as Partial<DirectoryOutput>).type === "directory" && Array.isArray((output as Partial<DirectoryOutput>).entries);
}

function looksBinary(buffer: Buffer): boolean {
  const sampleLength = Math.min(buffer.length, 4096);
  for (let index = 0; index < sampleLength; index += 1) {
    if (buffer[index] === 0) return true;
  }
  return false;
}

export interface DirectoryOutput {
  path: string;
  type: "directory";
  files: number;
  dirs: number;
  entries: string[];
  truncated?: true;
  excluded?: Record<string, number>;
  extensions?: Record<string, number>;
}
