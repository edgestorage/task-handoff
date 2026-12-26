import assert from "node:assert/strict";
import test from "node:test";

import {
  aiSessionApprovalDecisions,
  aiSessionApprovalItems,
  approvalCenterBadgeText,
  approvalCenterPendingCount,
  browserAccessApprovalItem,
  deviceTrustApprovalItems,
  mergeApprovalCenterItems,
  nodeControlPlaneTrustApprovalItems,
  operationApprovalItems,
  storyDecisionApprovalItems,
  thctlInstanceConnectionApprovalItems,
  type ApprovalCenterItem,
} from "../src/approval-center.ts";
import { createControlPlaneBrowserApi } from "../src/browser.ts";

const ts = (minute: number) => `2026-10-31T00:${String(minute).padStart(2, "0")}:00.000Z`;
const fingerprint = `sha256:${"a".repeat(43)}`;

function aiSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "ses_a",
    agent: "codex",
    cwd: "/workspace",
    startedAt: ts(0),
    updatedAt: ts(1),
    status: "waiting",
    phase: "approval",
    ...overrides,
  };
}

function instance(agent: string, approvalDecisions: string[], overrides: Record<string, unknown> = {}) {
  return {
    instanceId: "ins_a",
    instanceName: "Instance A",
    capabilities: { aiSessionProviders: [{ agent, actions: { approvalDecisions }, timeline: {} }] },
    aiSessions: { sessions: [aiSession({ agent })] },
    ...overrides,
  };
}

function storyDecision(overrides: Record<string, unknown> = {}) {
  return {
    id: "dec_a",
    storyId: "stry_a",
    actionId: "act_a",
    storyRunId: "srun_a",
    sessionId: "ses_a",
    turnId: "trn_a",
    question: "Continue?",
    options: [],
    allowFreeText: true,
    status: "pending",
    revision: 1,
    createdAt: ts(2),
    updatedAt: ts(2),
    ...overrides,
  };
}

function story(overrides: Record<string, unknown> = {}) {
  return {
    id: "stry_a",
    ownerNodeId: "nod_a",
    title: "Story A",
    documents: [],
    actions: [],
    createdAt: ts(0),
    updatedAt: ts(0),
    ...overrides,
  };
}

const operationRequest = {
  id: "apr_a",
  operation: "instance.delete",
  targetId: "ins_a",
  createdAt: ts(3),
  expiresAt: "2026-10-31T01:00:00.000Z",
};

const deviceRequest = {
  source: "control-plane-device",
  requestId: "dtr_a",
  status: "pending",
  reason: "first-seen",
  device: { name: "Phone", kind: "mobile", platform: "ios" },
  fingerprint,
  comparisonCode: "AAAA-BBBB-CCCC-DDDD",
  bindingId: "bind_a",
  accountId: "acct_a",
  ownerAccountId: "acct_a",
  accessMode: "owner",
  cloudAccessRoleId: "role_a",
  requestedAt: ts(4),
  lastSeenAt: ts(4),
  expiresAt: "2026-10-31T01:00:00.000Z",
  revision: 1,
};

const nodeRequest = {
  controlPlaneId: "cp_a",
  fingerprint,
  comparisonCode: "AAAA-BBBB-CCCC-DDDD",
  nodeHandle: "node-a",
  bindingId: "bind_a",
  bindingRevision: 1,
  access: {
    userId: "usr_a",
    permissions: [],
    roleIds: [],
  },
  requestId: "ntr_a",
  status: "pending",
  reason: "first-seen",
  requestedAt: ts(5),
  lastSeenAt: ts(5),
  expiresAt: "2026-10-31T01:00:00.000Z",
  revision: 1,
};

const thctlConnectionRequest = {
  requestRef: "thcr_a",
  revision: 2,
  requesterSessionId: "ses_a",
  scope: "instance",
  createdAt: ts(6),
  expiresAt: "2026-10-31T01:00:00.000Z",
};

