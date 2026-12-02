import { dockerEnabled } from "../../execution/docker.js";
import { executionLaunch } from "../../execution/process.js";
import { spawn } from "node:child_process";
import { executionFs as fs } from "../../execution/filesystem.js";
import path from "node:path";
import type { Tool, ToolResult, ToolUseContext } from "../tool.js";
import { resolveToolResultBudget } from "../runtime-input.js";
import { resolveBundledRipgrepBinary } from "./ripgrep-binary.js";

export interface GrepToolInput {
  query: string;
  path?: string;
  glob?: string[];
  caseMode: "smart" | "sensitive" | "insensitive";
  fixedStrings: boolean;
  includeHidden: boolean;
  contextLines: number;
  maxResults: number;
  maxColumns: number;
}

/** One file's hits in ripgrep order: `N:text` for a match, `N-text` for a context line. */
export interface GrepFileResult {
  file: string;
  lines: string[];
}

export interface GrepToolOutput {
  query: string;
  /** Search root; every `files[].file` is relative to it. */
  path: string;
  matches: number;
  truncated?: true;
  files: GrepFileResult[];
  errors?: string[];
}

export const grepTool: Tool<GrepToolInput> = {
  name: "file_search",
  description: "Grep files with the bundled ripgrep binary. Accepts absolute paths and cwd-relative paths. It does not exclude heavy directories by default; pass explicit negated glob filters such as !node_modules/** when you want to skip them. Results are grouped by file (relative to path); each line is `N:text` for a match or `N-text` for context.",
  inputSchema: {
    type: "object",
    properties: {
      description: { type: "string", description: "Optional model-facing reason for this grep request. Ignored by the tool." },
      query: { type: "string", description: "Regex pattern or literal text to look for." },
      path: { type: "string", description: "Absolute or cwd-relative file/directory to grep. Defaults to the current working directory." },
      glob: {
        type: "array",
        items: { type: "string" },
        description: "Optional ripgrep glob filters such as src/**/*.ts, !dist/**, or !node_modules/**.",
      },
      caseMode: { type: "string", enum: ["smart", "sensitive", "insensitive"], description: "Case handling mode." },
      fixedStrings: { type: "boolean", description: "Treat query as literal text instead of a regex." },
      includeHidden: { type: "boolean", description: "Include hidden files and directories while still respecting ignore files." },
      contextLines: { type: "integer", description: "Number of context lines around each match, 0-5." },
      maxResults: { type: "integer", description: "Maximum total matches to return, 1-200." },
      maxColumns: { type: "integer", description: "Maximum line width before ripgrep truncates a line, 80-1000." },
    },
    required: ["query"],
    additionalProperties: false,
  },
  metadata: {
    readOnly: true,
    concurrent: true,
    visible: true,
    searchHint: "grep files with bundled ripgrep",
    ignoreUnknownInputProperties: true,
  },
  mapResult(result, request) {
    return fitGrepOutput(result.output, resolveToolResultBudget(request.input, this));
  },
  validate(input) {
    const record = input as Partial<GrepToolInput>;
    return {
      query: record.query ?? "",
      path: record.path,
      glob: record.glob,
      caseMode: record.caseMode ?? "smart",
      fixedStrings: record.fixedStrings ?? false,
      includeHidden: record.includeHidden ?? false,
      contextLines: record.contextLines ?? 0,
      maxResults: record.maxResults ?? 50,
      maxColumns: record.maxColumns ?? 300,
    };
  },
  validateInput(input) {
    if (!input.query.trim()) return { ok: false, message: "grep.query cannot be empty" };
    if (input.path !== undefined && !input.path.trim()) return { ok: false, message: "grep.path cannot be empty" };
    if (!Number.isInteger(input.contextLines) || input.contextLines < 0 || input.contextLines > 5) {
      return { ok: false, message: "grep.contextLines must be between 0 and 5" };
    }
    if (!Number.isInteger(input.maxResults) || input.maxResults < 1 || input.maxResults > 200) {
      return { ok: false, message: "grep.maxResults must be between 1 and 200" };
    }
    if (!Number.isInteger(input.maxColumns) || input.maxColumns < 80 || input.maxColumns > 1000) {
      return { ok: false, message: "grep.maxColumns must be between 80 and 1000" };
    }
    if (input.glob?.some((glob) => !glob.trim())) return { ok: false, message: "grep.glob entries cannot be empty" };
    return { ok: true, value: input };
  },
  isConcurrencySafe() {
    return true;
  },
  async call(input, context, options) {
    const { executablePath, platformKey } = dockerEnabled() ? { executablePath: "rg", platformKey: "container" } : resolveBundledRipgrepBinary();
    const root = workingDirectory(context);
    const target = path.resolve(root, input.path ?? ".");

    const stat = await fs.stat(target).catch(() => undefined);
    if (!stat) return { ok: false, output: { error: `grep.path does not exist: ${target}` } };

    options.onProgress?.({ toolName: "file_search", message: `Searching with bundled rg (${platformKey})` });
    return runRipgrep(executablePath, root, target, stat.isDirectory() ? target : path.dirname(target), input);
  },
};

