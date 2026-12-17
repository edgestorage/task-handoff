import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("node onboarding is reachability-driven instead of transport tabs", () => {
  const dialog = read("src/apps/control-plane/settings/NodeOnboardingDialog.vue");
  assert.match(dialog, /"network" \| "target" \| "connect" \| "complete"/);
  assert.match(dialog, /probeControlPlaneOrigin/);
  assert.match(dialog, /selectReachability/);
  assert.match(dialog, /agentInstalled/);
  assert.match(dialog, /nodeAgentPublic/);
  assert.doesNotMatch(dialog, /<Tabs|<TabsTrigger/);
});

test("node onboarding reuses authoritative connection APIs and invite identity", () => {
  const dialog = read("src/apps/control-plane/settings/NodeOnboardingDialog.vue");
  assert.match(dialog, /createNodeJoinInvite/);
  assert.match(dialog, /nodeAgentInstallCommand/);
  assert.match(dialog, /createNode\(/);
  assert.match(dialog, /claimControlPlaneProxyNode/);
  assert.match(dialog, /event\.inviteId !== joinInvite\.value\?\.id/);
  assert.match(dialog, /controlPlaneQueryKeys\.nodes/);
  assert.match(dialog, /props\.nodes\.find/);
});

test("node onboarding recovers initial/reconnected invite snapshots without polling", () => {
  const dialog = read("src/apps/control-plane/settings/NodeOnboardingDialog.vue");
  assert.match(dialog, /queryKey: computed\(\(\) => controlPlaneQueryKeys\.nodeJoinInviteStatus/);
  assert.match(dialog, /status\.nodeId/);
  assert.doesNotMatch(dialog, /scheduleInviteStatusPoll|INVITE_STATUS_POLL_MS/);
  assert.match(read("src/api/queryInvalidation.ts"), /nodeEnrollment:.*nodeJoinInviteStatus/);
});

test("an installed Node Agent can connect from the UI or the local IPC command", () => {
  const dialog = read("src/apps/control-plane/settings/NodeOnboardingDialog.vue");
  assert.match(dialog, /reverseConnectionMethod = ref<"ui" \| "command">\("ui"\)/);
  assert.match(dialog, /settings\.nodeOnboarding\.reverse\.useUi/);
  assert.match(dialog, /settings\.nodeOnboarding\.reverse\.useCommand/);
  assert.match(dialog, /settings\.nodeOnboarding\.reverse\.uiStepAdd/);
  assert.match(dialog, /copyReverseValue\('url'\)/);
  assert.match(dialog, /copyReverseValue\('token'\)/);
  assert.match(dialog, /copyReverseValue\('command'\)/);
  assert.match(dialog, /nodeAgentConnectCommand/);
  assert.match(dialog, /reverseConnectionMethod\.value = "ui"/);
});

test("node onboarding can switch the installer script next to the copy action", () => {
  const dialog = read("src/apps/control-plane/settings/NodeOnboardingDialog.vue");
  assert.match(dialog, /installerSource = ref<NodeAgentInstallerSource>\(DEFAULT_NODE_AGENT_INSTALLER_SOURCE\)/);
  assert.match(dialog, /<NodeAgentInstallerSourceToggle v-if="agentInstalled === false && installMethod === \'host\'" v-model="installerSource" \/>/);
  assert.match(dialog, /installerSource: installerSource\.value/);
  assert.match(dialog, /installerSource\.value = DEFAULT_NODE_AGENT_INSTALLER_SOURCE/);
  assert.match(dialog, /watch\(installerSource, \(\) => \{\n  if \(copiedReverseValue\.value === "command"\) copiedReverseValue\.value = undefined;/);
});

test("node onboarding keeps secrets local and clears them on completion and close", () => {
  const dialog = read("src/apps/control-plane/settings/NodeOnboardingDialog.vue");
  assert.match(dialog, /joinInvite\.value = undefined/);
  assert.match(dialog, /directDraft\.joinToken = ""/);
  assert.match(dialog, /proxyDraft\.inviteToken = ""/);
  assert.doesNotMatch(dialog, /localStorage|sessionStorage|URLSearchParams/);
  assert.match(dialog, /type="password"/);
});

test("node onboarding constrains the dialog and scrolls only its content", () => {
  const dialog = read("src/apps/control-plane/settings/NodeOnboardingDialog.vue");
  const content = read("src/apps/control-plane/settings/NodeSetupContent.vue");
  assert.match(dialog, /<NodeSetupContent[\s\S]*:steps="steps"[\s\S]*:step="step"/);
  assert.match(content, /<\/header>\s*<ScrollArea :key="step" class="setup-scroll" :horizontal="false">[\s\S]*<\/ScrollArea>\s*<DialogFooter/);
  assert.match(content, /grid-template-rows: auto minmax\(0, 1fr\) auto/);
  assert.match(content, /:aria-current="item\.id === step \? 'step' : undefined"/);
  assert.match(content, /<Check v-if="index < stepIndex"/);
  assert.doesNotMatch(dialog + content, /font-size:\s*(?:[0-9]|1[01])px/);
});

test("the wizard keeps Helm confirmation separate from host installation and waits for automatic reachability", () => {
  const dialog = read("src/apps/control-plane/settings/NodeOnboardingDialog.vue");
  assert.match(dialog, /@installed="helmInstalled = true"/);
  assert.match(dialog, /decision.probe.status === 'checking' && decision.selection.source !== 'user'/);
  assert.match(dialog, /if \(installMethod.value === 'kubernetes' && !helmInstalled.value\) return false/);
  assert.match(dialog, /return installMethod.value === 'kubernetes' \|\| agentInstalled.value !== undefined/);
});

test("the general node wizard leaves cloud relay to its standalone wizard", () => {
  const dialog = read("src/apps/control-plane/settings/NodeOnboardingDialog.vue");
  assert.doesNotMatch(dialog, /cloudRelaySelected|accountNodeItems|claimCloudAccountNode|createCloudNodeBindingToken/);
  assert.doesNotMatch(dialog, /connectionPath === 'cloud'|open-cloud-settings/);
});

test("the first onboarding step redirects unsure users to the standalone cloud wizard", () => {
  const dialog = read("src/apps/control-plane/settings/NodeOnboardingDialog.vue");
  assert.match(dialog, /cloudNodeEnabled/);
  assert.match(dialog, /settings\.nodeOnboarding\.network\.cloudOptionTitle/);
  assert.match(dialog, /settings\.nodeOnboarding\.network\.cloudOptionDescription/);
  assert.match(dialog, /settings\.nodeOnboarding\.network\.cloudOptionAction/);
  assert.match(dialog, /emit\('open-cloud-node-wizard'\)/);
});