const browserRequest = {
  requestRef: "browser/a", requesterSessionRef: "ses_a", revision: 3, createdAt: ts(7), expiresAt: ts(10),
};

test("browser approvals use the instance route and fence both decisions to the displayed request", async () => {
  const calls: { path: string; init?: RequestInit & { retry?: 0 } }[] = [];
  const browser = createControlPlaneBrowserApi({
    async request(path, schema, init) {
      calls.push({ path, init });
      return schema.parse({ data: path.endsWith('/deny') ? browserRequest : {
        active: Boolean(init?.method), revision: 1, pendingRequest: init?.method ? null : browserRequest,
      } });
    },
  });
  const signal = new AbortController().signal;
  const snapshot = await browser.controlAccess("ins/a", signal);
  assert.deepEqual(snapshot.pendingRequest, browserRequest);
  const decision = { requestRef: browserRequest.requestRef, expectedRevision: browserRequest.revision };
  assert.equal((await browser.grantControlAccess("ins/a", decision)).active, true);
  assert.deepEqual(await browser.denyControlAccess("ins/a", decision.requestRef, decision.expectedRevision), browserRequest);
  const route = "/api/controlled-instances/ins%2Fa/browser-control";
  assert.deepEqual(calls.map(({ path }) => path), [`${route}/access`, `${route}/access`, `${route}/access-requests/browser%2Fa/deny`]);
  assert.deepEqual(calls[0]?.init, { signal, retry: 0 });
  assert.deepEqual(calls.slice(1).map(({ init }) => [init?.method, JSON.parse(String(init?.body))]), [
    ["POST", decision], ["POST", { expectedRevision: 3 }],
  ]);
});

test("approval-center projections combine all seven sources and use one stable order", () => {
  const items: ApprovalCenterItem[] = [
    ...aiSessionApprovalItems("cp_a", [instance("codex", ["allow", "deny"])]),
    ...storyDecisionApprovalItems("cp_a", [{ story: story() as never, decisions: [storyDecision() as never] }]),
    ...operationApprovalItems("cp_a", [operationRequest as never]),
    browserAccessApprovalItem("cp_a", { id: "ins_a", name: "Instance A" }, browserRequest),
    ...deviceTrustApprovalItems("cp_a", {
      revision: 1,
      requests: [deviceRequest as never],
      trustedDevices: [],
      roles: [{ roleId: "role_a", name: "Operator", status: "active", system: false }],
    } as never),
    ...nodeControlPlaneTrustApprovalItems("cp_a", [{
      nodeId: "nod_a",
      snapshot: {
        nodeId: "nod_a",
        requests: [nodeRequest as never],
        pins: [],
      } as never,
    }]),
    ...thctlInstanceConnectionApprovalItems("cp_a", [{
      instanceId: "ins_a",
      instanceName: "Instance A",
      snapshot: {
        protocolVersion: "2026-11-26",
        instanceId: "ins_a",
        generation: "thctl_generation_a",
        revision: 3,
        defaultControlPlaneRevision: 0,
        pendingRequests: [thctlConnectionRequest],
        connections: [],
      } as never,
      sessions: [{ id: "ses_a", title: "Build the feature" }],
    }]),
  ];
  const merged = mergeApprovalCenterItems(items);

  assert.deepEqual(merged.map((item) => item.type), [
    "browser-access-request",
    "thctl-instance-connection",
    "node-control-plane-trust",
    "device-trust",
    "operation-approval",
    "story-decision",
    "ai-session-approval",
  ]);
  assert.equal(approvalCenterPendingCount(merged), 7);
  assert.deepEqual(merged, mergeApprovalCenterItems([...merged].reverse()));
  assert.deepEqual(
    merged.find((item) => item.type === "device-trust")?.roles.map((role) => role.name),
    ["Operator"],
  );
  assert.equal(merged.find((item) => item.type === "thctl-instance-connection")?.key, "cp_a:thctl-instance-connection:ins_a:thcr_a");
  assert.equal(merged.find((item) => item.type === "thctl-instance-connection")?.sessionTitle, "Build the feature");
});

