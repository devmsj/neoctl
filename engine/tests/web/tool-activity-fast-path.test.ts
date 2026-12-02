import assert from "node:assert/strict";
import test from "node:test";
import { partialToolInput, toolActivity } from "../../src/web/tool-activity.js";
import { ToolInputStream } from "../../src/model/tool-input-stream.js";

const decoded = (raw: string) => { const decoder = new ToolInputStream(); decoder.append(raw); return decoder.snapshot(); };

test("complete inputs project exactly as the streaming decoder does", () => {
  let seed = 7;
  const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const strings = ["", "plain", "引号\"和\\反斜杠", "line\nbreak\ttab\r", "😀 emoji", "\u0001ctl", "</script>", "a".repeat(3000)];
  const value = (depth: number): unknown => {
    const kind = rand(depth > 6 ? 4 : 7);
    if (kind === 0) return strings[rand(strings.length)];
    if (kind === 1) return [0, -1.5, 1e21, 123456789012, -0][rand(5)];
    if (kind === 2) return [true, false, null][rand(3)];
    if (kind === 3) return strings[rand(strings.length)] + rand(100);
    if (kind === 4) return Array.from({ length: rand(4) }, () => value(depth + 1));
    return Object.fromEntries(Array.from({ length: rand(5) }, (_, i) => [`k${i}${["", "_x", " 空格", "😀"][rand(4)]}`, value(depth + 1)]));
  };
  for (let i = 0; i < 400; i++) {
    const input = { command: strings[rand(strings.length)], nested: value(1), list: [value(2), value(2)] };
    const raw = JSON.stringify(input);
    assert.deepEqual(partialToolInput(raw), decoded(raw), raw.slice(0, 200));
  }
});

test("inputs the decoder treats specially still go through it", () => {
  const deep = (n: number): unknown => (n ? { d: deep(n - 1) } : "leaf");
  const cases = [
    '{"__proto__":{"x":1},"y":2}',
    '{"constructor":"c","ok":1}',
    '{"a":{"prototype":[1]}}',
    JSON.stringify(deep(25)),
    JSON.stringify(deep(17)),
    '[1,2]',
    '"text"',
    '{"partial": "unterminated',
    '{"a":1} trailing',
    '{"a":' + '"' + "x".repeat(90_000) + '"}',
  ];
  for (const raw of cases) assert.deepEqual(partialToolInput(raw), decoded(raw), raw.slice(0, 80));
});

test("toolActivity keeps its truncation flag and returns an independent object", () => {
  const input = { path: "a.txt", content: "x".repeat(100) };
  const activity = toolActivity(input, "completed");
  assert.deepEqual(activity.input, input);
  assert.notEqual(activity.input, input);
  assert.equal(toolActivity({ content: "y".repeat(90_000) }, "running").truncated, true);
});
