import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  applyAssistantStorySessionBinding,
  assistantStoryPolicyUnavailableError,
  assertAssistantStorySessionAssociation,
} from "../src/web/assistant-story-session-policy.ts";
import { NodeAgentRegistrationClient } from "../src/web/node-agent-client.ts";

const policy = {
  assistant: true as const,
  protocolVersion: "2026-11-29" as const,
  storyId: "story_assistant",
  nodeId: "node_one",
  targetInstanceId: "inst_one",
  cwdFolderId: "folder_assistant",
  runtimeCwd: "/runtime/assistant",
  revision: 3,
};

const parity = JSON.parse(fs.readFileSync(
  new URL("../../../test/fixtures/assistant-story-session-policy-parity.json", import.meta.url),
  "utf8",
));

function client(fetchImpl: typeof fetch) {
  return new NodeAgentRegistrationClient({
    controlMode: "controlled",
    nodeAgentUrl: "http://node-agent.example",
    registrationToken: "registration-token",
    instanceId: "inst_one",
    heartbeatIntervalMs: 10_000,
  }, async () => ({}) as never, fetchImpl);
}

test("assistant session binding replaces matching workspace fields with the authoritative policy", () => {
  const bound = applyAssistantStorySessionBinding({
    storyId: "story_assistant",
    cwd: { type: "runtime-path" as const, path: "/runtime/assistant" },
    cwdFolderId: "folder_assistant",
    message: "hello",
  }, policy);

  assert.deepEqual(bound.cwd, { type: "runtime-path", path: "/runtime/assistant" });
  assert.equal(bound.cwdFolderId, "folder_assistant");
  assert.equal(bound.message, "hello");
});

test("assistant session binding keeps ordinary Story workspaces unchanged", () => {
  const body = {
    storyId: "story_ordinary",
    cwd: { type: "runtime-path" as const, path: "/runtime/ordinary" },
  };
  assert.equal(applyAssistantStorySessionBinding(body, { assistant: false }), body);
});

test("assistant session binding rejects worktree, folder, and cwd conflicts", () => {
  assert.throws(
    () => applyAssistantStorySessionBinding({
      storyId: "story_assistant",
      cwd: { type: "runtime-path" as const, path: "/runtime/assistant" },
      workspaceSelection: { type: "current-folder", branch: "main" },
    }, policy),
    (error: any) => error.code === "ASSISTANT_STORY_WORKTREE_UNSUPPORTED" && error.statusCode === 409,
  );
  assert.throws(
    () => applyAssistantStorySessionBinding({
      storyId: "story_assistant",
      cwd: { type: "runtime-path" as const, path: "/runtime/assistant" },
      cwdFolderId: "folder_other",
    }, policy),
    (error: any) => error.code === "ASSISTANT_STORY_SESSION_FOLDER_CONFLICT" && error.statusCode === 409,
  );
  assert.throws(
    () => applyAssistantStorySessionBinding({
      storyId: "story_assistant",
      cwd: { type: "runtime-path" as const, path: "/runtime/other" },
    }, policy),
    (error: any) => error.code === "ASSISTANT_STORY_SESSION_WORKSPACE_CONFLICT" && error.statusCode === 409,
  );
});

test("existing Session association must already use the bound folder and cwd", () => {
  assert.doesNotThrow(() => assertAssistantStorySessionAssociation({
    cwd: "/runtime/assistant",
    cwdFolderId: "folder_assistant",
  }, policy));
  assert.throws(
    () => assertAssistantStorySessionAssociation({ cwdFolderId: "folder_other" }, policy),
    (error: any) => error.code === "ASSISTANT_STORY_SESSION_FOLDER_CONFLICT",
  );
  assert.throws(
    () => assertAssistantStorySessionAssociation({ cwdFolderId: "folder_assistant" }, policy),
    (error: any) => error.code === "ASSISTANT_STORY_SESSION_WORKSPACE_CONFLICT",
  );
});

test("Node implementation runs the shared Node/Rust assistant policy parity fixture", () => {
  assert.deepEqual(parity.policy, policy);
  for (const scenario of parity.createCases) {
    const input = structuredClone(scenario.input);
    if (scenario.expected.ok) {
      const bound = applyAssistantStorySessionBinding(input, parity.policy);
      assert.equal(bound.cwd.path, scenario.expected.cwd, scenario.name);
      assert.equal(bound.cwdFolderId, scenario.expected.cwdFolderId, scenario.name);
      continue;
    }
    assert.throws(
      () => applyAssistantStorySessionBinding(input, parity.policy),
      (error: any) => error.code === scenario.expected.code && error.statusCode === scenario.expected.statusCode,
      scenario.name,
    );
  }
  for (const scenario of parity.associationCases) {
    if (scenario.expected.ok) {
      assert.doesNotThrow(() => assertAssistantStorySessionAssociation(scenario.input, parity.policy), scenario.name);
      continue;
    }
    assert.throws(
      () => assertAssistantStorySessionAssociation(scenario.input, parity.policy),
      (error: any) => error.code === scenario.expected.code && error.statusCode === scenario.expected.statusCode,
      scenario.name,
    );
  }
  const unavailable = assistantStoryPolicyUnavailableError(new Error("node agent unavailable"));
  assert.equal(unavailable.code, parity.policyUnavailable.code);
  assert.equal(unavailable.statusCode, parity.policyUnavailable.statusCode);
  assert.equal(unavailable.message, parity.policyUnavailable.message);
});

test("registration client gates and resolves the assistant workspace policy through one capability query", async () => {
  const requests: string[] = [];
  const registration = client((async (url: string | URL | Request) => {
    const value = String(url);
    requests.push(value);
    if (value.endsWith("/node-agent/instances/inst_one/capabilities")) {
      return Response.json({ data: {
        stories: {
          enabled: true,
          assistantStories: { defaultEntry: true, workspaceUpdate: true, visibility: true, future: true },
        },
      } });
    }
    return Response.json({ data: policy });
  }) as typeof fetch);

  assert.equal(await registration.supportsAssistantStories(), true);
  assert.equal(await registration.supportsAssistantStories(), true);
  assert.deepEqual(await registration.resolveAssistantStoryPolicy("story_assistant"), policy);
  assert.equal(requests.length, 2);
  assert.match(requests[1]!, /\/instances\/inst_one\/assistant-story-policy\?storyId=story_assistant$/);
});

test("registration client fails closed for malformed or cross-instance assistant policies", async () => {
  const malformed = client((async () => Response.json({ data: { assistant: true, storyId: "story_assistant" } })) as typeof fetch);
  await assert.rejects(() => malformed.resolveAssistantStoryPolicy("story_assistant"));

  const crossInstance = client((async () => Response.json({ data: { ...policy, targetInstanceId: "inst_other" } })) as typeof fetch);
  await assert.rejects(
    () => crossInstance.resolveAssistantStoryPolicy("story_assistant"),
    (error: any) => error.code === "ASSISTANT_STORY_POLICY_SCOPE_MISMATCH" && error.statusCode === 502,
  );
});
