import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("cloud node onboarding is a standalone source and connection flow", () => {
  const dialog = read("src/apps/control-plane/settings/CloudNodeOnboardingDialog.vue");
  assert.match(dialog, /"source" \| "connect" \| "approval" \| "complete"/);
  assert.match(dialog, /settings\.nodeRelay\.sourceExisting/);
  assert.match(dialog, /settings\.nodeRelay\.sourceNew/);
  assert.match(dialog, /cloudRelayUsable/);
  assert.doesNotMatch(dialog, /scopes\?\.nodeRelay|cloudRelayScopeEnabled|unavailableScope/);
  assert.match(dialog, /settings\.nodeRelay\.unavailableSignedIn/);
  assert.match(dialog, /emit\('open-cloud-settings'\)/);
  assert.match(dialog, /claimCloudAccountNode/);
  assert.match(dialog, /connectCloudAccountNodeWithTrustRetry\(\{/);
  assert.match(dialog, /reapply: \(\) => reapplyCloudAccountNodeClaim\(nodeHandle\)/);
  assert.match(dialog, /createCloudNodeBindingToken/);
  assert.match(dialog, /cancelCloudNodeBindingToken/);
  assert.match(dialog, /accountNodeAccess/);
  assert.match(dialog, /item\.access\?\.kind === 'shared'/);
  assert.match(dialog, /connectAccountNode\(item\.nodeHandle\)/);
});

test("cloud node approval is displayed as the step after connecting", () => {
  const dialog = read("src/apps/control-plane/settings/CloudNodeOnboardingDialog.vue");
  assert.equal((dialog.match(/<CloudNodeTrustStatus/g) || []).length, 1);
  assert.match(dialog, /<section v-else-if="step === 'approval' && attempt" class="cloud-node-onboarding-section">/);
  assert.match(dialog, /settings\.nodeRelay\.onboardingSteps\.approval/);
  assert.match(dialog, /<template v-else-if="step === 'approval'">\n\s*<Button v-if="attemptCanGoBack" type="button" variant="outline" @click="goBackFromApproval">\n\s*<ArrowLeft :size="14" \/><span>\{\{ t\("common\.actions\.back"\) \}\}<\/span>\n\s*<\/Button>\n\s*<Button type="button" variant="outline" @click="closeDialog">\{\{ t\("common\.actions\.close"\) \}\}<\/Button>/);
  assert.match(dialog, /<NodeSetupContent[\s\S]*:steps="steps"[\s\S]*:step="step"/);
  const steps = dialog.match(/const steps = computed\(\(\) => \[([\s\S]*?)\]\)/)?.[1] || "";
  assert.deepEqual(Array.from(steps.matchAll(/id: "(\w+)"/g), (match) => match[1]), ["source", "connect", "approval", "complete"]);
  assert.match(dialog, /if \(step\.value === "connect" && attempt\.value\.phase !== "submitting" && attemptHasJoinIdentity\.value\) \{\n    step\.value = "approval";/);
  assert.match(dialog, /step\.value = hasJoinIdentity \? "approval" : "connect";/);
  assert.match(dialog, /if \(!node \|\| \(attempt\.value\.install && node\.status !== 'online'\)\) return;\s*step\.value = "complete";/);
  assert.match(dialog, /const hasJoinIdentity = Boolean\(attempt\.value\.nodeHandle \|\| attempt\.value\.trust\)/);
  assert.match(dialog, /const attemptCanGoBack = computed\(\(\) => Boolean\(attempt\.value\n\s*&& \["submitting", "waiting-node-trust"\]\.includes\(attempt\.value\.phase\)\)\)/);
});

test("cloud node onboarding derives query readiness before creating the query", () => {
  const dialog = read("src/apps/control-plane/settings/CloudNodeOnboardingDialog.vue");
  const readiness = dialog.indexOf("const cloudRelayUsable = computed");
  const directory = dialog.indexOf("const directory = useCloudAccountNodesQuery");
  const relay = dialog.indexOf("const relay = useCloudNodeRelayQuery");
  assert.ok(readiness >= 0, "cloudRelayUsable is declared");
  assert.ok(directory >= 0, "account nodes directory query is declared");
  assert.ok(relay >= 0, "cloud node relay query is declared");
  assert.ok(readiness < directory && readiness < relay, "cloudRelayUsable must be initialized before the queries read it");
  assert.doesNotMatch(dialog, /useCloudAccountNodesQuery\(\{[\s\S]*?refetchIntervalMs/);
  assert.doesNotMatch(dialog, /useCloudNodeRelayQuery\(\{[\s\S]*?refetchIntervalMs/);
});

test("cloud node onboarding shows one generated command for the selected node state", () => {
  const dialog = read("src/apps/control-plane/settings/CloudNodeOnboardingDialog.vue");
  assert.match(dialog, /commandMode = ref<CommandMode>\("install"\)/);
  assert.match(dialog, /const command = bindingToken\.value\?\.installCommand \?\? ""/);
  assert.match(dialog, /withNodeAgentInstallerSource\(command, \{ controlPlaneUrl: props\.controlPlaneUrl, installerSource: installerSource\.value \}\)/);
  assert.match(dialog, /bindingToken\.value\?\.command/);
  assert.match(dialog, /installerSource = ref<NodeAgentInstallerSource>\(DEFAULT_NODE_AGENT_INSTALLER_SOURCE\)/);
  assert.match(dialog, /watch\(installerSource, \(\) => \{\n  copied\.value = false;/);
  assert.match(dialog, /<NodeAgentInstallerSourceToggle v-if="installMethod === 'host' && commandMode === 'install'" v-model="installerSource" \/>/);
  assert.match(dialog, /<Tabs v-if="installMethod === 'host'" v-model="commandMode">/);
  assert.match(dialog, /<TabsTrigger value="install">/);
  assert.match(dialog, /<TabsTrigger value="bind">/);
  assert.doesNotMatch(dialog, /cloud-node-onboarding-source-switch/);
  assert.equal((dialog.match(/<ScrollArea class="cloud-node-onboarding-command-code">\n\s*<pre tabindex="0"><code>\{\{ generatedCommand \}\}<\/code><\/pre>/g) || []).length, 1);

  const tokenStart = dialog.indexOf('<div class="cloud-node-onboarding-command-card">');
  const tokenEnd = dialog.indexOf('</template>', tokenStart);
  const tokenSection = dialog.slice(tokenStart, tokenEnd);
  assert.match(tokenSection, /settings\.nodeRelay\.commandOnce/);
  assert.match(tokenSection, /settings\.nodeRelay\.installCommand/);
  assert.match(tokenSection, /settings\.nodeRelay\.bindCommand/);
});

test("the generated command groups its actions into one compact card", () => {
  const dialog = read("src/apps/control-plane/settings/CloudNodeOnboardingDialog.vue");
  assert.match(dialog, /class="cloud-node-onboarding-command-footer"/);
  assert.match(dialog, /class="cloud-node-onboarding-command-cancel"/);
  assert.match(dialog, /<ScrollArea class="cloud-node-onboarding-command-code">/);
  assert.match(dialog, /\.cloud-node-onboarding-command-code :deep\(pre\) \{[\s\S]*?white-space: pre;/);
  assert.doesNotMatch(dialog, /variant="destructive"[^>]*cancelBindingToken/);
});

test("cloud account nodes use the compact settings-style separated list", () => {
  const dialog = read("src/apps/control-plane/settings/CloudNodeOnboardingDialog.vue");
  assert.match(dialog, /<ul v-else-if="accountNodeItems\.length" class="cloud-node-onboarding-account-list">/);
  assert.match(dialog, /class="cloud-node-onboarding-account-item"/);
  assert.match(dialog, /\.cloud-node-onboarding-account-list \{[\s\S]*?overflow: hidden;[\s\S]*?border: 1px solid var\(--line\);[\s\S]*?border-radius: 8px;/);
  assert.match(dialog, /\.cloud-node-onboarding-account-item \+ \.cloud-node-onboarding-account-item \{\s*border-top: 1px solid var\(--line\);/);
});
