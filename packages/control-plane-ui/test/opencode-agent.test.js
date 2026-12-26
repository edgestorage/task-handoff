import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");

test("OpenCode model selection is available for registry, creation, and instance settings", () => {
  assert.match(read("src/apps/control-plane/settings/ModelSettingsSection.vue"), /value="opencode"/);
  assert.match(read("src/apps/control-plane/new-instance/RuntimeStep.vue"), /<ModelEntitySelection/);
  assert.match(read("src/apps/control-plane/new-instance/newInstanceTypes.ts"), /modelEntityIds: string\[\]/);
  assert.match(read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue"), /<ModelEntitySelection v-model="modelEntityIds"/);
  assert.match(read("src/apps/control-plane/instance-settings/instanceSettingsState.ts"), /selection\.opencodeModelHash/);
});

test("OpenCode presentation consumes provider capability and exposes no skip special case", () => {
  const panel = read("src/apps/control-plane/instance-detail/AiSessionPanel.vue");
  assert.match(read("src/components/AiAgentIcon.vue"), /opencodeIcon/);
  const sharedApprovals = read("src/apps/control-plane/action-inbox/aiSessionApprovals.ts");
  const sharedApprovalClient = fs.readFileSync(new URL("../../../packages/control-plane-client/src/approval-center.ts", import.meta.url), "utf8");
  assert.match(panel, /aiSessionApprovalDecisions\(session, props\.instance\.capabilities\?\.features\)/);
  assert.match(sharedApprovals, /sharedAiSessionApprovalDecisions/);
  assert.match(sharedApprovalClient, /directoryAiSessionProviderCapability\(capabilities, session\.agent\)/);
  assert.match(sharedApprovalClient, /provider\.actions\.approvalDecisions/);
  assert.doesNotMatch(panel, /session\.agent === ["']opencode["'].*skip/);
  const mobile = fs.readFileSync(new URL("../../../apps/mobile/src/ai-sessions/SessionWorkspace.tsx", import.meta.url), "utf8");
  assert.match(mobile, /directoryAiSessionProviderCapability\(instanceCapabilities, session\.agent\)/);
  assert.match(mobile, /providerCapability\?\.actions\.approvalDecisions/);
});
