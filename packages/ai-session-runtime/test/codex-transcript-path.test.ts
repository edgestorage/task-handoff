import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { AiSessionRegistry } from "../src/ai-session-registry.ts";
import { buildResourceDispatchContext } from "../src/ai-session-resource-mentions.ts";

const INSTANCE_ID = "ins_0000000000001";
const PROVIDER_SESSION_ID = "thread-transcript";

function withCodexHome<T>(run: (root: string) => T) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-transcript-"));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = root;
  try {
    return run(root);
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
}

test("Codex adapter snapshots attach the rollout transcript path", () => {
  withCodexHome((root) => {
    const sessions = path.join(root, "sessions", "2026", "12", "07");
    fs.mkdirSync(sessions, { recursive: true });
    const transcript = path.join(sessions, `rollout-2026-12-07T01-14-26-${PROVIDER_SESSION_ID}.jsonl`);
    fs.writeFileSync(transcript, "{}\n");

    const registry = new AiSessionRegistry({ dir: path.join(root, "runtime") });
    const session = registry.applyAdapterSnapshot({
      source: "adapter-snapshot",
      agent: "codex",
      appId: "codex-app-server",
      providerSessionId: PROVIDER_SESSION_ID,
      cwd: "/workspace",
      status: "idle",
      phase: "unknown",
    });

    assert.equal(session?.transcriptPath, transcript);
  });
});

test("existing Codex sessions pick up a rollout created after the first snapshot", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-late-transcript-"));
  const registry = new AiSessionRegistry({ dir: path.join(root, "runtime") });
  const providerSessionId = "thread-late-transcript";
  const initial = registry.start({
    agent: "codex",
    appId: "codex-app-server",
    providerSessionId,
    cwd: "/workspace",
    status: "running",
  });
  assert.equal(initial.transcriptPath, undefined);

  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = root;
  try {
    const sessions = path.join(root, "sessions", "2026", "12", "07");
    fs.mkdirSync(sessions, { recursive: true });
    const transcript = path.join(sessions, `rollout-${providerSessionId}.jsonl`);
    fs.writeFileSync(transcript, "{}\n");

    const updated = registry.applyAdapterSnapshot({
      source: "adapter-snapshot",
      agent: "codex",
      appId: "codex-app-server",
      providerSessionId,
      cwd: "/workspace",
      status: "running",
      phase: "responding",
    });

    assert.equal(updated?.id, initial.id);
    assert.equal(updated?.transcriptPath, transcript);
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
});

test("AI Session reference metadata advertises transcript reads only when available", () => {
  const reference = {
    kind: "ai-session" as const,
    name: "Target",
    path: `session://${INSTANCE_ID}/ses_target`,
  };
  const session = {
    id: "ses_target",
    agent: "codex",
    title: "Target",
    status: "idle",
    phase: "unknown",
    cwd: "/workspace",
    updatedAt: "2026-12-07T00:00:00.000Z",
  };

  const withTranscript = buildResourceDispatchContext({
    instanceId: INSTANCE_ID,
    currentSessionId: "ses_current",
    appSessions: [],
    aiSessions: [{ ...session, transcriptPath: "/tmp/rollout.jsonl" }],
    references: [reference],
  });
  const withoutTranscript = buildResourceDispatchContext({
    instanceId: INSTANCE_ID,
    currentSessionId: "ses_current",
    appSessions: [],
    aiSessions: [session],
    references: [reference],
  });

  assert.match(withTranscript || "", /- transcript: thctl ai-session transcript/);
  assert.doesNotMatch(withoutTranscript || "", /- transcript:/);
  assert.match(withoutTranscript || "", /- read: thctl ai-session show/);
});
