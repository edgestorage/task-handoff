import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import Fastify from "fastify";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StoryAgentToolBridge } from "./src/web/story-agent-tool-bridge.ts";
import { STORY_AGENT_TOOL_NAMES } from "@task-handoff/protocol/story-agent-tools";
import { TH_MINI_APP_AGENT_TOOL_NAMES } from "@task-handoff/protocol/th-mini-app-agent-tools";
import { AGENT_INVOCATION_TOOL_NAMES } from "@task-handoff/protocol/agent-invocation-tools";
import {
  BROWSER_AGENT_TOOL_DESCRIPTIONS,
  BROWSER_AGENT_TOOL_NAMES,
  BROWSER_CDP_ACCESS_DESCRIPTION,
} from "@task-handoff/protocol/browser-agent-tools";
import { EMBEDDED_BROWSER_CHANNEL_PROTOCOL_VERSION } from "@task-handoff/protocol/embedded-browser-control";
import { THCTL_INSTANCE_AGENT_TOOL_NAMES } from "@task-handoff/protocol/thctl-instance-agent-tools";
import {
  SESSION_TRIGGER_AGENT_TOOL_DESCRIPTIONS,
  SESSION_TRIGGER_AGENT_TOOL_NAMES,
} from "@task-handoff/protocol/session-trigger-agent-tools";

const rustTools = JSON.parse(readFileSync(
  new URL("../../controlled-instance-rs/crates/instance/src/story_agent_tool_definitions.json", import.meta.url),
  "utf8",
));

function collectSchemaDescriptions(value, path = [], descriptions = new Map()) {
  if (!value || typeof value !== "object") return descriptions;
  if (typeof value.description === "string") descriptions.set(path.join("."), value.description);
  for (const [key, child] of Object.entries(value)) collectSchemaDescriptions(child, [...path, key], descriptions);
  return descriptions;
}

const allInstanceTools = [...SESSION_TRIGGER_AGENT_TOOL_NAMES, "send_notification", ...THCTL_INSTANCE_AGENT_TOOL_NAMES, ...TH_MINI_APP_AGENT_TOOL_NAMES];
const thAppMcpNames = ["list", "describe", "present", "call", "close", "create", "update", "save", "checkout", "fork", "debug_access"];

function testBridge(invocations, thctlInstanceTools, thMiniAppDebugEnabled = true, resolveInstanceTools = async () => allInstanceTools) {
  const removedTriggerIds = new Set();
  return new StoryAgentToolBridge({
    token: "bridge-token",
    endpoint: "http://127.0.0.1/unused",
    thctlInstanceTools,
    thMiniAppDebugEnabled,
    resolveInstanceTools,
    service: {
      sendNotification: async (session, args, clientRequestId) => {
        invocations.push({ session, tool: "send_notification", args, clientRequestId });
        return { status: "accepted", notificationId: "ntf_test" };
      },
      invoke: async (session, tool, args) => {
        invocations.push({ session, tool, args });
        if (tool === "story_run_action") return { session: { instanceId: "instance-1", sessionId: "created-session" } };
        return { source: session.id, tool, args };
      },
      invokeAgentRun: async (session, args, clientRequestId) => {
        invocations.push({ session, tool: "agent_run", args, clientRequestId });
        return { runId: "run-1", status: "completed", result: { text: "done", truncated: false } };
      },
    },
    thMiniAppService: {
      invoke: async (session, tool, args) => {
        invocations.push({ session, tool, args });
        if (tool === "th_mini_app_call") return { content: [{ type: "text", text: "done" }], structuredContent: { done: true }, isError: false };
        return { apps: [], pagination: { hasMore: false } };
      },
    },
    resolveSession: (provider, providerSessionId) => providerSessionId === `${provider}-provider-session`
      ? { id: `${provider}-ai-session`, agent: provider, storyId: "story-1" }
      : undefined,
    issueBrowserCdpAccess: async () => ({
      status: "granted",
      httpEndpoint: "http://127.0.0.1:19001",
      token: "cdp-token",
      expiresAt: "2030-01-01T00:00:00.000Z",
      expiresInSeconds: 28_800,
      protocolVersion: EMBEDDED_BROWSER_CHANNEL_PROTOCOL_VERSION,
    }),
    sessionTriggerTools: {
      invoke: (session, tool, args, clientRequestId) => {
        invocations.push({ session, tool, args, clientRequestId });
        if (tool === "list_session_triggers") return { revision: 1, sessionId: session.id, triggers: [] };
        if (tool === "remove_session_trigger") {
          const absent = removedTriggerIds.has(args.sessionTriggerId);
          removedTriggerIds.add(args.sessionTriggerId);
          return { removed: !absent, absent, sessionTriggerId: args.sessionTriggerId, revision: 3 };
        }
        return {
          created: true,
          updated: false,
          settled: false,
          sessionTriggerId: "stg_test",
          revision: 2,
        };
      },
    },
  });
}

