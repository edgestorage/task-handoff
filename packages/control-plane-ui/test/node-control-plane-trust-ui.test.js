import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  mergeActionInboxItems,
  nodeControlPlaneTrustInboxItems,
  nodeControlPlaneTrustProjection,
} from "../src/apps/control-plane/action-inbox/items.ts";
import { cloudNodeTrustForNode, cloudNodeTrustPhase } from "../src/apps/control-plane/settings/cloudNodeTrust.ts";
import {
  beginApprovedCloudInstall,
  beginCloudNodeOnboarding,
  expireCloudNodeReapplyWait,
  reapplyCloudNodeOnboarding,
  resetCloudNodeOnboarding,
  resumeCloudNodeOnboarding,
  retryableCloudInstallHandle,
  setCloudNodeOnboardingNodeHandle,
  setCloudNodeOnboardingToken,
  syncCloudNodeOnboarding,
  useCloudNodeOnboardingAttempt,
} from "../src/apps/control-plane/settings/cloudNodeOnboardingAttempt.ts";

const root = new URL("../src/apps/control-plane/", import.meta.url);
const read = (relativePath) => fs.readFileSync(new URL(relativePath, root), "utf8");

function trust(overrides = {}) {
  return {
    nodeHandle: "node_handle_a",
    nodeId: "node_a",
    displayName: "Build host",
    state: "pending",
    reason: "first-seen",
    controlPlaneId: "cp_a",
    controlPlaneFingerprint: `sha256:${"A".repeat(43)}`,
    comparisonCode: "AAAA-BBBB-CCCC-DDDD",
    requestId: "cptreq_a",
    requestedAt: "2026-10-26T08:00:00.000Z",
    expiresAt: "2026-10-27T08:00:00.000Z",
    observedAt: "2026-10-26T08:00:01.000Z",
    ...overrides,
  };
}

function snapshot(nodeTrust, overrides = {}) {
  return {
    signedIn: true,
    items: [],
    nodeRelay: {
      channels: [],
      claims: [],
      errors: [],
      onboarding: [],
      trust: nodeTrust,
      ...overrides,
    },
  };
}

test("approved installation joins only the matching active fingerprint and node, never the most recent hint", context => {
  context.after(resetCloudNodeOnboarding);
  const fingerprint = `sha256:${"a".repeat(43)}`;
  const entry = { nodeHandle: "node_handle_a", publicKeyFingerprint: fingerprint, status: "active" };
  const sync = (items, requests, channels = [], nodes = []) => syncCloudNodeOnboarding({ ...snapshot(requests, { channels,
    onboarding: [{ nodeHandle: "other" }], claims: [{ nodeHandle: "node_handle_a" }] }), items }, undefined, nodes);
  beginApprovedCloudInstall("node_a", fingerprint);
  const restored = { ...snapshot([]), items: [entry] };
  assert.equal(retryableCloudInstallHandle(restored), entry.nodeHandle);
  assert.equal(retryableCloudInstallHandle({ ...restored, signedIn: false }), undefined);
  assert.equal(retryableCloudInstallHandle({ ...restored, items: [entry, { ...entry, nodeHandle: "other" }] }), undefined);
  assert.equal(retryableCloudInstallHandle({ ...snapshot([trust()]), items: [entry] }), undefined);
  assert.equal(sync([{ ...entry, publicKeyFingerprint: "wrong" }], [trust()]).nodeHandle, undefined);
  assert.equal(sync([{ ...entry, status: "revoked" }], [trust()]).nodeHandle, undefined);
  assert.equal(sync([entry], [trust({ nodeId: "other" })]).nodeHandle, undefined);
  assert.equal(sync([entry, { ...entry, nodeHandle: "other" }], [trust(), trust({ nodeHandle: "other" })]).nodeHandle, undefined);
  assert.equal(sync([entry], [trust()]).phase, "waiting-node-trust");
  assert.equal(sync([entry], [], [{ nodeHandle: entry.nodeHandle, nodeId: "other", connected: true }]).phase, "approved-connecting");
  const channels = [{ nodeHandle: entry.nodeHandle, nodeId: "node_a", connected: true }];
  const online = [{ id: 'node_a', status: 'online' }];
  assert.equal(sync([entry], [], channels, [{ id: 'node_a', status: 'unknown' }]).phase, 'approved-connecting');
  assert.equal(sync([entry], [], channels, [{ id: 'node_b', status: 'online' }]).phase, 'approved-connecting');
  assert.notEqual(sync([{ ...entry, publicKeyFingerprint: 'wrong' }], [], channels, online).phase, 'complete');
  assert.notEqual(sync([{ ...entry, status: 'revoked' }], [], channels, online).phase, 'complete');
  const completed = sync([entry], [], channels, online);
  assert.equal(completed.phase, "complete");
  assert.equal(completed.nodeId, "node_a");
  assert.equal(completed.token, undefined);
});