function workingDirectory(context: ToolUseContext): string {
  const snapshot = context.appState.snapshot();
  return path.resolve(snapshot.cwd ?? process.cwd());
}

interface GrepLine {
  file: string;
  line: number;
  text: string;
  match: boolean;
}

interface GrepParseState {
  lines: GrepLine[];
  matches: number;
  errors: string[];
  maxResults: number;
  contextLines: number;
  /** Context lines still accepted after the last allowed match. */
  trailing: number;
  truncated: boolean;
  stopped: boolean;
}

async function runRipgrep(executablePath: string, _root: string, target: string, base: string, input: GrepToolInput): Promise<ToolResult> {
  // Run from the search root with a relative path: ripgrep matches path globs (src/**, !dist/**) against the
  // path it prints, so an absolute target would never match them.
  const args = buildArgs(input, path.relative(base, target) || ".");
  const state: GrepParseState = { lines: [], matches: 0, errors: [], maxResults: input.maxResults, contextLines: input.contextLines, trailing: -1, truncated: false, stopped: false };
  let stderr = "";
  let stdoutBuffer = "";

  const launch = executionLaunch(executablePath, args, base, {});
  const child = spawn(launch.file, launch.args, { cwd: launch.cwd, env: launch.env, windowsHide: true });
  child.stdin.end();

  const stop = () => {
    state.stopped = true;
    if (launch.signal) launch.signal("SIGTERM");
    else child.kill();
  };

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    if (state.stopped) return;
    stdoutBuffer += chunk;
    let newline = stdoutBuffer.indexOf("\n");
    while (newline >= 0) {
      const line = stdoutBuffer.slice(0, newline).trim();
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (line) handleJsonLine(line, state);
      if (state.stopped) { stop(); break; }
      newline = stdoutBuffer.indexOf("\n");
    }
  });

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr = `${stderr}${chunk}`.slice(-12000);
  });

  return new Promise((resolve) => {
    child.on("error", (error) => {
      resolve({ ok: false, output: { error: error.message } });
    });

    child.on("close", (code) => {
      const remaining = stdoutBuffer.trim();
      if (remaining && !state.stopped) handleJsonLine(remaining, state);
      const output = buildGrepOutput(input.query, base, state, input.maxColumns);
      if (code === 0 || code === 1 || state.truncated) {
        resolve({ ok: true, output, summary: `${state.matches}${state.truncated ? "+" : ""} match(es)` });
        return;
      }
      resolve({ ok: false, output: { ...output, error: stderr.trim() || `rg exited with code ${code}` } });
    });
  });
}

function buildArgs(input: GrepToolInput, target: string): string[] {
  const args = ["--json", "--color=never", "--line-number", "--with-filename", "--max-columns", String(input.maxColumns)];
  if (input.caseMode === "smart") args.push("--smart-case");
  if (input.caseMode === "insensitive") args.push("--ignore-case");
  if (input.fixedStrings) args.push("--fixed-strings");
  if (input.includeHidden) args.push("--hidden");
  if (input.contextLines > 0) args.push("--context", String(input.contextLines));
  for (const glob of input.glob ?? []) args.push("--glob", glob);
  args.push("--", input.query, target);
  return args;
}

