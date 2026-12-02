import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { InMemoryAppState } from "../../src/app/app-state.js";
import { ToolRegistry } from "../../src/tools/registry.js";
import { runToolUseToMessages } from "../../src/tools/run-tool-use.js";
import { listDirectoryTool, readFileTool } from "../../src/tools/builtins/filesystem-tools.js";
import { grepTool } from "../../src/tools/builtins/grep-tool.js";
import { editTool, writeTool } from "../../src/tools/builtins/edit-tool.js";
import { toolObservationResult } from "../../src/web/tool-observation-result.js";
import type { ToolUseContext } from "../../src/tools/tool.js";
import type { Message } from "../../src/types/messages.js";

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "neo-file-tools-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tools = new ToolRegistry();
  for (const tool of [readFileTool, listDirectoryTool, grepTool, editTool, writeTool]) tools.register(tool);
  const context: ToolUseContext = { agentId: "file-tools", tools, appState: new InMemoryAppState("file-tools", dir), emit() {} };
  const call = async (name: string, input: Record<string, unknown>) => {
    const messages = await runToolUseToMessages({ id: `${name}-${Math.random()}`, name, input: { description: "test", ...input } }, context);
    return resultOf(messages);
  };
  return { dir, call };
}

function resultOf(messages: Message[]): { ok: boolean; output: any; serialized: string } {
  const block = messages.flatMap((message) => message.blocks).find((candidate) => candidate.type === "tool_result");
  assert.ok(block && block.type === "tool_result");
  return { ok: block.ok, output: block.output, serialized: JSON.stringify(block.output) };
}

test("file_read returns N<TAB>text lines without echoing the request, and fits the budget by whole lines", async (t) => {
  const { dir, call } = await fixture(t);
  await writeFile(path.join(dir, "a.txt"), "alpha\nbeta\ngamma\n");
  const read = await call("file_read", { path: "a.txt", offset: 2, limit: 1 });
  assert.deepEqual(read.output, { path: path.join(dir, "a.txt"), startLine: 2, endLine: 2, totalLines: 4, content: "2\tbeta" });

  await writeFile(path.join(dir, "big.txt"), Array.from({ length: 400 }, (_, i) => `line ${i} ${"x".repeat(200)}`).join("\n"));
  const big = await call("file_read", { path: "big.txt", limit: 400, maxResultChars: 5000 });
  assert.ok(big.serialized.length <= 5000, `fits: ${big.serialized.length}`);
  assert.equal(typeof big.output, "object", "never replaced by a persisted preview");
  assert.equal(big.output.startLine, 1);
  assert.equal(big.output.content.split("\n").length, big.output.endLine, "endLine reports the last line actually returned");
  assert.ok(big.output.endLine < 400);
});

test("file_search groups lines by file relative to the search root, with context in ripgrep order", async (t) => {
  const { dir, call } = await fixture(t);
  await mkdir(path.join(dir, "src"));
  await writeFile(path.join(dir, "src", "one.ts"), "a\nneedle one\nb\nc\nd\nneedle two\ne\n");
  await writeFile(path.join(dir, "src", "two.ts"), "needle three\n");
  const found = await call("file_search", { query: "needle", path: "src", contextLines: 1 });
  assert.equal(found.output.path, path.join(dir, "src"));
  assert.equal(found.output.matches, 3);
  assert.equal(found.output.truncated, undefined);
  const byFile = Object.fromEntries(found.output.files.map((item: { file: string; lines: string[] }) => [item.file, item.lines]));
  assert.deepEqual(byFile["one.ts"], ["1-a", "2:needle one", "3-b", "5-d", "6:needle two", "7-e"], "every match keeps its own before-context");
  assert.deepEqual(byFile["two.ts"], ["1:needle three"]);
  assert.ok(!/submatches|column|cwd|grepPath/.test(found.serialized));

  const limited = await call("file_search", { query: "needle", path: "src", maxResults: 1 });
  assert.equal(limited.output.matches, 1);
  assert.equal(limited.output.truncated, true);

  const fitted = await call("file_search", { query: "needle", path: "src", maxResultChars: 140 });
  assert.ok(fitted.serialized.length <= 140, `fits: ${fitted.serialized.length}`);
  assert.equal(fitted.output.truncated, true);
});