test("notification bridge requires provider identity and strips model routing fields", async (context) => {
  const invocations = [];
  const app = Fastify();
  context.after(() => app.close());
  testBridge(invocations).register(app);
  const send = (callId, title = " Done ") => app.inject({
    method: "POST", url: "/api/internal/agent-tools/invoke", headers: { authorization: "Bearer bridge-token" },
    payload: { provider: "opencode", providerSessionId: "opencode-provider-session", tool: "send_notification", callId,
      arguments: { title, message: " complete ", sessionId: "forged", callId: "forged", clientRequestId: "forged" } },
  });
  assert.equal((await send()).json().error.code, "NOTIFICATION_IDENTITY_REQUIRED");
  assert.equal((await send("call", " ")).json().error.code, "NOTIFICATION_INPUT_INVALID");
  assert.equal(invocations.length, 0);
  assert.deepEqual((await send("call")).json().data, { status: "accepted", notificationId: "ntf_test" });
  await send("call");
  await send("next");
  assert.equal(invocations[0].session.id, "opencode-ai-session");
  assert.deepEqual(invocations[0].args, { title: "Done", message: "complete", level: "info" });
  assert.match(invocations[0].clientRequestId, /^agent_tool_[0-9a-f]{64}$/);
  assert.equal(invocations[0].clientRequestId, invocations[1].clientRequestId);
  assert.notEqual(invocations[0].clientRequestId, invocations[2].clientRequestId);
});