test("online node Control Plane trust projects only pending outcomes into the shared inbox", () => {
  const pending = trust();
  const items = nodeControlPlaneTrustInboxItems([
    pending,
    trust({ nodeId: "node_b", state: "rejected" }),
    trust({ nodeId: "node_c", requestId: undefined }),
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].trust.requestId, "cptreq_a");
  assert.equal(items[0].nodeId, "node_a");
  const merged = mergeActionInboxItems([], [], [], undefined, [pending]);
  assert.equal(merged.some((item) => item.type === "node-control-plane-trust"), true);
});

test("managed node trust snapshots are the approval inbox source", () => {
  const request = {
    requestId: "cptreq_managed",
    status: "pending",
    reason: "first-seen",
    controlPlaneId: "cp_managed",
    fingerprint: `sha256:${"M".repeat(43)}`,
    comparisonCode: "MMMM-NNNN-PPPP-QQQQ",
    nodeHandle: "node_handle_a",
    requestedAt: "2026-10-26T08:00:00.000Z",
    lastSeenAt: "2026-10-26T08:00:03.000Z",
    expiresAt: "2026-10-27T08:00:00.000Z",
  };
  const projected = nodeControlPlaneTrustProjection({ id: "node_a", name: "Build host" }, request);
  assert.equal(projected.nodeId, "node_a");
  assert.equal(projected.displayName, "Build host");
  assert.equal(projected.controlPlaneFingerprint, request.fingerprint);
  assert.equal(projected.observedAt, request.lastSeenAt);

  assert.equal(projected.requestId, request.requestId);
  assert.equal(nodeControlPlaneTrustInboxItems([projected]).length, 1);

  const workbench = read("ControlPlaneWorkbench.vue");
  assert.match(workbench, /useNodeControlPlaneTrustInbox\(/);
  assert.match(workbench, /deviceTrustStore\.snapshot\.value,\s*managedNodeControlPlaneTrust\.trust\.value,/);
  assert.doesNotMatch(workbench, /nodeControlPlaneTrust\.data\.value\?\.nodeRelay\.trust/);
});

test("onboarding attempt waits for node trust, recovers after approval and remains terminal after rejection", () => {
  resetCloudNodeOnboarding();
  beginCloudNodeOnboarding("new", "Build host");
  setCloudNodeOnboardingToken({
    tokenId: "token_a",
    expiresAt: "2026-10-27T08:00:00.000Z",
    command: "bind",
    installCommand: "install",
  });
  syncCloudNodeOnboarding(snapshot([], { onboarding: [{ nodeHandle: "node_handle_a", tokenId: "token_a", at: "2026-10-26T08:00:00.000Z" }] }));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.nodeHandle, "node_handle_a");

  syncCloudNodeOnboarding(snapshot([trust()]));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "waiting-node-trust");
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.trust?.comparisonCode, "AAAA-BBBB-CCCC-DDDD");

  syncCloudNodeOnboarding(snapshot([], { claims: [{ nodeHandle: "node_handle_a", requestedAt: "2026-10-26T08:00:30.000Z" }] }));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "approved-connecting");

  syncCloudNodeOnboarding(snapshot([], { channels: [{ nodeHandle: "node_handle_a", nodeId: "node_a", allocationId: "allocation_a", connectedAt: "2026-10-26T08:01:00.000Z", connected: true }] }));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "complete");
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.nodeId, "node_a");

  resetCloudNodeOnboarding();
  beginCloudNodeOnboarding("existing");
  setCloudNodeOnboardingNodeHandle("node_handle_a");
  syncCloudNodeOnboarding(snapshot([trust({ state: "rejected", reason: "rejected" })]));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "rejected");
  syncCloudNodeOnboarding(snapshot([], { channels: [{ nodeHandle: "node_handle_a", nodeId: "node_a", allocationId: "allocation_a", connectedAt: "2026-10-26T08:02:00.000Z", connected: true }] }));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "rejected");
  resetCloudNodeOnboarding();
});