test("file_search path globs apply relative to the search root; long lines honor maxColumns", async (t) => {
  const { dir, call } = await fixture(t);
  await mkdir(path.join(dir, "src", "deep"), { recursive: true });
  await mkdir(path.join(dir, "temp"));
  await writeFile(path.join(dir, "src", "deep", "a.ts"), `needle ${"x".repeat(300)}\n`);
  await writeFile(path.join(dir, "temp", "b.ts"), "needle\n");
  const files = async (input: Record<string, unknown>) => (await call("file_search", { query: "needle", path: dir, ...input })).output.files.map((item: { file: string }) => item.file.replace(/\\/g, "/"));
  assert.deepEqual(await files({ glob: ["src/**"] }), ["src/deep/a.ts"]);
  assert.deepEqual(await files({ glob: ["!temp/**"] }), ["src/deep/a.ts"]);
  assert.deepEqual((await files({})).sort(), ["src/deep/a.ts", "temp/b.ts"]);
  const narrow = await call("file_search", { query: "needle", path: "src", maxColumns: 80 });
  assert.match(narrow.output.files[0].lines[0], /^1:needle x+…\[\+\d+ chars\]$/);
  assert.ok(narrow.output.files[0].lines[0].length < 110);
});

test("file_list returns one indented line per entry", async (t) => {
  const { dir, call } = await fixture(t);
  await mkdir(path.join(dir, "src"));
  await writeFile(path.join(dir, "src", "index.ts"), "x".repeat(2048));
  await writeFile(path.join(dir, "readme.md"), "hi");
  const listed = await call("file_list", { recursive: true });
  assert.deepEqual(listed.output.entries, ["src/", "  index.ts  2KB", "readme.md  2B"]);
  assert.equal(listed.output.files, 2);
  assert.equal(listed.output.dirs, 1);
  assert.ok(!/mtime|"exclude"|returnedEntries/.test(listed.serialized));
});

test("file_edit and file_write report where the change landed without echoing content", async (t) => {
  const { dir, call } = await fixture(t);
  const file = path.join(dir, "s.txt");
  const created = await call("file_write", { path: file, content: "one\ntwo\none\n" });
  assert.deepEqual(created.output, { path: file, created: true, lines: 3 });
  const all = await call("file_edit", { path: file, oldString: "one", newString: "uno\nmore", replaceAll: true });
  assert.deepEqual(all.output, { path: file, replacements: 2, startLines: [1, 4] });
  assert.equal(await readFile(file, "utf8"), "uno\nmore\ntwo\nuno\nmore\n");
  const overwritten = await call("file_write", { path: file, content: "x" });
  assert.deepEqual(overwritten.output, { path: file, created: false, lines: 1 });

  const crlf = path.join(dir, "crlf.txt");
  await writeFile(crlf, "a\r\nb\r\nc\r\n");
  const normalized = await call("file_edit", { path: crlf, oldString: "b\nc\n", newString: "B\nC\n" });
  assert.deepEqual(normalized.output, { path: crlf, replacements: 1, startLines: [2], normalized: true });

  const missing = await call("file_edit", { path: crlf, oldString: "zzz-not-here", newString: "q" });
  assert.equal(missing.ok, false);
  assert.ok(!missing.serialized.includes("zzz-not-here"), "the failed oldString is not echoed back");
});

test("observation projection normalizes current and legacy results to one shape", () => {
  assert.deepEqual(toolObservationResult("file_read", { path: "a", offset: 1, limit: 2, startLine: 1, endLine: 2, totalLines: 9, hasMoreAfter: true, content: "   1 | x\n   2 | y" }),
    { path: "a", startLine: 1, endLine: 2, totalLines: 9, content: "1\tx\n2\ty" });
  const legacyGrep = toolObservationResult("file_search", {
    query: "q", cwd: path.resolve("/w"), grepPath: path.resolve("/w/src"), returnedMatches: 1, truncated: false,
    matches: [{ file: path.join("src", "a.ts"), line: 3, column: 1, text: "q", submatches: [{ start: 0, end: 1, text: "q" }], contextBefore: [{ file: "x", line: 2, text: "p" }] }],
  });
  assert.deepEqual(legacyGrep, { query: "q", path: path.resolve("/w/src"), matches: 1, files: [{ file: "a.ts", lines: ["2-p", "3:q"] }] });
  assert.deepEqual(toolObservationResult("file_list", { path: "d", type: "directory", totalFiles: 1, totalDirectories: 1, entries: [{ name: "s", type: "directory", depth: 0, mtime: "t" }, { name: "f.ts", type: "file", depth: 1 }] }),
    { path: "d", type: "directory", files: 1, dirs: 1, entries: ["s/", "  f.ts"] });
  assert.deepEqual(toolObservationResult("file_edit", { path: "e", operation: "edit", replacements: 1, patch: [{ oldStart: 10, oldLines: 7, newStart: 10, newLines: 7, lines: [" a", " b", " c", "-x", "+y", " d"] }] }),
    { path: "e", replacements: 1, startLines: [13] });
  assert.deepEqual(toolObservationResult("file_write", { path: "w", operation: "create", patch: [{ lines: ["+all"] }] }), { path: "w", created: true });
});