test("OpenCode bridge authenticates and resolves provider session identity", async () => {
  const invocations = [];
  const app = Fastify();
  testBridge(invocations).register(app);

  const forbidden = await app.inject({
    method: "POST",
    url: "/api/internal/agent-tools/invoke",
    payload: { provider: "opencode", providerSessionId: "opencode-provider-session", tool: "story_list_content", arguments: {} },
  });
  assert.equal(forbidden.statusCode, 403);

  const response = await app.inject({
    method: "POST",
    url: "/api/internal/agent-tools/invoke",
    headers: { authorization: "Bearer bridge-token" },
    payload: { provider: "opencode", providerSessionId: "opencode-provider-session", tool: "story_list_content", arguments: {} },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().data.source, "opencode-ai-session");
  assert.equal(invocations[0].session.storyId, "story-1");
  await app.close();
});

test("provider runtime environments only expose the OpenCode plugin path to OpenCode", () => {
  const bridge = new StoryAgentToolBridge({
    token: "bridge-token",
    endpoint: "http://127.0.0.1/api/internal/agent-tools",
    pluginPath: "/runtime/opencode-story-plugin.mjs",
    service: { invoke: async () => ({}) },
    resolveSession: () => undefined,
  });

  assert.deepEqual(bridge.runtimeEnvironment(), {
    TASK_HANDOFF_AGENT_TOOLS_ENDPOINT: "http://127.0.0.1/api/internal/agent-tools",
    TASK_HANDOFF_AGENT_TOOLS_TOKEN: "bridge-token",
  });
  assert.deepEqual(bridge.openCodeRuntimeEnvironment(), {
    ...bridge.runtimeEnvironment(),
    TASK_HANDOFF_OPENCODE_STORY_PLUGIN: "/runtime/opencode-story-plugin.mjs",
  });
});

function bridgeTransport(app, path = "/mcp") {
  return new StreamableHTTPClientTransport(
    new URL(`http://controlled-instance.test/api/internal/agent-tools${path}`),
    {
      requestInit: { headers: { authorization: "Bearer bridge-token" } },
      fetch: async (input, init) => {
        const url = input instanceof URL
          ? input
          : new URL(typeof input === "string" ? input : input.url);
        const response = await app.inject({
          method: init?.method || "GET",
          url: `${url.pathname}${url.search}`,
          headers: Object.fromEntries(new Headers(init?.headers).entries()),
          payload: init?.body ? String(init.body) : undefined,
        });
        return new Response(response.rawPayload, { status: response.statusCode, headers: response.headers });
      },
    },
  );
}

test("instance switches revoke stale MCP and OpenCode calls without affecting other tools", async (context) => {
  const app = Fastify();
  const invocations = [];
  let enabled = allInstanceTools;
  testBridge(invocations, { connection: () => assert.fail("unexpected connection request") }, true, async () => enabled).register(app);
  const main = new Client({ name: "main", version: "1" });
  const mini = new Client({ name: "mini", version: "1" });
  context.after(async () => { await main.close(); await mini.close(); await app.close(); });
  await main.connect(bridgeTransport(app));
  await mini.connect(bridgeTransport(app, "/th-app/mcp"));
  const names = async (client) => (await client.listTools()).tools.map((tool) => tool.name);
  const initial = await names(main);
  assert.ok(initial.includes("set_session_trigger"));
  assert.ok(initial.includes("send_notification"));
  assert.ok(initial.includes("thctl_instance_connection"));
  assert.deepEqual(await names(mini), thAppMcpNames);
  enabled = ["th_mini_app_list"];
  assert.deepEqual(await names(mini), ["list"]);
  enabled = [];
  assert.deepEqual(await names(mini), []);
  const remaining = await names(main);
  assert.ok(remaining.includes("browser_cdp_access"));
  assert.ok(allInstanceTools.every((tool) => !remaining.includes(tool)));
  for (const [client, name, args, permission = name] of [
    [main, "list_session_triggers", {}], [mini, "list", {}, "th_mini_app_list"],
    [main, "send_notification", { title: "Ready", message: "Review" }], [main, "thctl_instance_connection", {}],
  ]) {
    const result = await client.callTool({ name, arguments: args, _meta: { threadId: "codex-provider-session", toolCallId: "stale" } });
    assert.equal(result.isError, true);
    const response = await app.inject({
      method: "POST", url: "/api/internal/agent-tools/invoke", headers: { authorization: "Bearer bridge-token" },
      payload: { provider: "opencode", providerSessionId: "opencode-provider-session", tool: permission, arguments: args, callId: "stale" },
    });
    assert.equal(response.statusCode, 403);
    assert.equal(response.json().error.code, "AGENT_TOOL_DISABLED");
  }
  assert.deepEqual(invocations, []);
  enabled = [...SESSION_TRIGGER_AGENT_TOOL_NAMES];
  assert.ok((await names(main)).includes("set_session_trigger"));
  assert.deepEqual(await names(mini), []);
  for (const name of ["send_notification", "thctl_instance_connection"]) {
    enabled = [name];
    assert.deepEqual((await names(main)).filter((tool) => allInstanceTools.includes(tool)), [name]);
  }
});

test("Codex MCP bridge uses trusted request metadata to resolve an existing AI Session", async () => {
  const invocations = [];
  const app = Fastify();
  testBridge(invocations).register(app);
  const client = new Client({ name: "story-bridge-test", version: "1.0.0" });
  try {
    await client.connect(bridgeTransport(app));
    assert.equal(client.getInstructions(), readFileSync(new URL(
      "../../controlled-instance-rs/crates/instance/tests/fixtures/mcp-instructions.txt", import.meta.url,
    ), "utf8").trimEnd());
    const listed = await client.listTools();
    assert.deepEqual(listed.tools.map((tool) => tool.name).sort(), [
      ...STORY_AGENT_TOOL_NAMES,
      ...AGENT_INVOCATION_TOOL_NAMES,
      "send_notification",
      ...BROWSER_AGENT_TOOL_NAMES,
      ...SESSION_TRIGGER_AGENT_TOOL_NAMES,
    ].sort());
    const readOnlyTools = listed.tools
      .filter((tool) => tool.annotations?.readOnlyHint === true)
      .map((tool) => tool.name)
      .sort();
    assert.deepEqual(readOnlyTools, [
      "list_session_triggers",
      "story_get_ai_session",
      "story_get_ai_session_turn",
      "story_list_actions",
      "story_list_ai_sessions",
      "story_list_automation_runs",
      "story_list_automations",
      "story_list_content",
    ]);
    assert.equal(
      listed.tools.find((tool) => tool.name === "browser_cdp_access")?.description,
      BROWSER_CDP_ACCESS_DESCRIPTION,
    );
    assert.equal(listed.tools.find((tool) => tool.name === "story_get_content")?.annotations?.readOnlyHint, undefined);
    assert.equal(listed.tools.find((tool) => tool.name === "story_set_content")?.annotations?.readOnlyHint, undefined);
    assert.equal(listed.tools.find((tool) => tool.name === "story_delete_content")?.annotations?.readOnlyHint, undefined);
    assert.equal(listed.tools.find((tool) => tool.name === "story_run_action")?.annotations?.readOnlyHint, undefined);
    for (const tool of listed.tools) {
      assert.ok(tool.outputSchema);
      assert.equal("storyId" in (tool.inputSchema.properties || {}), false);
      assert.equal("nodeId" in (tool.inputSchema.properties || {}), false);
      assert.equal("providerSessionId" in (tool.inputSchema.properties || {}), false);
    }
    const unidentified = await client.callTool({ name: "story_list_content", arguments: {} });
    assert.equal(unidentified.isError, true);
    assert.equal(invocations.length, 0);
    const result = await client.callTool({
      name: "story_run_action",
      arguments: { actionId: "action_1", clientRequestId: "request_1" },
      _meta: { threadId: "codex-provider-session", sessionId: "codex-provider-session" },
    });
    assert.equal(result.isError, undefined);
    assert.deepEqual(JSON.parse(result.content[0].text), { session: { instanceId: "instance-1", sessionId: "created-session" } });
    assert.deepEqual(result.structuredContent, { session: { instanceId: "instance-1", sessionId: "created-session" } });
    const browserResult = await client.callTool({
      name: "browser_cdp_access",
      arguments: {},
      _meta: { threadId: "codex-provider-session" },
    });
    assert.equal(browserResult.isError, undefined);
    assert.equal(browserResult.structuredContent.expiresInSeconds, 28_800);
    assert.equal(JSON.parse(browserResult.content[0].text).expiresInSeconds, 28_800);
    assert.equal(invocations[0].session.storyId, "story-1");
    assert.equal(invocations[0].tool, "story_run_action");
    assert.deepEqual(invocations[0].args, { actionId: "action_1", clientRequestId: "request_1" });
    const agentResult = await client.callTool({
      name: "agent_run",
      arguments: { agentId: "agent-1", prompt: "Review this change" },
      _meta: { threadId: "codex-provider-session", toolCallId: "call-1" },
    });
    assert.deepEqual(agentResult.structuredContent, {
      runId: "run-1",
      status: "completed",
      result: { text: "done", truncated: false },
    });
    assert.match(invocations[1].clientRequestId, /^agent_tool_[a-f0-9]{64}$/);
    const agentTool = listed.tools.find((tool) => tool.name === "agent_run");
    assert.equal("providerSessionId" in agentTool.inputSchema.properties, false);
    assert.equal("clientRequestId" in agentTool.inputSchema.properties, false);
    assert.equal("provenance" in agentTool.inputSchema.properties, false);
    const listedTriggers = await client.callTool({
      name: "list_session_triggers",
      arguments: {},
      _meta: { threadId: "codex-provider-session", sessionId: "spoofed-session" },
    });
    assert.equal(listedTriggers.isError, undefined);
    assert.equal(listedTriggers.structuredContent.sessionId, "codex-ai-session");
    const setTriggerInput = {
      name: "Follow up",
      source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      action: { promptTemplate: "Check status" },
      maxRuns: 1,
    };
    const firstSet = await client.callTool({
      name: "set_session_trigger",
      arguments: setTriggerInput,
      _meta: { threadId: "codex-provider-session", toolCallId: "session-trigger-call-1" },
    });
    const retrySet = await client.callTool({
      name: "set_session_trigger",
      arguments: setTriggerInput,
      _meta: { threadId: "codex-provider-session", toolCallId: "session-trigger-call-1" },
    });
    assert.equal(firstSet.structuredContent.sessionTriggerId, "stg_test");
    assert.equal(firstSet.structuredContent.revision, 2);
    assert.equal("snapshot" in firstSet.structuredContent, false);
    assert.equal(retrySet.structuredContent.settled, false);
    assert.equal(retrySet.structuredContent.updated, false);
    const removedTrigger = await client.callTool({
      name: "remove_session_trigger",
      arguments: { sessionTriggerId: "stg_test" },
      _meta: { threadId: "codex-provider-session" },
    });
    assert.equal(removedTrigger.isError, undefined);
    assert.equal(removedTrigger.structuredContent.removed, true);
    assert.equal(removedTrigger.structuredContent.absent, false);
    assert.equal(removedTrigger.structuredContent.revision, 3);
    assert.equal("snapshot" in removedTrigger.structuredContent, false);
    const repeatedRemoval = await client.callTool({
      name: "remove_session_trigger",
      arguments: { sessionTriggerId: "stg_test" },
      _meta: { threadId: "codex-provider-session" },
    });
    assert.equal(repeatedRemoval.structuredContent.removed, false);
    assert.equal(repeatedRemoval.structuredContent.absent, true);
    const triggerCalls = invocations.filter((entry) => SESSION_TRIGGER_AGENT_TOOL_NAMES.includes(entry.tool));
    assert.equal(triggerCalls[0].session.id, "codex-ai-session");
    assert.equal(triggerCalls[1].session.id, "codex-ai-session");
    assert.match(triggerCalls[1].clientRequestId, /^agent_tool_[a-f0-9]{64}$/);
    assert.equal(triggerCalls[1].clientRequestId, triggerCalls[2].clientRequestId);
    const triggerTool = listed.tools.find((tool) => tool.name === "set_session_trigger");
    assert.match(client.getInstructions(), /Prefer events over polling/);
    assert.match(client.getInstructions(), /Continue independent work or end the turn/);
    assert.match(triggerTool.description, /starts a new turn in this Session without user input/);
    assert.match(triggerTool.description, /set policy\.whenBusy to queue; skip is the default/);
    assert.match(triggerTool.inputSchema.properties.templateId.description, /maxRuns, expiresAt.*sourceRef/);
    assert.equal("target" in triggerTool.inputSchema.properties, false);
    assert.ok(triggerTool.inputSchema.properties.sessionTriggerId);
    assert.equal("providerSessionId" in triggerTool.inputSchema.properties, false);
    assert.equal("clientRequestId" in triggerTool.inputSchema.properties, false);
    const notify = (metadata) => client.callTool({
      name: "send_notification", arguments: { title: "Ready", message: "Review available" },
      _meta: { threadId: "codex-provider-session", ...metadata },
    });
    assert.equal((await notify({})).isError, true);
    assert.equal((await notify({ threadId: "missing", toolCallId: "notify-call" })).isError, true);
    for (const metadata of [{ toolCallId: "notify-call" }, { callId: "notify-call" }]) {
      const sent = await notify(metadata);
      assert.deepEqual(sent.structuredContent, { status: "accepted", notificationId: "ntf_test" });
    }
    const notifications = invocations.filter((entry) => entry.tool === "send_notification");
    assert.equal(notifications.length, 2);
    assert.equal(notifications[0].session.id, "codex-ai-session");
    assert.deepEqual(notifications[0].args, { title: "Ready", message: "Review available", level: "info" });
    assert.match(notifications[0].clientRequestId, /^agent_tool_[a-f0-9]{64}$/);
    assert.equal(notifications[0].clientRequestId, notifications[1].clientRequestId);
    const removeTool = listed.tools.find((tool) => tool.name === "remove_session_trigger");
    assert.deepEqual(Object.keys(removeTool.inputSchema.properties), ["sessionTriggerId"]);
    assert.ok(removeTool.outputSchema.properties.removed);
    assert.ok(removeTool.outputSchema.properties.absent);
  } finally {
    await client.close();
    await app.close();
  }
});

test("browser CDP tool description stays aligned across Node and Rust", () => {
  const browserTool = rustTools.find((tool) => tool.name === "browser_cdp_access");

  assert.ok(browserTool);
  assert.equal(BROWSER_AGENT_TOOL_DESCRIPTIONS.browser_cdp_access, BROWSER_CDP_ACCESS_DESCRIPTION);
  assert.equal(browserTool.description, BROWSER_CDP_ACCESS_DESCRIPTION);
  for (const expected of [
    "embedded browser CDP access",
    "/json/version",
    "/json/list",
    "CDP WebSocket",
    "Authorization: Bearer",
    "Reuse",
    "approval",
    "expiresAt",
    "expiresInSeconds",
    "UTC",
  ]) {
    assert.ok(browserTool.description.includes(expected), `Missing browser CDP tool guidance: ${expected}`);
  }
});

test("TH App MCP enforces server boundaries, debug visibility and trusted thread identity", async () => {
  const app = Fastify();
  const invocations = [];
  testBridge(invocations, undefined, false).register(app);
  const main = new Client({ name: "main-test", version: "1.0.0" });
  const mini = new Client({ name: "mini-test", version: "1.0.0" });
  try {
    const denied = await app.inject({ method: "POST", url: "/api/internal/agent-tools/th-app/mcp", payload: {} });
    assert.equal(denied.statusCode, 403);
    await main.connect(bridgeTransport(app));
    await mini.connect(bridgeTransport(app, "/th-app/mcp"));
    assert.equal(main.getServerVersion().name, "task-handoff");
    assert.equal(mini.getServerVersion().name, "th-app");
    assert.doesNotMatch(main.getInstructions(), /TH App/);
    assert.equal(mini.getInstructions(), readFileSync(new URL(
      "../../controlled-instance-rs/crates/instance/tests/fixtures/mini-app-mcp-instructions.txt", import.meta.url,
    ), "utf8").trimEnd());
    const { tools } = await mini.listTools();
    assert.deepEqual(tools.map(({ name }) => name), thAppMcpNames.filter((name) => name !== "debug_access"));
    assert.deepEqual(tools.filter((tool) => tool.annotations?.readOnlyHint).map(({ name }) => name), ["list", "describe"]);
    const meta = { threadId: "codex-provider-session", sessionId: "spoofed" };
    for (const [client, name] of [[main, "list"], [main, "th_mini_app_list"], [mini, "story_list_content"], [mini, "debug_access"], [mini, "th_mini_app_list"], [mini, "read"], [mini, "invoke"]]) {
      const result = await client.callTool({ name, arguments: {}, _meta: meta });
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /not found/);
    }
    const args = { appId: "th_mini_app_1", name: "workspace.write", arguments: {} };
    assert.equal((await mini.callTool({ name: "call", arguments: args })).isError, true);
    assert.equal(invocations.length, 0);
    const result = await mini.callTool({ name: "call", arguments: { ...args, mode: "read" }, _meta: meta });
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    assert.equal(result.structuredContent.isError, false);
    assert.equal(invocations.length, 1);
    assert.equal(invocations[0].tool, "th_mini_app_call");
    assert.equal(invocations[0].session.id, "codex-ai-session");
    assert.deepEqual(invocations[0].args, args);
  } finally {
    await Promise.all([main.close(), mini.close()]);
    await app.close();
  }
});

