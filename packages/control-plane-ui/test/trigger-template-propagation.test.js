import assert from "node:assert/strict";
import test from "node:test";

import {
  buildTriggerTemplatePropagationRequest,
  defaultTriggerTemplatePropagationSelection,
  summarizeTriggerTemplatePropagation,
} from "../src/apps/control-plane/triggerTemplatePropagation.ts";

function candidate(overrides = {}) {
  return {
    instanceId: "inst_1",
    instanceName: "Worker",
    candidate: {
      sessionId: "ais_1",
      sessionTriggerId: "stg_1",
      templateId: "tpl_1",
      appliedHash: "trg_aaaaaaaaaaaaaaaa",
      definitionHash: "trg_aaaaaaaaaaaaaaaa",
      forked: false,
      lifecycle: "template",
      state: "active",
      runsAccepted: 0,
      ...overrides.candidate,
    },
    ...overrides,
  };
}

test("template propagation defaults select only non-forked session triggers", () => {
  const candidates = [
    candidate(),
    candidate({ instanceId: "inst_2", candidate: { sessionId: "ais_2", sessionTriggerId: "stg_2" } }),
    candidate({ instanceId: "inst_3", candidate: { sessionId: "ais_3", sessionTriggerId: "stg_3", forked: true } }),
  ];

  assert.deepEqual(defaultTriggerTemplatePropagationSelection(candidates), [
    "inst_1:ais_1:stg_1",
    "inst_2:ais_2:stg_2",
  ]);
});

test("template propagation request carries selected identities and fork consent", () => {
  const selected = [
    candidate(),
    candidate({ instanceId: "inst_3", candidate: { sessionId: "ais_3", sessionTriggerId: "stg_3", forked: true } }),
  ];

  assert.deepEqual(buildTriggerTemplatePropagationRequest("trg_bbbbbbbbbbbbbbbb", selected), {
    definitionHash: "trg_bbbbbbbbbbbbbbbb",
    items: [
      { instanceId: "inst_1", sessionId: "ais_1", sessionTriggerId: "stg_1" },
      { instanceId: "inst_3", sessionId: "ais_3", sessionTriggerId: "stg_3" },
    ],
    includeForked: true,
  });
  assert.equal(buildTriggerTemplatePropagationRequest("trg_bbbbbbbbbbbbbbbb", [selected[0]]).includeForked, false);
});

test("template propagation summary separates item failures from unreachable instances", () => {
  const summary = summarizeTriggerTemplatePropagation({
    templateId: "tpl_1",
    configHash: "trg_bbbbbbbbbbbbbbbb",
    results: [
      { instanceId: "inst_1", sessionId: "ais_1", sessionTriggerId: "stg_1", updated: true, forked: false },
      {
        instanceId: "inst_2",
        sessionId: "ais_2",
        sessionTriggerId: "stg_2",
        updated: false,
        forked: true,
        error: { code: "FORKED", message: "Forked trigger was not updated" },
      },
    ],
    partialFailures: [
      { scope: "instance", instanceId: "inst_2", code: "ECONNREFUSED", message: "Instance offline" },
      { scope: "node", nodeId: "node_offline", code: "ECONNREFUSED", message: "Node offline" },
    ],
  });

  assert.equal(summary.success, 1);
  assert.equal(summary.failed, 2);
  assert.equal(summary.failedItems.length, 1);
  assert.deepEqual(summary.orphanFailures.map((entry) => entry.nodeId || entry.instanceId), ["node_offline"]);
});
