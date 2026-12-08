import assert from "node:assert/strict";
import test from "node:test";
import {
  SessionTriggerMemberDirectorySnapshotSchema,
  TriggerChangedEventSchema,
  TriggerTemplateCatalogSnapshotSchema,
} from "../src/triggers.ts";

test("trigger member directory strips additive fields and keeps temporary members scoped to their session", () => {
  const snapshot = SessionTriggerMemberDirectorySnapshotSchema.parse({
    revision: 3,
    futureEnvelopeField: true,
    members: [{
      sessionId: "ais_one",
      sessionTriggerId: "stg_one",
      definitionHash: "trg_0123456789abcdef",
      state: "active",
      lifecycle: "temporary",
      target: { type: "ai-session", aiSessionId: "ais_one" },
      prompt: "must not cross the membership boundary",
      futureMemberField: true,
    }],
  });
  assert.equal(snapshot.members.length, 1);
  assert.equal(snapshot.members[0].templateId, undefined);
  assert.equal("prompt" in snapshot.members[0], false);
  assert.equal("futureMemberField" in snapshot.members[0], false);
});

test("template catalog and changed events ignore unknown fields", () => {
  const catalog = TriggerTemplateCatalogSnapshotSchema.parse({
    revision: 7,
    futureEnvelopeField: true,
    templates: [{
      templateId: "tpl_one",
      template: {
        templateId: "tpl_one",
        definitionHash: "trg_0123456789abcdef",
        name: "Template",
        source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
        action: { promptTemplate: "Continue" },
        policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
        createdAt: "2026-12-08T00:00:00.000Z",
        updatedAt: "2026-12-08T00:00:00.000Z",
        futureTemplateField: true,
      },
      members: [{
        instanceId: "inst_one",
        sessionId: "ais_one",
        sessionTriggerId: "stg_one",
        templateId: "tpl_one",
        definitionHash: "trg_0123456789abcdef",
        state: "active",
        lifecycle: "template",
        target: { type: "ai-session", aiSessionId: "ais_one" },
        revision: 7,
        futureMemberField: true,
      }],
      futureEntryField: true,
    }],
  });
  assert.equal(catalog.templates[0].members.length, 1);
  assert.equal("futureTemplateField" in catalog.templates[0].template!, false);

  const event = TriggerChangedEventSchema.parse({
    scope: "control-plane",
    resourceKind: "template",
    change: "upsert",
    revision: 8,
    templateId: "tpl_one",
    futureEventField: "ignored",
  });
  assert.equal(event.templateId, "tpl_one");
  assert.equal("futureEventField" in event, false);
});
