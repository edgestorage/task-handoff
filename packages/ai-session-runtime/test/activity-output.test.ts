import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AiSessionTimelineItemEventSchema, AiSessionToolActivityWindowSchema } from "@task-handoff/protocol/ai-sessions";
import { aiSessionToolActivityWindow } from "../src/ai-session-tool-activity-window.ts";
import { AiSessionTimelineStore } from "../src/ai-session/timeline-store.ts";
import { projectAcpToolActivity } from "../src/acp-timeline.ts";
import { openCodePartDelta, openCodePartIdentity, projectOpenCodePart, projectOpenCodeSession, reconcileOpenCodeReasoning } from "../src/opencode/projector.ts";
import { codexThreadTimeline, projectCodexTimelineItem } from "../src/codex-app-server/protocol/timeline.ts";

const marker = "\n[Output truncated at 4 KiB]";

test("v0.0.81 timeline output is bounded on read and preserves truncation on reload", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "activity-output-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const providerSessionId = "thread-1";
  const key = createHash("sha256").update(providerSessionId).digest("hex");
  const item = { id: "call-1", turnId: "turn-1", type: "activity", activityKind: "fileRead", title: "Read", output: "中".repeat(12_000) };
  const command = { ...item, id: "call-2", activityKind: "commandExecution", title: "Command" };
  const search = { ...item, id: "call-3", activityKind: "fileSearch", title: "Search" };
  writeFileSync(join(directory, `${key}.json`), JSON.stringify({ schemaVersion: 1, providerSessionId, items: [item, command, search] }));
  const store = new AiSessionTimelineStore(directory);
  const items = store.items(providerSessionId);
  assert.deepEqual(items, [
    { ...item, output: "中".repeat(10_922), outputTruncated: true },
    { ...command, output: "中".repeat(1365), outputTruncated: true },
    search,
  ]);
  store.replace(providerSessionId, items);
  assert.deepEqual(new AiSessionTimelineStore(directory).items(providerSessionId), items);
});

test("Command output is bounded in UTF-8 bytes across adapters", () => {
  for (const [aggregatedOutput, expected] of [
    ["a".repeat(4096), "a".repeat(4096)],
    [marker, marker],
    ["a".repeat(4097), "a".repeat(4096)],
    ["中".repeat(2000), "中".repeat(1365)],
    ["a" + "🙂".repeat(1024), "a" + "🙂".repeat(1023)],
  ]) {
    const item = { id: "call-1", type: "commandExecution", aggregatedOutput };
    const live = projectCodexTimelineItem(item.id, "turn-1", item);
    const history = codexThreadTimeline("session-1", "thread-1", { turns: [{ id: "turn-1", items: [item] }] });
    const tool = projectOpenCodePart({ id: item.id, sessionID: "session-1", messageID: "a1", type: "tool", tool: "bash", state: { status: "completed", output: aggregatedOutput } }, "turn-1");
    const acp = projectAcpToolActivity({ id: item.id, turnId: "turn-1", title: "Tool", kind: "execute", rawOutput: aggregatedOutput });
    for (const projected of [live, history.items[0], tool, acp]) {
      assert.equal(projected?.type, "activity");
      assert.equal(projected.output, expected);
      assert.equal(projected.outputTruncated, aggregatedOutput === expected ? undefined : true);
    }
  }
});

test("file reads use 32 KiB across adapters, including reclassified Codex commands", () => {
  const expected = "🙂".repeat(8192);
  for (const output of [expected, expected + "x"]) {
    const codex = projectCodexTimelineItem("read-1", "turn-1", { type: "commandExecution", commandActions: [{ type: "read", path: "main.ts" }], aggregatedOutput: output });
    const acp = projectAcpToolActivity({ id: "read-2", turnId: "turn-1", title: "Read", kind: "read", rawOutput: output });
    const openCode = projectOpenCodePart({ id: "read-3", sessionID: "s1", messageID: "a1", type: "tool", tool: "read", state: { status: "completed", output } }, "turn-1");
    for (const item of [codex, acp, openCode]) {
      assert.equal(item?.type, "activity");
      assert.equal(item.activityKind, "fileRead");
      assert.equal(item.output, expected);
      assert.equal(item.outputTruncated, output === expected ? undefined : true);
    }
  }
});

test("file changes below 32 KiB retain every diff for display and copy", () => {
  const changes = [{ path: "long.md", diff: "+中🙂\n".repeat(1000) }, { path: "last.md", diff: "+end" }];
  const item = projectCodexTimelineItem("edit-1", "turn-1", { type: "fileChange", changes });
  assert.equal(item?.type, "activity");
  assert.equal(item.outputTruncated, undefined);
  assert.deepEqual(JSON.parse(item.output!), changes);
});

test("large file changes keep a parseable diff within the output budget", () => {
  const diff = '+中🙂"\\\n'.repeat(4000);
  const changes = [{ path: "small.ts", diff: "+ok" }, { path: "large.ts", diff }];
  const codex = projectCodexTimelineItem("call-1", "turn-1", { type: "fileChange", changes });
  const acp = projectAcpToolActivity({ id: "call-2", turnId: "turn-1", title: "Edit", kind: "edit", content: [
    { type: "diff", path: "small.ts", newText: "ok" }, { type: "diff", path: "large.ts", newText: diff },
  ] });
  for (const item of [codex, acp]) {
    assert.equal(item?.type, "activity");
    assert.equal(item.outputTruncated, true);
    assert.ok(item.output && Buffer.byteLength(item.output) <= 32_768 && Buffer.byteLength(item.output) > 32_760);
    const preview = JSON.parse(item.output);
    assert.deepEqual(preview.map((entry: { path: string }) => entry.path), ["small.ts", "large.ts"]);
    assert.ok(preview[1].diff.includes("中🙂"));
  }
});

