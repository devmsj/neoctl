import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cleanSessionTitle } from "../../src/session/session-title.js";
import { SessionStore } from "../../src/session/session-store.js";

test("echoed thinking control markers never reach a session title", () => {
  assert.equal(cleanSessionTitle("<thinking_mode>auto</thinking_mode> 排查Neo代理导致账户锁定原因"), "排查Neo代理导致账户锁定原因");
  assert.equal(cleanSessionTitle("<thinking_mode> The user just mentioned the product is cat food. Refine title: 名画猫咪冻干广告脚本"), "名画猫咪冻干广告脚本");
  assert.equal(cleanSessionTitle("<title>修复登录超时</title>"), "修复登录超时");
  assert.equal(cleanSessionTitle("<thinking_mode>auto</thinking_mode>"), undefined);
  assert.equal(cleanSessionTitle("\"排查 <div> 溢出\"\n"), "排查 <div> 溢出", "markup a title is about stays");
  assert.equal(cleanSessionTitle("Fix title: parsing bug"), "Fix title: parsing bug", "labels matter only after leaked reasoning");
  assert.equal(cleanSessionTitle("  a\r\n  b  "), "a b");
  assert.equal(cleanSessionTitle("x".repeat(200))?.length, 120);
});

test("a stored title written before cleaning lists and loads clean", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "neo-title-"));
  try {
    const store = await SessionStore.open({ rootDir, agentId: "main", sessionId: "s" });
    store.recordTitle("排查锁屏原因", "initial");
    await fs.appendFile(store.transcriptPath, JSON.stringify({ type: "title", sessionId: "s", agentId: "main", title: "<thinking_mode>auto</thinking_mode> 排查Neo代理导致账户锁定原因", kind: "refinement", createdAt: new Date().toISOString() }) + "\n");
    await store.flushDurable();
    const [listed] = await SessionStore.list({ rootDir, agentId: "main" });
    assert.equal(listed?.title, "排查Neo代理导致账户锁定原因");
    const reopened = await SessionStore.open({ rootDir, agentId: "main", sessionId: "s", resume: true });
    assert.equal(reopened.getTitleState().title, "排查Neo代理导致账户锁定原因");
    await reopened.flushDurable();
  } finally { await fs.rm(rootDir, { recursive: true, force: true }); }
});