test("MCP tools/list keeps all Node and Rust descriptions aligned within the Codex input budget", async () => {
  const app = Fastify();
  testBridge([], { connection: () => assert.fail("listing must not request approval") }).register(app);
  const client = new Client({ name: "catalog-test", version: "1.0.0" });
  const mini = new Client({ name: "mini-catalog-test", version: "1.0.0" });
  try {
    await client.connect(bridgeTransport(app));
    await mini.connect(bridgeTransport(app, "/th-app/mcp"));
    const catalog = await mini.listTools();
    assert.deepEqual(catalog.tools.map(({ name }) => name), thAppMcpNames);
    assert.doesNotMatch(JSON.stringify(catalog.tools), /th_mini_app_/);
    const tools = [...(await client.listTools()).tools, ...catalog.tools.map((tool) => ({ ...tool, name: `th_mini_app_${tool.name}` }))];
    assert.deepEqual(tools.map((tool) => tool.name).sort(), rustTools.map((tool) => tool.name).sort());
    for (const { name, description, inputSchema, outputSchema } of tools) {
      const rust = rustTools.find((tool) => tool.name === name);
      assert.equal(description, rust.description, `${name} tool description drifted`);
      if (name === "send_notification") {
        assert.deepEqual(inputSchema, rust.inputSchema);
        assert.deepEqual(outputSchema, rust.outputSchema);
      }
      assert.deepEqual(collectSchemaDescriptions(inputSchema), collectSchemaDescriptions(rust.inputSchema), `${name} field descriptions drifted`);
      for (const schema of [inputSchema, rust.inputSchema]) {
        const bytes = Buffer.byteLength(JSON.stringify(schema));
        assert.ok(bytes <= 8192, `${name} inputSchema exceeds the Codex MCP budget: ${bytes} bytes`);
      }
    }
  } finally {
    await Promise.all([client.close(), mini.close()]);
    await app.close();
  }
});

