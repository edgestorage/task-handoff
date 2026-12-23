import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";

import {
  AiSessionDeltaResponseSchema,
  AiSessionEventType,
  AiSessionHistoryItemSchema,
  AiSessionModelSelectionSchema,
  AiSessionSummarySchema,
  AiSessionsSnapshotSchema,
  emptyAiSessionsSnapshot,
  projectAiSessionDeltaForConsumer,
  projectAiSessionHistoryItemForConsumer,
  projectAiSessionStreamEventForConsumer,
  projectAiSessionsSnapshotForConsumer,
} from "../src/ai-sessions.ts";

const now = "2026-12-22T00:00:00.000Z";
const entitySelection = {
  modelEntityId: "mdl_one",
  modelName: "shared-model",
  modelUpstreamName: "shared-upstream",
};
const builtinSelection = {
  builtinProvider: "openai" as const,
  modelName: "shared-model",
  modelUpstreamName: "shared-upstream",
};

// Compatibility for v0.0.78 (aa7986a24c7b403a30217523f37b4992676df88b):
// these validators copy the released selection, summary and event shapes that
// reject any modelSelection without a modelEntityId. They are intentionally
// independent from the current protocol schemas.
const v0078ModelSelectionSchema = z.object({
  modelEntityId: z.string().trim().min(1).max(120),
  modelName: z.string().trim().min(1).max(240),
  modelUpstreamName: z.string().trim().min(1).max(240).optional(),
});
const v0078SessionSchema = z.object({
  id: z.string().trim().min(1).max(120),
  agent: z.string().trim().min(1).max(80),
  modelSelection: v0078ModelSelectionSchema.optional(),
});
const v0078SnapshotSchema = z.object({
  sessions: z.array(v0078SessionSchema),
});
const v0078DeltaSchema = z.object({
  streamId: z.string().trim().min(1).max(240),
  instanceId: z.string().trim().min(1).max(160),
  sinceRevision: z.number().int().min(0),
  latestRevision: z.number().int().min(0),
  earliestRetainedRevision: z.number().int().min(0),
  syncRequired: z.boolean().default(false),
  events: z.array(z.discriminatedUnion("type", [
    z.object({ type: z.literal("ai-session.snapshot"), payload: z.object({ meta: z.any(), snapshot: v0078SnapshotSchema }) }),
    z.object({ type: z.literal("ai-session.patch"), payload: z.object({ meta: z.any(), upserted: z.array(v0078SessionSchema), removed: z.array(z.string()) }) }),
    z.object({ type: z.literal("ai-session.removed"), payload: z.object({ meta: z.any(), sessionIds: z.array(z.string()) }) }),
  ])),
});

function meta(revision: number) {
  return {
    streamId: "stream",
    instanceId: "instance",
    revision,
    previousRevision: revision - 1,
    traceId: `trace-${revision}`,
    generatedAt: now,
    reason: "provider-event",
  };
}

function session(id: string, title: string, selection = builtinSelection) {
  return AiSessionSummarySchema.parse({
    id,
    agent: "codex",
    providerSessionId: `thread-${id}`,
    title,
    status: "idle",
    phase: "unknown",
    startedAt: now,
    updatedAt: now,
    modelSelection: selection,
  });
}

function snapshot(sessions: Array<z.infer<typeof AiSessionSummarySchema>>) {
  return AiSessionsSnapshotSchema.parse({
    runningCount: 0,
    waitingCount: 0,
    staleCount: 0,
    sessions,
    updatedAt: now,
  });
}

function patchEvent(revision: number, sessionValue: ReturnType<typeof session>) {
  return {
    type: AiSessionEventType.Patch as const,
    payload: {
      meta: meta(revision),
      upserted: [sessionValue],
      removed: [],
    },
  };
}

test("v0.0.78 rejects built-in selections while accepting legacy writeback into the current schema", () => {
  assert.equal(v0078ModelSelectionSchema.safeParse(builtinSelection).success, false);
  assert.equal(v0078SessionSchema.safeParse(session("ses_builtin", "Built-in")).success, false);
  assert.equal(v0078ModelSelectionSchema.safeParse(entitySelection).success, true);
  assert.deepEqual(AiSessionModelSelectionSchema.parse(entitySelection), entitySelection);
  assert.deepEqual(AiSessionModelSelectionSchema.parse(builtinSelection), builtinSelection);
});

test("an unnegotiated consumer receives a same-revision snapshot instead of a patch carrying a built-in selection", () => {
  const builtin = session("ses_builtin", "Built-in session");
  const entity = session("ses_entity", "Entity session", entitySelection);
  const authority = snapshot([builtin, entity]);
  const patch = patchEvent(2, builtin);

  const projected = projectAiSessionStreamEventForConsumer(patch, undefined, { authoritySnapshot: authority });
  assert.equal(projected.type, AiSessionEventType.Snapshot);
  assert.deepEqual(projected.payload.meta, patch.payload.meta);
  if (projected.type !== AiSessionEventType.Snapshot) return;
  assert.deepEqual(projected.payload.snapshot.sessions.map((entry) => entry.id), ["ses_builtin", "ses_entity"]);
  assert.equal(projected.payload.snapshot.sessions[0].modelSelection, undefined);
  assert.deepEqual(projected.payload.snapshot.sessions[1].modelSelection, entitySelection);
  assert.equal(projected.payload.meta.revision, patch.payload.meta.revision);
  assert.equal(projected.payload.meta.previousRevision, patch.payload.meta.previousRevision);
  assert.equal(v0078DeltaSchema.parse({
    streamId: "stream",
    instanceId: "instance",
    sinceRevision: 1,
    latestRevision: 2,
    earliestRetainedRevision: 1,
    events: [projected],
  }).events.length, 1);
});