test("a cancelled join clears the attempt once the snapshot drops its claim and trust", () => {
  resetCloudNodeOnboarding();
  beginCloudNodeOnboarding("existing");
  setCloudNodeOnboardingNodeHandle("node_handle_a");
  syncCloudNodeOnboarding(snapshot([trust()], { claims: [{ nodeHandle: "node_handle_a", requestedAt: "2026-10-26T08:00:00.000Z" }] }));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "waiting-node-trust");

  syncCloudNodeOnboarding(snapshot([], { claims: [{ nodeHandle: "node_handle_a", requestedAt: "2026-10-26T08:00:00.000Z" }] }));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "approved-connecting");

  syncCloudNodeOnboarding(snapshot([]));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value, undefined);
});

test("cancelling the join from another entry point ends the attempt instead of reporting approval", () => {
  resetCloudNodeOnboarding();
  beginCloudNodeOnboarding("existing");
  setCloudNodeOnboardingNodeHandle("node_handle_a");
  syncCloudNodeOnboarding(snapshot([trust()], { claims: [{ nodeHandle: "node_handle_a", requestedAt: "2026-10-26T08:00:00.000Z" }] }));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "waiting-node-trust");

  // The other entry point releases the claim and drops the trust request in one
  // snapshot. Without a surviving claim there is no approval to report, so the
  // attempt must end rather than enter "approved-connecting".
  syncCloudNodeOnboarding(snapshot([]));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value, undefined);
});

test("an explicitly retried rejected attempt can resume and observe a new pending request", () => {
  resetCloudNodeOnboarding();
  beginCloudNodeOnboarding("existing");
  setCloudNodeOnboardingNodeHandle("node_handle_a");
  syncCloudNodeOnboarding(snapshot([trust({ state: "rejected", reason: "rejected" })]));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "rejected");

  resumeCloudNodeOnboarding();
  syncCloudNodeOnboarding(snapshot([trust({ requestId: "cptreq_retried" })]));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "waiting-node-trust");
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.trust?.requestId, "cptreq_retried");
  resetCloudNodeOnboarding();
});

test("a resumed attempt selects the newest trust request instead of an old rejected outcome", () => {
  resetCloudNodeOnboarding();
  beginCloudNodeOnboarding("existing");
  setCloudNodeOnboardingNodeHandle("node_handle_a");
  syncCloudNodeOnboarding(snapshot([trust({ state: "rejected", reason: "rejected" })]));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "rejected");

  resumeCloudNodeOnboarding();
  syncCloudNodeOnboarding(snapshot([
    trust({ state: "rejected", reason: "rejected", requestedAt: "2026-10-26T08:00:00.000Z" }),
    trust({ requestId: "cptreq_new", requestedAt: "2026-10-26T09:00:00.000Z" }),
  ]));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "waiting-node-trust");
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.trust?.requestId, "cptreq_new");
  resetCloudNodeOnboarding();
});

test("an explicit reapply ignores only the replaced request ID", () => {
  resetCloudNodeOnboarding();
  beginCloudNodeOnboarding("existing");
  setCloudNodeOnboardingNodeHandle("node_handle_a");
  syncCloudNodeOnboarding(snapshot([trust({ state: "rejected", reason: "rejected" })]));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "rejected");

  reapplyCloudNodeOnboarding();
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "submitting");
  syncCloudNodeOnboarding(snapshot([trust({ state: "rejected", reason: "rejected" })]));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "submitting");

  // The new request must be recognized even if the server clock is behind the
  // browser that initiated the reapply.
  syncCloudNodeOnboarding(snapshot([trust({ requestId: "cptreq_reapplied", requestedAt: "2026-10-31T08:00:00.000Z", observedAt: "2020-01-01T00:00:00.000Z" })]));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "waiting-node-trust");
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.trust?.requestId, "cptreq_reapplied");
  resetCloudNodeOnboarding();
});