test("session trigger tools explain delivery, script lifecycle and exit codes", () => {
  const setTrigger = rustTools.find((tool) => tool.name === "set_session_trigger");
  const script = setTrigger.inputSchema.properties.source.anyOf.find((source) => source.properties?.runWithInstance);
  assert.match(script.description, /Exit 0 fires; exit 2 skips silently/);
  assert.match(script.description, /report failure/);
  assert.match(script.properties.path.description, /instance workspace root/);
  assert.match(SESSION_TRIGGER_AGENT_TOOL_DESCRIPTIONS.list_session_triggers, /not persisted history/);
  assert.match(setTrigger.description, /listens after this turn ends/);
  const policyFields = setTrigger.inputSchema.properties.policy.properties;
  assert.deepEqual(policyFields.whenBusy.enum, ["skip", "queue", "steer"]);
  assert.equal("steerWhenBusy" in policyFields, false);
  const setSchema = collectSchemaDescriptions(setTrigger.inputSchema);
  assert.ok(setSchema.size > 0, "set_session_trigger should include field-level guidance");
  for (const field of ["name", "source", "action", "policy", "sourceRef", "maxRuns", "expiresAt", "templateId", "sessionTriggerId"]) {
    assert.ok(setSchema.has(`properties.${field}`), `Missing trigger input description: ${field}`);
  }
  for (const field of ["intervalMs", "roots", "events", "timeoutMs", "runWithInstance", "promptTemplate", "whenBusy"]) {
    assert.ok([...setSchema.keys()].some((path) => path.endsWith(`.${field}`)), `Missing nested trigger input description: ${field}`);
  }
  for (const expected of [
    "{{event.summary}}",
    "once per subsequent instance start",
    "active turn",
    "matching files change",
    "IANA timezone",
    "never writes to the AI Session message queue",
  ]) {
    assert.ok([...setSchema.values()].some((description) => description.includes(expected)), `Missing trigger input guidance: ${expected}`);
  }
});