/** ripgrep emits lines per file in order, so keeping its order keeps every match with its own context. */
function handleJsonLine(raw: string, state: GrepParseState): void {
  let event: RipgrepJsonEvent;
  try {
    event = JSON.parse(raw) as RipgrepJsonEvent;
  } catch (error) {
    state.errors.push(error instanceof Error ? error.message : String(error));
    return;
  }
  if (event.type !== "match" && event.type !== "context") return;
  const match = event.type === "match";
  if (match && state.matches >= state.maxResults) {
    state.truncated = true;
    state.stopped = true;
    return;
  }
  const previous = state.lines[state.lines.length - 1];
  const file = event.data.path?.text;
  if (typeof file !== "string") return;
  if (!match && state.trailing >= 0) {
    if (state.trailing === 0 || previous?.file !== file) { state.stopped = true; return; }
    state.trailing -= 1;
  }
  state.lines.push({ file, line: event.data.line_number, text: (event.data.lines?.text ?? "[non-UTF-8 line]").replace(/[\r\n]+$/, ""), match });
  if (!match) return;
  state.matches += 1;
  if (state.matches >= state.maxResults) {
    state.truncated = true;
    state.trailing = state.contextLines;
    if (state.trailing === 0) state.stopped = true;
  }
}

const MAX_MATCH_TEXT_CHARS = 4000;
const MAX_CONTEXT_TEXT_CHARS = 2000;

function buildGrepOutput(query: string, base: string, state: GrepParseState, maxColumns = MAX_MATCH_TEXT_CHARS): GrepToolOutput {
  const files: GrepFileResult[] = [];
  let current: GrepFileResult | undefined;
  let currentPath = "";
  for (const item of state.lines) {
    if (!current || item.file !== currentPath) {
      currentPath = item.file;
      // ripgrep prints paths relative to the search root it ran in.
      const absolute = path.resolve(base, item.file);
      const relative = path.relative(base, absolute);
      current = { file: !relative || relative.startsWith("..") || path.isAbsolute(relative) ? absolute : relative, lines: [] };
      files.push(current);
    }
    current.lines.push(`${item.line}${item.match ? ":" : "-"}${boundText(item.text, Math.min(maxColumns, item.match ? MAX_MATCH_TEXT_CHARS : MAX_CONTEXT_TEXT_CHARS))}`);
  }
  const output: GrepToolOutput = { query, path: base, matches: state.matches, files };
  if (state.truncated) output.truncated = true;
  if (state.errors.length) output.errors = state.errors;
  return output;
}

function boundText(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `${text.slice(0, maxChars)}…[+${text.length - maxChars} chars]`;
}

/** Drop trailing lines to fit the effective budget, so the result never degrades to a persisted preview. */
function fitGrepOutput(output: unknown, budget: number): unknown {
  if (!isGrepOutput(output) || JSON.stringify(output).length <= budget) return output;
  const fitted: GrepToolOutput = { ...output, matches: 0, truncated: true, files: [] };
  let used = JSON.stringify(fitted).length + 8;
  outer: for (const file of output.files) {
    const head = JSON.stringify({ file: file.file, lines: [] }).length + 1;
    if (used + head > budget) break;
    const kept: GrepFileResult = { file: file.file, lines: [] };
    for (const line of file.lines) {
      const cost = JSON.stringify(line).length + 1;
      if (used + head + cost > budget) {
        if (kept.lines.length) fitted.files.push(kept);
        break outer;
      }
      kept.lines.push(line);
      used += cost;
      if (/^\d+:/.test(line)) fitted.matches += 1;
    }
    used += head;
    fitted.files.push(kept);
  }
  return fitted;
}

function isGrepOutput(output: unknown): output is GrepToolOutput {
  return typeof output === "object" && output !== null && Array.isArray((output as Partial<GrepToolOutput>).files);
}

interface RipgrepJsonEvent {
  type: string;
  data: {
    path?: { text?: string };
    lines?: { text?: string };
    line_number: number;
  };
}
