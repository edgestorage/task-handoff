import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { findCodexTranscriptPath } from "../src/core/transcript.ts";

test("Codex transcript lookup uses CODEX_HOME and finds nested rollouts", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-home-"));
  const sessions = path.join(root, "sessions", "2026", "12", "07");
  fs.mkdirSync(sessions, { recursive: true });
  const transcript = path.join(sessions, "rollout-2026-12-07T01-14-26-session-1.jsonl");
  fs.writeFileSync(transcript, "{}\n");
  fs.writeFileSync(path.join(sessions, "rollout-other.jsonl"), "{}\n");

  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = root;
  try {
    assert.equal(findCodexTranscriptPath("session-1"), transcript);
    assert.equal(findCodexTranscriptPath("missing"), undefined);
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
});