test("thctl connection projection keeps the snapshot generation with each pending request", () => {
  const items = thctlInstanceConnectionApprovalItems("cp_a", [{
    instanceId: "ins_a",
    instanceName: "Instance A",
    snapshot: {
      generation: "thctl_generation_a",
      pendingRequests: [thctlConnectionRequest],
    } as never,
  }]);

  assert.equal(items.length, 1);
  assert.equal(items[0]?.generation, "thctl_generation_a");
  assert.equal(items[0]?.request.requestRef, "thcr_a");
  assert.equal(items[0]?.sessionTitle, undefined);
});

test("equal timestamps use the stable business key instead of input order", () => {
  const sameTimestamp = [
    { ...operationRequest, id: "apr_b", createdAt: ts(3) },
    { ...operationRequest, id: "apr_a", createdAt: ts(3) },
  ];
  const forward = mergeApprovalCenterItems(operationApprovalItems("cp_a", sameTimestamp as never));
  const reverse = mergeApprovalCenterItems(operationApprovalItems("cp_a", [...sameTimestamp].reverse() as never));

  assert.deepEqual(forward.map((item) => item.type === "operation-approval" && item.request.id), ["apr_a", "apr_b"]);
  assert.deepEqual(forward, reverse);
});

test("stable keys include Control Plane identity for identical source ids", () => {
  const first = operationApprovalItems("cp_a", [operationRequest as never])[0];
  const second = operationApprovalItems("cp_b", [operationRequest as never])[0];

  assert.notEqual(first.key, second.key);
  assert.equal(first.key.includes("cp_a"), true);
  assert.equal(second.key.includes("cp_b"), true);
});

test("source projections exclude terminal, archived, wrong-source and unsupported items", () => {
  assert.deepEqual(storyDecisionApprovalItems("cp_a", [
    { story: story({ archivedAt: ts(5) }) as never, decisions: [storyDecision() as never] },
    { story: story() as never, decisions: [storyDecision({ status: "decided" }) as never] },
  ]), []);
  assert.equal(deviceTrustApprovalItems("cp_a", {
    revision: 1,
    requests: [{ ...deviceRequest, source: "node-control-plane" }, { ...deviceRequest, status: "approved" }],
    trustedDevices: [],
    roles: [],
  } as never).length, 0);
  assert.equal(nodeControlPlaneTrustApprovalItems("cp_a", [{
    nodeId: "nod_a",
    snapshot: { nodeId: "nod_a", requests: [{ ...nodeRequest, status: "approved" }], pins: [] },
  } as never]).length, 0);
});

test("AI Session approval requires a pending session and executable provider action", () => {
  assert.deepEqual(aiSessionApprovalDecisions(aiSession({ agent: "opencode" }) as never, {
    aiSessionProviders: [{ agent: "opencode", actions: { approvalDecisions: [] }, timeline: {} }],
  }), []);
  assert.equal(aiSessionApprovalItems("cp_a", [instance("opencode", [])]).length, 0);
  assert.deepEqual(aiSessionApprovalItems("cp_a", [instance("codex", ["allow"])]).map((item) => item.decisions), [["allow"]]);
  assert.equal(aiSessionApprovalItems("cp_a", [{
    ...instance("codex", ["allow"]),
    aiSessions: { sessions: [aiSession({ status: "idle", phase: "responding" })] },
  }]).length, 0);
});

test("pending badge text preserves the true large count", () => {
  assert.equal(approvalCenterBadgeText(0), "0");
  assert.equal(approvalCenterBadgeText(99), "99");
  assert.equal(approvalCenterBadgeText(100), "99+");
  assert.equal(approvalCenterPendingCount([]), 0);
});
