import assert from "node:assert/strict";
import test from "node:test";
import type { AiSessionReference, AiSessionSummary } from "@task-handoff/protocol/ai-sessions";
import {
  assertAiSessionReferenceTargets,
  buildControlPlaneAiSessionMentionCandidates,
  mergeAiSessionResourceMentionCatalog,
} from "../src/control-plane/sessions/ai-session-resource-mentions.ts";

const timestamp = "2026-12-03T00:00:00.000Z";

test("instance mentions require visibility at send time even without AI sessions", () => {
  const visibleInstanceIds = new Set(["here", "there"]);
  const input = {
    currentInstanceId: "here", currentSessionId: "current", visibleInstanceIds, sessions: [],
    references: ["here", "there"].map((id) => ({ kind: "instance" as const, name: "same", path: `instance://${id}` })),
  };
  assert.doesNotThrow(() => assertAiSessionReferenceTargets(input));
  visibleInstanceIds.delete("there");
  assert.throws(() => assertAiSessionReferenceTargets(input), { code: "AI_SESSION_REFERENCE_UNAVAILABLE", statusCode: 409 });
});

function session(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    agent: "codex",
    cwd: `/workspace/${id}`,
    status: "idle",
    phase: "unknown",
    title: `Session ${id}`,
    updatedAt: timestamp,
    ...overrides,
  } as unknown as AiSessionSummary;
}

function reference(id: string, instanceId = "inst_current", name = "Target session"): AiSessionReference {
  return { kind: "ai-session", name, path: `session://${instanceId}/${id}` };
}

test("control plane mention candidates order by recent use and exclude the edited session", () => {
  const candidates = buildControlPlaneAiSessionMentionCandidates({
    currentInstanceId: "inst_current",
    currentSessionId: "ses_edited",
    sessions: [
      { instanceId: "inst_other", instanceName: "Other", session: session("ses_other", { title: "Remote planner", updatedAt: "2026-12-03T05:00:00.000Z" }) },
      { instanceId: "inst_current", session: session("ses_current", { title: "Local planner" }) },
      { instanceId: "inst_current", session: session("ses_edited", { title: "Edited session" }) },
    ],
  });

  assert.deepEqual(candidates.map((candidate) => candidate.path), [
    "session://inst_other/ses_other",
    "session://inst_current/ses_current",
  ]);
  assert.equal(candidates[0].description, "Other · codex");
  assert.equal(candidates.some((candidate) => candidate.name === "Edited session"), false);
});

test("control plane mention candidates show five recent sessions until a query searches all", () => {
  const sessions = Array.from({ length: 7 }, (_, index) => ({
    instanceId: "inst_other",
    session: session(`ses_${index}`, {
      updatedAt: new Date(Date.UTC(2026, 11, 3, 0, 0, index)).toISOString(),
    }),
  }));
  const recent = buildControlPlaneAiSessionMentionCandidates({
    currentInstanceId: "inst_current",
    currentSessionId: "ses_edited",
    sessions,
  });
  assert.deepEqual(recent.map((candidate) => candidate.path), [
    "session://inst_other/ses_6",
    "session://inst_other/ses_5",
    "session://inst_other/ses_4",
    "session://inst_other/ses_3",
    "session://inst_other/ses_2",
  ]);
  const searched = buildControlPlaneAiSessionMentionCandidates({
    currentInstanceId: "inst_current",
    currentSessionId: "ses_edited",
    query: "Session",
    sessions,
  });
  assert.equal(searched.length, 7);
});

test("control plane mention candidates filter by instance name and cap at the protocol limit", () => {
  const sessions = Array.from({ length: 105 }, (_, index) => ({
    instanceId: "inst_other",
    instanceName: "Remote node",
    session: session(`ses_${String(index).padStart(3, "0")}`, {
      updatedAt: new Date(Date.UTC(2026, 11, 3, 0, 0, index)).toISOString(),
    }),
  }));
  const candidates = buildControlPlaneAiSessionMentionCandidates({
    currentInstanceId: "inst_current",
    currentSessionId: "ses_edited",
    query: "remote node",
    sessions,
  });
  assert.equal(candidates.length, 100);
  assert.equal(candidates[0].path, "session://inst_other/ses_104");
});

test("control plane catalog merge reserves space for AI Session candidates", () => {
  const terminals = Array.from({ length: 100 }, (_, index) => ({
    kind: "terminal" as const,
    name: `Terminal ${index}`,
    path: `terminal://inst_current/app_${index}`,
    status: "running" as const,
    cwd: `/workspace/app_${index}`,
  }));
  const aiSessions = [{
    kind: "ai-session" as const,
    name: "Planner",
    path: "session://inst_current/ses_planner",
    status: "idle" as const,
    cwd: "/workspace/planner",
  }];
  const merged = mergeAiSessionResourceMentionCatalog({
    sessionId: "ses_edited",
    cwd: "/workspace/edited",
    query: "",
    candidates: terminals,
  }, aiSessions);

  assert.equal(merged.candidates.length, 100);
  assert.equal(merged.candidates.filter((candidate) => candidate.kind === "terminal").length, 99);
  assert.equal(merged.candidates.at(-1)?.path, "session://inst_current/ses_planner");
});

test("cross-instance references require a visible, existing target", () => {
  const sessions = [{ instanceId: "inst_other", session: session("ses_target") }];
  const base = {
    references: [reference("ses_target", "inst_other")],
    currentInstanceId: "inst_current",
    currentSessionId: "ses_edited",
    sessions,
  };

  assert.doesNotThrow(() => assertAiSessionReferenceTargets({ ...base, visibleInstanceIds: new Set(["inst_other"]) }));
  assert.throws(
    () => assertAiSessionReferenceTargets({ ...base, visibleInstanceIds: new Set() }),
    (error: { code?: string }) => error.code === "AI_SESSION_REFERENCE_UNAVAILABLE",
  );
  assert.throws(
    () => assertAiSessionReferenceTargets({ ...base, visibleInstanceIds: new Set(["inst_other"]), sessions: [] }),
    (error: { code?: string }) => error.code === "AI_SESSION_REFERENCE_UNAVAILABLE",
  );
  assert.throws(
    () => assertAiSessionReferenceTargets({
      ...base,
      references: [reference("ses_edited")],
      visibleInstanceIds: new Set(["inst_current"]),
    }),
    (error: { code?: string }) => error.code === "AI_SESSION_REFERENCE_UNAVAILABLE",
  );
  assert.throws(
    () => assertAiSessionReferenceTargets({
      ...base,
      references: [{ kind: "ai-session", name: "Broken", path: "session://missing" }],
      visibleInstanceIds: new Set(["inst_other"]),
    }),
    (error: { code?: string }) => error.code === "AI_SESSION_REFERENCE_INVALID",
  );
});