test("without an authority snapshot the fallback strips only the built-in selection and preserves the revision", () => {
  const patch = patchEvent(2, session("ses_builtin", "Built-in session"));
  const projected = projectAiSessionStreamEventForConsumer(patch, undefined);
  assert.equal(projected.type, AiSessionEventType.Patch);
  if (projected.type !== AiSessionEventType.Patch) return;
  assert.deepEqual(projected.payload.meta, patch.payload.meta);
  assert.equal(projected.payload.upserted[0].modelSelection, undefined);
  assert.equal(projected.payload.upserted[0].title, "Built-in session");
  assert.equal(v0078DeltaSchema.parse({
    streamId: "stream",
    instanceId: "instance",
    sinceRevision: 1,
    latestRevision: 2,
    earliestRetainedRevision: 1,
    events: [projected],
  }).events[0].type, AiSessionEventType.Patch);
});

test("a consumer that opts into built-in providers retains the original patch and selection", () => {
  const builtin = session("ses_builtin", "Built-in session");
  const patch = patchEvent(2, builtin);
  const projected = projectAiSessionStreamEventForConsumer(
    patch,
    { subagents: true, nextInputSuggestion: true, resourceMentions: true, browserTargetMentions: true, sideChats: true, builtinProviders: ["openai"] },
    { authoritySnapshot: snapshot([builtin]) },
  );
  assert.equal(projected.type, AiSessionEventType.Patch);
  if (projected.type !== AiSessionEventType.Patch) return;
  assert.deepEqual(projected.payload, patch.payload);
});

test("delta projection resolves the authority snapshot for each revision independently", () => {
  const revisionTwo = session("ses_builtin", "Version 2");
  const revisionThree = session("ses_builtin", "Version 3");
  const delta = AiSessionDeltaResponseSchema.parse({
    streamId: "stream",
    instanceId: "instance",
    sinceRevision: 1,
    latestRevision: 3,
    earliestRetainedRevision: 1,
    events: [patchEvent(2, revisionTwo), patchEvent(3, revisionThree)],
  });
  const snapshots = new Map([
    [2, snapshot([revisionTwo])],
    [3, snapshot([revisionThree])],
  ]);

  const projected = projectAiSessionDeltaForConsumer(delta, undefined, { authoritySnapshotsByRevision: snapshots });
  assert.deepEqual(projected.events.map((event) => event.type), [AiSessionEventType.Snapshot, AiSessionEventType.Snapshot]);
  assert.deepEqual(projected.events.map((event) => event.payload.meta.revision), [2, 3]);
  const first = projected.events[0];
  const last = projected.events[1];
  if (first.type !== AiSessionEventType.Snapshot || last.type !== AiSessionEventType.Snapshot) return;
  assert.equal(first.payload.snapshot.sessions[0].title, "Version 2");
  assert.equal(first.payload.snapshot.sessions[0].modelSelection, undefined);
  assert.equal(last.payload.snapshot.sessions[0].title, "Version 3");
  assert.equal(last.payload.snapshot.sessions[0].modelSelection, undefined);
  assert.equal(v0078DeltaSchema.safeParse({
    streamId: "stream",
    instanceId: "instance",
    sinceRevision: 1,
    latestRevision: 3,
    earliestRetainedRevision: 1,
    events: projected.events,
  }).success, true);

  const optedIn = projectAiSessionDeltaForConsumer(
    delta,
    { subagents: true, nextInputSuggestion: true, resourceMentions: true, browserTargetMentions: true, sideChats: true, builtinProviders: ["openai"] },
    { authoritySnapshotsByRevision: snapshots },
  );
  assert.deepEqual(optedIn.events.map((event) => event.type), [AiSessionEventType.Patch, AiSessionEventType.Patch]);
  assert.deepEqual(optedIn.events.map((event) => event.payload.meta.revision), [2, 3]);
  const optedFirst = optedIn.events[0];
  if (optedFirst.type !== AiSessionEventType.Patch) return;
  assert.deepEqual(optedFirst.payload.upserted[0].modelSelection, builtinSelection);
});

test("snapshot and history projections hide built-in selections from unnegotiated consumers", () => {
  const builtin = session("ses_builtin", "Built-in session");
  const entity = session("ses_entity", "Entity session", entitySelection);
  const authority = snapshot([builtin, entity]);
  const compatible = projectAiSessionsSnapshotForConsumer(authority, undefined);
  assert.equal(compatible.sessions[0].modelSelection, undefined);
  assert.deepEqual(compatible.sessions[1].modelSelection, entitySelection);
  assert.equal(v0078SnapshotSchema.safeParse(compatible).success, true);

  const optedIn = projectAiSessionsSnapshotForConsumer(authority, { builtinProviders: ["openai"] });
  assert.deepEqual(optedIn.sessions[0].modelSelection, builtinSelection);

  const history = AiSessionHistoryItemSchema.parse({
    ...builtin,
    creationSource: "ai-session",
    cwd: "/workspace",
    lastActiveAt: now,
    archivedAt: now,
  });
  assert.equal(projectAiSessionHistoryItemForConsumer(history, undefined).modelSelection, undefined);
  assert.deepEqual(projectAiSessionHistoryItemForConsumer(history, { builtinProviders: ["openai"] }).modelSelection, builtinSelection);

  assert.deepEqual(projectAiSessionsSnapshotForConsumer(emptyAiSessionsSnapshot(now), undefined), emptyAiSessionsSnapshot(now));
});