test("OpenCode bounds the displayed patch even when metadata is projected as input", () => {
  const files = [{ filePath: "main.rs", diff: "+中".repeat(9000) }];
  const item = projectOpenCodePart({ id: "edit-1", sessionID: "s1", messageID: "a1", type: "tool", tool: "apply_patch", state: { status: "completed", metadata: { files }, output: "done" } }, "turn-1");
  assert.equal(item?.type, "activity");
  assert.equal(item.outputTruncated, true);
  assert.equal(item.output, "done");
  assert.ok(item.input && Buffer.byteLength(item.input) <= 32_768 && Buffer.byteLength(item.input) > 32_760);
  assert.equal(JSON.parse(item.input)[0].filePath, "main.rs");
});

test("truncated previews retain full file totals through Timeline and Tool Activity", () => {
  const project = (suffix: string) => {
    const changes = [{ path: "a.ts", diff: "+x\n".repeat(12_000) + suffix }, { path: "b.ts", kind: { type: "delete" }, diff: "one\ntwo\n" }];
    const item = projectCodexTimelineItem("edit-1", "turn-1", { type: "fileChange", changes });
    const event = AiSessionTimelineItemEventSchema.parse({ instanceId: "instance-1", sessionId: "session-1", providerSessionId: "thread-1", generatedAt: new Date().toISOString(), item });
    return AiSessionToolActivityWindowSchema.parse(aiSessionToolActivityWindow({ sessionId: event.sessionId, turnId: event.item.turnId, items: [event.item], generatedAt: event.generatedAt })).items[0];
  };
  const added = project("+y");
  const removed = project("-y");
  assert.equal(added.output, removed.output);
  assert.deepEqual(added.fileChangeTotals, { additions: 12_001, deletions: 2 });
  assert.deepEqual(removed.fileChangeTotals, { additions: 12_000, deletions: 3 });
});

test("Timeline and Tool Activity carry output truncation independently of window size", () => {
  const item = projectCodexTimelineItem("call-1", "turn-1", { type: "commandExecution", aggregatedOutput: "x".repeat(5000) });
  const event = AiSessionTimelineItemEventSchema.parse({ instanceId: "instance-1", sessionId: "session-1", providerSessionId: "thread-1", generatedAt: new Date().toISOString(), item });
  const window = AiSessionToolActivityWindowSchema.parse(aiSessionToolActivityWindow({ sessionId: event.sessionId, turnId: event.item.turnId, items: [event.item], generatedAt: event.generatedAt }));
  assert.equal(window.truncated, false);
  assert.equal(window.items[0].outputTruncated, true);
  assert.equal(window.items[0].output, "x".repeat(4096));
});

test("OpenCode reasoning replaces the accumulated output once on overflow", () => {
  const part = openCodePartIdentity({ turnId: "turn-1", role: "assistant" }, "a1", { type: "reasoning", text: "a".repeat(999_998) });
  const parts = new Map([["r1", part]]);
  const append = (delta: string) => openCodePartDelta({ partID: "r1", messageID: "a1", field: "text", delta }, parts);
  assert.equal(append("🙂")?.kind, "timeline-item");
  const update = append("b");
  assert.equal(update?.kind, "replacement");
  assert.equal(update.item.type, "activity");
  assert.equal(update.item.output, "a".repeat(999_998) + "🙂");
  assert.equal(update.item.outputTruncated, true);
  assert.equal(append("more")?.kind, "ignored");
});

test("a stale OpenCode snapshot cannot reopen an overflowing reasoning stream", () => {
  const snapshot = () => projectOpenCodeSession({
    session: { id: "s1", directory: "/tmp", title: "Test", time: { created: 1, updated: 2 } },
    status: { type: "busy" }, permissions: [],
    messages: [
      { info: { id: "u1", sessionID: "s1", role: "user", time: { created: 1 } }, parts: [] },
      { info: { id: "a1", sessionID: "s1", role: "assistant", parentID: "u1", time: { created: 2 } },
        parts: [{ id: "r1", sessionID: "s1", messageID: "a1", type: "reasoning", text: "" }] },
    ],
  });
  const live = snapshot();
  const stale = snapshot();
  const event = { partID: "r1", messageID: "a1", field: "text", delta: "a".repeat(1_000_001) };
  assert.equal(openCodePartDelta(event, live.partById)?.kind, "replacement");
  reconcileOpenCodeReasoning(stale, live);
  const item = stale.timeline.find((entry) => entry.id === "r1");
  assert.equal(item?.type, "activity");
  assert.equal(item.output, "a".repeat(1_000_000));
  assert.equal(item.outputTruncated, true);
  assert.equal(openCodePartDelta({ ...event, delta: "b".repeat(1024) }, stale.partById)?.kind, "ignored");
});