test("an unconfirmed reapply leaves submitting after a bounded wait and stays retryable", () => {
  resetCloudNodeOnboarding();
  beginCloudNodeOnboarding("existing");
  setCloudNodeOnboardingNodeHandle("node_handle_a");
  syncCloudNodeOnboarding(snapshot([trust({ state: "rejected", reason: "rejected" })]));
  reapplyCloudNodeOnboarding(1_000, 30_000);
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "submitting");

  assert.equal(expireCloudNodeReapplyWait(30_999, "No response"), false);
  assert.equal(expireCloudNodeReapplyWait(31_000, "No response"), true);
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "rejected");
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.error, "No response");
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.reapplyDeadlineAt, undefined);
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.ignoredTrustRequestId, "cptreq_a");

  // A second attempt must keep ignoring the same old terminal outcome until a
  // newly generated request ID appears.
  reapplyCloudNodeOnboarding(31_000, 30_000);
  syncCloudNodeOnboarding(snapshot([trust({ state: "rejected", reason: "rejected" })]));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "submitting");
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.ignoredTrustRequestId, "cptreq_a");
  resetCloudNodeOnboarding();
});

test("transport diagnostics do not replace a signed pending approval outcome", () => {
  resetCloudNodeOnboarding();
  beginCloudNodeOnboarding("existing");
  setCloudNodeOnboardingNodeHandle("node_handle_a");
  syncCloudNodeOnboarding(snapshot([trust({ observedAt: "2026-10-26T08:00:01.000Z" })]));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "waiting-node-trust");

  syncCloudNodeOnboarding(snapshot([trust({ observedAt: "2026-10-26T08:00:01.000Z" })], {
    errors: [{ nodeHandle: "node_handle_a", code: "NODE_RELAY_TRUST_TIMEOUT", message: "Node Agent did not answer the trust probe.", at: "2026-10-26T08:00:22.000Z" }],
  }));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "waiting-node-trust");
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.trust?.requestId, "cptreq_a");
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.error, "Node Agent did not answer the trust probe.");

  syncCloudNodeOnboarding(snapshot([trust({ observedAt: "2026-10-26T08:00:23.000Z", requestId: "cptreq_fresh" })]));
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "waiting-node-trust");
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.trust?.requestId, "cptreq_fresh");
  resetCloudNodeOnboarding();
});

test("reusing an active attempt keeps the latest operator-provided name", () => {
  resetCloudNodeOnboarding();
  beginCloudNodeOnboarding("new", "Old name");
  const reused = beginCloudNodeOnboarding("new", "New name");
  assert.equal(reused.displayName, "New name");
  resetCloudNodeOnboarding();
});

