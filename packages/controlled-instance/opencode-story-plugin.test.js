import assert from "node:assert/strict";
import test from "node:test";
import { createOpenCodeStoryPlugin } from "./src/opencode-story-plugin.ts";
import { STORY_AGENT_TOOL_NAMES } from "@task-handoff/protocol/story-agent-tools";
import { TH_MINI_APP_AGENT_TOOL_NAMES } from "@task-handoff/protocol/th-mini-app-agent-tools";
import { AGENT_INVOCATION_TOOL_NAMES } from "@task-handoff/protocol/agent-invocation-tools";
import { BROWSER_AGENT_TOOL_NAMES, BROWSER_CDP_ACCESS_DESCRIPTION } from "@task-handoff/protocol/browser-agent-tools";
import { THCTL_INSTANCE_AGENT_TOOL_NAMES } from "@task-handoff/protocol/thctl-instance-agent-tools";
import { SESSION_TRIGGER_AGENT_TOOL_NAMES } from "@task-handoff/protocol/session-trigger-agent-tools";

test("OpenCode Story plugin forwards the host-provided session identity", async () => {
  let request;
  const plugin = createOpenCodeStoryPlugin({
    endpoint: "http://127.0.0.1:8080/api/internal/agent-tools",
    token: "private-token",
    fetch: async (url, init) => {
      request = { url, init };
      return new Response(JSON.stringify({ data: { pagination: { hasMore: false } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const hooks = await plugin();
  const result = await hooks.tool.story_list_content.execute({}, {
    sessionID: "ses_opencode_1",
    abort: new AbortController().signal,
  });

  assert.equal(request.url, "http://127.0.0.1:8080/api/internal/agent-tools/invoke");
  assert.equal(request.init.headers.authorization, "Bearer private-token");
  assert.deepEqual(JSON.parse(request.init.body), {
    provider: "opencode",
    providerSessionId: "ses_opencode_1",
    tool: "story_list_content",
    arguments: {},
  });
  assert.deepEqual(JSON.parse(result), { pagination: { hasMore: false } });
});

test("OpenCode Story plugin does not expose session identity as a model argument", async () => {
  const hooks = await createOpenCodeStoryPlugin()();
  assert.deepEqual(Object.keys(hooks.tool), [
    ...STORY_AGENT_TOOL_NAMES,
    ...TH_MINI_APP_AGENT_TOOL_NAMES,
    "send_notification",
    ...AGENT_INVOCATION_TOOL_NAMES,
    ...BROWSER_AGENT_TOOL_NAMES,
    ...SESSION_TRIGGER_AGENT_TOOL_NAMES,
  ]);
  assert.equal(hooks.tool.browser_cdp_access.description, BROWSER_CDP_ACCESS_DESCRIPTION);
  assert.deepEqual(Object.keys(hooks.tool.th_mini_app_create.args), ["retention", "projectPath", "storyId"]);
  for (const action of ["save", "fork", "checkout"]) {
    assert.deepEqual(Object.keys(hooks.tool[`th_mini_app_${action}`].args), ["appId", "expectedRevision"]);
  }
  assert.deepEqual(Object.keys(hooks.tool.th_mini_app_update.args), ["appId", "expectedRevision", "projectPath", "storyId"]);
  assert.equal("sessionID" in hooks.tool.th_mini_app_create.args, false);
  assert.equal("instanceId" in hooks.tool.th_mini_app_create.args, false);
  assert.deepEqual(Object.keys(hooks.tool.story_get_content.args), ["storyPaths", "destinationPath"]);
  assert.deepEqual(Object.keys(hooks.tool.story_delete_content.args), ["storyPath", "expectedRevision"]);
  assert.equal("sessionID" in hooks.tool.story_get_content.args, false);
  assert.equal("storyId" in hooks.tool.story_get_content.args, false);
  assert.deepEqual(Object.keys(hooks.tool.agent_run.args), ["agentId", "orchestrationId", "prompt", "budget"]);
  assert.equal("clientRequestId" in hooks.tool.agent_run.args, false);
  assert.equal("providerSessionId" in hooks.tool.agent_run.args, false);
});

test("OpenCode Agent tool forwards provider-owned call identity outside model arguments", async () => {
  let request;
  const hooks = await createOpenCodeStoryPlugin({
    endpoint: "http://127.0.0.1:8080/api/internal/agent-tools",
    token: "private-token",
    fetch: async (url, init) => {
      request = { url, init };
      return new Response(JSON.stringify({ data: { runId: "run-1", status: "completed", result: { text: "done", truncated: false } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  })();
  const result = await hooks.tool.agent_run.execute({ agentId: "agent-1", prompt: "Review" }, {
    sessionID: "ses-opencode-1",
    callID: "call-1",
    abort: new AbortController().signal,
  });
  assert.deepEqual(JSON.parse(request.init.body), {
    provider: "opencode",
    providerSessionId: "ses-opencode-1",
    tool: "agent_run",
    arguments: { agentId: "agent-1", prompt: "Review" },
    callId: "call-1",
  });
  assert.equal(JSON.parse(result).runId, "run-1");
});

test("OpenCode exposes instance thctl tools only when enabled and keeps session identity out of arguments", async () => {
  const previous = process.env.TASK_HANDOFF_THCTL_INSTANCE_CONNECTIONS_ENABLED;
  process.env.TASK_HANDOFF_THCTL_INSTANCE_CONNECTIONS_ENABLED = "1";
  let request;
  try {
    const hooks = await createOpenCodeStoryPlugin({
      endpoint: "http://127.0.0.1:8080/api/internal/agent-tools",
      token: "private-token",
      fetch: async (url, init) => {
        request = { url, init };
        return new Response(JSON.stringify({ data: { ok: true, controlPlaneId: "cp_one" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    })();
    for (const name of THCTL_INSTANCE_AGENT_TOOL_NAMES) assert.ok(hooks.tool[name]);
    assert.equal(hooks.tool.thctl_instance_execute, undefined);
    assert.equal("sessionID" in hooks.tool.thctl_instance_connection.args, false);
    assert.deepEqual(Object.keys(hooks.tool.thctl_instance_connection.args), ["retry"]);
    assert.match(hooks.tool.thctl_instance_connection.args.retry.description, /only if the user requests/);
    const result = await hooks.tool.thctl_instance_connection.execute(
      {},
      { sessionID: "ses_opencode_1", callID: "call_1", abort: new AbortController().signal },
    );
    assert.deepEqual(JSON.parse(request.init.body), {
      provider: "opencode",
      providerSessionId: "ses_opencode_1",
      tool: "thctl_instance_connection",
      arguments: {},
      callId: "call_1",
    });
    assert.equal(JSON.parse(result).ok, true);
  } finally {
    if (previous === undefined) delete process.env.TASK_HANDOFF_THCTL_INSTANCE_CONNECTIONS_ENABLED;
    else process.env.TASK_HANDOFF_THCTL_INSTANCE_CONNECTIONS_ENABLED = previous;
  }
});
