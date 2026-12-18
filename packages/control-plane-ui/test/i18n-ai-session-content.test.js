import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
  aiSessionStatusLabel,
  displayAiSessionMessage,
  displayAiSessionResponse,
  displayAiSessionTitle,
} from "../src/apps/control-plane/useInstanceSessions.ts";
import { createControlPlaneI18nForTest } from "../src/i18n/testing.ts";
import { AI_SESSION_ATTACHMENT_ONLY_MESSAGE, aiSessionMessageText } from "../src/apps/control-plane/useAiSessionDraft.ts";

const english = createControlPlaneI18nForTest("en-US").global.t;
const chinese = createControlPlaneI18nForTest("zh-CN").global.t;
const raw = "RAW {sessions.status.running} 中文 /workspace/demo";

test("AI prompts and responses remain byte-for-byte identical in both locales", () => {
  const session = {
    id: "ai_raw",
    agent: "codex",
    status: "idle",
    phase: "idle",
    turns: [{ userPrompt: raw, lastMessage: raw, status: "idle", phase: "idle" }],
    lastMessage: raw,
    summary: raw,
  };
  const snapshot = structuredClone(session);

  for (const t of [english, chinese]) {
    assert.equal(displayAiSessionTitle(session, 0, t), raw);
    assert.equal(displayAiSessionMessage(session, 0, t), raw);
    assert.equal(displayAiSessionResponse(session, 0, t), raw);
  }
  assert.deepEqual(session, snapshot);
});

test("failed session diagnostics stay out of assistant response content", () => {
  const session = {
    id: "ai_failed",
    agent: "codex",
    status: "failed",
    phase: "unknown",
    error: raw,
    turns: [],
  };

  assert.equal(displayAiSessionResponse(session, undefined, english), "");
  assert.equal(displayAiSessionResponse(session, undefined, chinese), "");
  assert.equal(displayAiSessionMessage(session, undefined, english), raw);
});

test("AI session titles fall back to the authoritative latest user prompt when turn summaries omit it", () => {
  const session = {
    id: "ai_prompt_fallback",
    agent: "codex",
    status: "running",
    phase: "responding",
    userPrompt: raw,
    turns: [{ id: "turn-active", status: "running", phase: "responding", lastMessage: "answer" }],
  };

  assert.equal(displayAiSessionTitle(session, undefined, chinese), raw);
  assert.equal(displayAiSessionTitle(session, 0, chinese), "");
});

test("an AI session without a custom title displays its latest user turn", () => {
  const session = {
    id: "ai_latest_prompt_title",
    agent: "codex",
    status: "idle",
    phase: "unknown",
    userPrompt: "Second prompt",
    turns: [
      { id: "turn-one", status: "completed", phase: "unknown", userPrompt: "First prompt" },
      { id: "turn-two", status: "completed", phase: "unknown", userPrompt: "Second prompt" },
    ],
  };

  assert.equal(displayAiSessionTitle(session, undefined, chinese), "Second prompt");
});

test("AI session previews prefer retained user messages over provider echo context", () => {
  const echoed = "[Trigger context - application metadata]\nThis message was sent automatically by a TaskHandoff trigger.\nname: Watcher\n[/Trigger context]\n\n请只回复：TRIGGER_OK";
  const session = {
    id: "ai_trigger_preview",
    agent: "codex",
    status: "idle",
    phase: "unknown",
    userPrompt: echoed,
    turns: [{
      id: "turn-trigger",
      status: "completed",
      phase: "unknown",
      userPrompt: echoed,
      userMessages: [{
        id: "message-trigger",
        text: "请只回复：TRIGGER_OK",
        attachments: [],
        trigger: { name: "Watcher", triggerId: "stg_preview", sourceType: "manual" },
      }],
    }],
  };

  assert.equal(displayAiSessionTitle(session, 0, chinese), "请只回复：TRIGGER_OK");
  assert.equal(displayAiSessionTitle(session, undefined, chinese), "请只回复：TRIGGER_OK");
});

test("raw tool names and previews are appended outside localized presentation", () => {
  const session = {
    id: "ai_tool_raw",
    agent: "codex",
    status: "running",
    phase: "tool",
    currentTool: { name: raw, inputPreview: raw },
    turns: [],
  };

  assert.equal(aiSessionStatusLabel(session, english), `Running · ${raw}`);
  assert.equal(aiSessionStatusLabel(session, chinese), `运行中 · ${raw}`);
  assert.equal(displayAiSessionMessage(session, undefined, english), `Running ${raw}: ${raw}`);
  assert.equal(displayAiSessionMessage(session, undefined, chinese), `运行中 ${raw}: ${raw}`);
});

test("tool activity does not interpolate authoritative summary or tool fields through t", () => {
  const source = fs.readFileSync(new URL("../src/components/ai-session/aiSessionActivityText.ts", import.meta.url), "utf8");
  assert.match(source, /\$\{t\("sessions\.status\.waitingApproval"\)\} · \$\{activity\.summary\}/);
  assert.doesNotMatch(source, /t\([^)]*,\s*\{[^}]*activity\.(?:summary|currentTool)/);
});

test("attachment-only provider content is locale-neutral and outside translation resources", () => {
  assert.equal(aiSessionMessageText("user input", true), "user input");
  assert.equal(aiSessionMessageText("", true), "");
  assert.equal(aiSessionMessageText("", false), AI_SESSION_ATTACHMENT_ONLY_MESSAGE);
  assert.equal(aiSessionMessageText("", false), "Please review the attached files.");
});