test("dialog close and back only hide the view while explicit cancel owns join cancellation", () => {
  const dialog = read("settings/CloudNodeOnboardingDialog.vue");
  assert.match(dialog, /function goBack\(\) \{\s*step\.value = "source";\s*\}/);
  assert.match(dialog, /function goBackFromApproval\(\) \{\n\s*if \(attempt\.value\) displayNameDraft\.value = attempt\.value\.displayName \|\| displayNameDraft\.value;\n\s*resetCloudNodeOnboarding\(\);\n\s*copied\.value = false;\n\s*step\.value = "connect";\n\s*\}/);
  assert.doesNotMatch(dialog, /function goBackFromApproval\(\) \{[\s\S]*?cancelBindingToken/);
  assert.doesNotMatch(dialog, /function goBackFromApproval\(\) \{[\s\S]*?cancelCloudNodeBindingToken/);
  assert.match(dialog, /function closeDialog\(\) \{\s*clearCloudNodeOnboardingCode\(\);\s*stopClock\(\);\s*if \(attempt\.value\?\.phase === "complete"\) resetCloudNodeOnboarding\(\);\s*emit\("close"\);\s*\}/);
  assert.doesNotMatch(dialog, /function closeDialog\(\) \{[\s\S]*?cancelBindingToken/);
  assert.doesNotMatch(dialog, /function closeDialog\(\) \{[\s\S]*?cancelCloudNodeBindingToken/);
  assert.match(dialog, /async function cancelBindingToken\(\)[\s\S]*?cancelCloudNodeBindingToken/);
  assert.match(dialog, /onboarding\.active\.value/);
});

test("node trust UI exposes approval, reapply and connection retry entry points without the device trust API", () => {
  const status = read("settings/CloudNodeTrustStatus.vue");
  const dialog = read("settings/CloudNodeOnboardingDialog.vue");
  const detail = read("settings/CloudNodeTrustDetailPanel.vue");
  const inbox = read("action-inbox/ActionInbox.vue");
  assert.match(status, /task-handoff-node-agent trust approve/);
  assert.match(status, /settings\.nodeRelay\.nodeTrust\.controlPlaneMethod\.step3/);
  assert.match(status, /settings\.nodeRelay\.nodeTrust\.cliMethod\.description/);
  assert.match(status, /font-size: 12px/);
  assert.match(status, /<Tabs v-model="method">[\s\S]*?<TabsTrigger value="cli">/);
  assert.match(status, /class="cloud-node-trust-command"[\s\S]*?<pre tabindex="0"><code>\{\{ approveCommand \}\}<\/code><\/pre>[\s\S]*?<Collapsible/);
  assert.match(status, /showControlPlaneToast\(t\("settings\.nodeRelay\.nodeTrust\.copyFailed"\), "error"\)/);
  assert.doesNotMatch(status, /copyError/);
  assert.match(status, /\.cloud-node-trust-cli-head \{[^}]*align-items: center;/);
  assert.match(status, /\.cloud-node-trust-command :deep\(pre\) \{[^}]*white-space: pre;/);
  assert.match(dialog, /CloudNodeTrustStatus/);
  assert.match(inbox, /decide-node-control-plane/);
  assert.doesNotMatch(dialog, /api\/device-trust|deviceTrustStore/);
  assert.match(status, /v-if="retryable"/);
  assert.match(status, /const canReapply = computed\(\(\) => props\.phase === "rejected" \|\| props\.phase === "expired"\)/);
  assert.match(status, /@click="emit\('reapply'\)"/);
  assert.match(dialog, /async function reapplyOnboarding\(\)[\s\S]*?reapplyCloudAccountNodeClaim/);
  assert.match(dialog, /expireCloudNodeReapplyWait\(now, t\("settings\.nodeRelay\.nodeTrust\.reapplyNoResponse"\)\)/);
  assert.match(dialog, /@reapply="reapplyOnboarding"/);
  assert.match(detail, /async function reapply\(\)[\s\S]*?reapplyCloudAccountNodeClaim/);
  assert.match(detail, /const canReapply = computed\(\(\) => props\.trust\.state === "rejected" \|\| props\.trust\.state === "expired"\)/);
  assert.match(detail, /v-if="canReapply"[\s\S]*?@click="reapply"/);
  assert.match(detail, /reapplySubmitted/);
  assert.match(detail, /const waitingForReapply = ref\(false\)/);
  assert.match(detail, /LoaderCircle v-if="reapplyLoading"/);
  assert.match(detail, /setTimeout\([\s\S]*?REAPPLY_RESPONSE_TIMEOUT_MS/);
  assert.match(detail, /reapplyNoResponse/);
  assert.match(detail, /\.cloud-node-pending-detail \{[^}]*gap: 0;/);
  assert.match(detail, /\.cloud-node-pending-detail > header \{[^}]*padding: 0 0 8px;/);
  assert.match(detail, /\.cloud-node-pending-content \{[^}]*padding: 8px 0 20px;/);
  assert.match(detail, /cancelCloudNodeJoin\(\{ nodeHandle, nodeId: props\.trust\.nodeId \}\)/);
  const joinActions = read("settings/cloudNodeJoinActions.ts");
  assert.match(joinActions, /releaseCloudAccountNodeClaim\(input\.nodeHandle\)/);
  assert.match(joinActions, /deleteNode\(input\.nodeId\)/);
  assert.match(joinActions, /NODE_NOT_FOUND/);
  assert.doesNotMatch(dialog, /refetchIntervalMs|refetchInterval/);
});

test("cloud node join cancel is shared and available before terminal states", () => {
  const dialog = read("settings/CloudNodeOnboardingDialog.vue");
  const status = read("settings/CloudNodeTrustStatus.vue");
  assert.match(status, /const canCancel = computed\(\(\) => props\.phase !== "complete"\)/);
  assert.match(status, /v-if="canCancel"/);
  assert.match(dialog, /const accountNodeClaimed = \(nodeHandle: string\) => Boolean\(accountNodes\.data\.value\?\.nodeRelay\.claims/);
  assert.match(dialog, /step === 'connect' && !attempt/);
  assert.doesNotMatch(dialog, /function closeDialog\(\) \{[\s\S]*?cancelBindingToken/);
  assert.match(dialog, /cancelCloudNodeJoin\(\{ nodeHandle: attempt\.value\.nodeHandle, nodeId \}\)/);
  assert.match(dialog, /<section v-else-if="step === 'approval' && attempt" class="cloud-node-onboarding-section">/);
  assert.match(dialog, /settings\.nodeRelay\.approvalBackgroundHint/);
});

test("settings registry shows incomplete trust enrollments separately from managed nodes", () => {
  const modal = read("settings/SettingsModal.vue");
  const detail = read("settings/CloudNodeTrustDetailPanel.vue");
  const entry = read("settings/CloudNodeTrustEntry.vue");
  const dialog = read("settings/CloudNodeOnboardingDialog.vue");

  assert.match(modal, /pendingCloudNodeEnrollments = computed\(\(\) => \[\.\.\.\(cloudNodeRelay\.data\.value\?\.trust \?\? \[\]\)\]/);
  assert.match(modal, /class="node-list-section node-list-incomplete"[\s\S]*v-for="trust in pendingCloudNodeEnrollments"[\s\S]*CloudNodeTrustEntry/);
  assert.doesNotMatch(modal, /pendingCloudConnectionsHint/);
  assert.match(modal, /filterNodeDirectory\(orderedNodes\.value, nodeSearch\.value\)/);
  assert.match(modal, /v-for="target in filteredNodes"[\s\S]*nodeStatusLabel\(target\.id\)/);
  assert.doesNotMatch(modal, /cloudNodeTrustForNode|selectedNodeTrust|nodeTrust\(/);

  assert.match(detail, /defineProps<\{ trust: CloudNodeRelayTrust; displayName\?: string; error\?: string \}>/);
  assert.doesNotMatch(detail, /import type \{ CloudNodeRelayTrust, Node \}/);
  assert.match(entry, /emit\('select', trust\.nodeHandle\)/);
  assert.match(dialog, /"show-trust": \[nodeHandle: string\]/);
});

test("node trust status has localized copy for every visible phase description", () => {
  for (const locale of ["en-US", "zh-CN"]) {
    const messages = fs.readFileSync(new URL(`../../i18n/locales/${locale}/settings.ts`, root), "utf8");
    for (const key of ["submittingDescription", '"approved-connectingDescription"', "completeDescription", "rejectedDescription", "expiredDescription", "failedDescription"]) {
      assert.ok(messages.includes(key), `${locale} is missing ${key}`);
    }
  }
});

test("cancelling a cloud node refresh both trust projections", () => {
  const modal = read("settings/SettingsModal.vue");
  const dialog = read("settings/CloudNodeOnboardingDialog.vue");
  assert.match(modal, /function refreshCloudNodeTrust\(\) \{[\s\S]*?controlPlaneQueryKeys\.cloudAccountNodes/);
  assert.match(dialog, /async function cancelBindingToken\(\)[\s\S]*?controlPlaneQueryKeys\.cloudNodeRelay[\s\S]*?await accountNodes\.refetch\(\)/);
});


test("registry trust follows node identity and signed outcomes, then yields to a connected channel", () => {
  const node = { id: "node_a", connectionPath: { kind: "cloud-relay", nodeHandle: "node_handle_a" }, labels: {} };
  const pending = trust();
  const relay = snapshot([pending]).nodeRelay;
  assert.equal(cloudNodeTrustForNode(node, relay), pending);
  assert.equal(cloudNodeTrustPhase(pending), "waiting-node-trust");
  assert.equal(cloudNodeTrustPhase(trust({ state: "rejected" })), "rejected");
  assert.equal(cloudNodeTrustForNode({ ...node, id: "another_node" }, relay), undefined);
  assert.equal(cloudNodeTrustForNode({ ...node, connectionEnabled: false }, relay), undefined);
  assert.equal(cloudNodeTrustForNode({ ...node, connectionPath: { kind: "direct" } }, relay), undefined);
  assert.equal(cloudNodeTrustForNode(node, { ...relay, channels: [{ nodeHandle: "node_handle_a", nodeId: "node_a", connected: true }] }), undefined);
  assert.equal(cloudNodeTrustForNode(node, { ...relay, trust: [] }), undefined);
});

test("a failed snapshot refresh keeps the approval request and its verification details", () => {
  resetCloudNodeOnboarding();
  beginCloudNodeOnboarding("existing");
  setCloudNodeOnboardingNodeHandle("node_handle_a");
  syncCloudNodeOnboarding(snapshot([trust()]));
  syncCloudNodeOnboarding(undefined, "Temporarily offline");
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.phase, "waiting-node-trust");
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.trust?.requestId, "cptreq_a");
  assert.equal(useCloudNodeOnboardingAttempt().attempt.value?.error, "Temporarily offline");
  resetCloudNodeOnboarding();
});