test("instance thctl tools resolve Codex and OpenCode identities from trusted runtime context", async () => {
  const calls = [];
  const thctlInstanceTools = {
    connection: async (sessionId) => {
      calls.push({ kind: "connection", sessionId });
      return { status: "granted", connections: [{ controlPlaneId: "cp_one", displayName: "One", state: "connected" }], pendingRequests: [] };
    },
  };
  const bridge = new StoryAgentToolBridge({
    resolveInstanceTools: async () => [...THCTL_INSTANCE_AGENT_TOOL_NAMES],
    token: "bridge-token",
    endpoint: "http://127.0.0.1/unused",
    service: { invoke: async () => assert.fail("unexpected story tool invocation") },
    resolveSession: (provider, providerSessionId) => providerSessionId === `${provider}-provider-session`
      ? { id: `${provider}-ai-session`, agent: provider }
      : undefined,
    thctlInstanceTools,
  });
  const app = Fastify();
  bridge.register(app);

  const openCode = await app.inject({
    method: "POST",
    url: "/api/internal/agent-tools/invoke",
    headers: { authorization: "Bearer bridge-token" },
    payload: {
      provider: "opencode",
      providerSessionId: "opencode-provider-session",
      tool: "thctl_instance_connection",
      arguments: {},
    },
  });
  assert.equal(openCode.statusCode, 200);
  assert.deepEqual(calls.shift(), {
    kind: "connection",
    sessionId: "opencode-ai-session",
  });
  assert.equal(bridge.openCodeRuntimeEnvironment().TASK_HANDOFF_THCTL_INSTANCE_CONNECTIONS_ENABLED, "1");

  const client = new Client({ name: "thctl-bridge-test", version: "1.0.0" });
  try {
    await client.connect(bridgeTransport(app));
    const listed = await client.listTools();
    for (const name of THCTL_INSTANCE_AGENT_TOOL_NAMES) assert.ok(listed.tools.some((tool) => tool.name === name));
    assert.equal(listed.tools.some((tool) => tool.name === "thctl_instance_execute"), false);
    const result = await client.callTool({
      name: "thctl_instance_connection",
      arguments: {},
      _meta: { threadId: "codex-provider-session", sessionId: "spoofed-session" },
    });
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.status, "granted");
    assert.deepEqual(calls.shift(), { kind: "connection", sessionId: "codex-ai-session" });
  } finally {
    await client.close();
    await app.close();
  }
});
