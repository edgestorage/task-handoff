import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type {
  AgentSubscriptionNotification,
  AgentSubscriptionStatus,
} from "../src/agent-subscription-adapter.ts";
import type { CodexAppServerClientLike } from "../src/codex-app-server/client/contract.ts";
import type { JsonValue } from "../src/codex-app-server/protocol/types.ts";
import { CodexAppServerSubscriptionAdapter, codexAppServerSubscriptionCapabilities } from "../src/codex-app-server/subscription-adapter.ts";

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function flush() {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

function hasErrorCode(code: string, statusCode?: number) {
  return (error: unknown) => {
    const candidate = error as { code?: unknown; statusCode?: unknown };
    return candidate.code === code && (statusCode === undefined || candidate.statusCode === statusCode);
  };
}

class FakeCodexSubscriptionClient extends EventEmitter {
  readonly calls: string[] = [];
  connected = true;
  loginCount = 0;
  configResult: JsonValue = { config: { model_provider: "openai", cli_auth_credentials_store: "file" } };
  accountResult: JsonValue = {
    requiresOpenaiAuth: true,
    account: { type: "chatgpt", email: "person@example.com", planType: "plus" },
  };
  authResult: JsonValue = { requiresOpenaiAuth: true, authMethod: "chatgpt" };
  modelsResult: JsonValue = {
    data: [
      { model: "gpt-5", displayName: "GPT-5", isDefault: true },
      { model: "hidden-model", displayName: "Hidden", hidden: true },
    ],
    nextCursor: "next-page",
  };
  usageResult: JsonValue = {
    rateLimitsByLimitId: {
      codex: {
        primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1_700_000_000 },
        secondary: { usedPercent: 4, windowDurationMins: 10080 },
      },
    },
  };
  startLoginImpl?: () => Promise<JsonValue>;
  cancelAccountLoginImpl?: (loginId: string) => Promise<JsonValue>;
  logoutAccountImpl?: () => Promise<JsonValue>;

  isConnected() {
    return this.connected;
  }

  async start() {
    this.calls.push("start");
  }

  stop() {
    this.calls.push("stop");
  }

  async listLoadedThreadIds() {
    this.calls.push("listLoadedThreadIds");
    return [];
  }

  async readCodexConfig() {
    this.calls.push("readCodexConfig");
    return this.configResult;
  }

  async readCodexAccount() {
    this.calls.push("readCodexAccount");
    return this.accountResult;
  }

  async readCodexAuthStatus() {
    this.calls.push("readCodexAuthStatus");
    return this.authResult;
  }

  async startChatgptDeviceCodeLogin() {
    this.calls.push("startChatgptDeviceCodeLogin");
    if (this.startLoginImpl) return this.startLoginImpl();
    this.loginCount += 1;
    return {
      type: "chatgptDeviceCode",
      loginId: `login-${this.loginCount}`,
      verificationUrl: "https://auth.openai.com/device",
      userCode: "ABCD-EFGH",
    };
  }

  async startChatgptBrowserLogin() {
    this.calls.push("startChatgptBrowserLogin");
    this.loginCount += 1;
    return {
      type: "chatgpt",
      loginId: `browser-login-${this.loginCount}`,
      authUrl: "https://auth.openai.com/oauth/authorize",
    };
  }

  async cancelAccountLogin(loginId: string) {
    this.calls.push(`cancelAccountLogin:${loginId}`);
    if (this.cancelAccountLoginImpl) return this.cancelAccountLoginImpl(loginId);
    return { status: "canceled" };
  }

  async logoutAccount() {
    this.calls.push("logoutAccount");
    if (this.logoutAccountImpl) return this.logoutAccountImpl();
    this.accountResult = { requiresOpenaiAuth: true, account: null };
    this.authResult = { requiresOpenaiAuth: true, authMethod: null };
    return {};
  }

  async listCodexModels(options: { cursor?: string; limit?: number; includeHidden?: boolean } = {}) {
    this.calls.push(`listCodexModels:${JSON.stringify(options)}`);
    if (options.cursor === "next-page") {
      return { data: [{ model: "gpt-5-mini", displayName: "GPT-5 Mini" }] };
    }
    return this.modelsResult;
  }

  async readAccountRateLimits() {
    this.calls.push("readAccountRateLimits");
    return this.usageResult;
  }
}

function asClient(client: FakeCodexSubscriptionClient) {
  return client as unknown as CodexAppServerClientLike;
}

test("read-only subscription probes never ask the runtime to start Codex", async () => {
  let readyCalls = 0;
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => {
      readyCalls += 1;
      throw new Error("read-only probes must not start Codex.");
    },
    readClient: async () => undefined,
  });

  assert.deepEqual(await adapter.readStatus(), { state: "unavailable" });
  await assert.rejects(adapter.listModels(), hasErrorCode("AGENT_SUBSCRIPTION_UNAVAILABLE", 503));
  await assert.rejects(adapter.readUsage(), hasErrorCode("AGENT_SUBSCRIPTION_UNAVAILABLE", 503));
  assert.equal(readyCalls, 0);
  await adapter.dispose();

  const adapterWithoutReadClient = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => {
      readyCalls += 1;
      throw new Error("read-only probes must not start Codex.");
    },
  });
  assert.deepEqual(await adapterWithoutReadClient.readStatus(), { state: "unavailable" });
  await assert.rejects(adapterWithoutReadClient.listModels(), hasErrorCode("AGENT_SUBSCRIPTION_UNAVAILABLE", 503));
  assert.equal(readyCalls, 0);
  await adapterWithoutReadClient.dispose();
});

test("read-only subscription probes reuse a ready connection and project native data", async () => {
  const client = new FakeCodexSubscriptionClient();
  let readyCalls = 0;
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => {
      readyCalls += 1;
      return asClient(client);
    },
    readClient: async () => asClient(client),
  });
  const notifications: AgentSubscriptionNotification[] = [];
  const unsubscribe = adapter.subscribe((notification) => notifications.push(notification));

  assert.deepEqual(await adapter.readStatus(), {
    state: "authenticated",
    account: { email: "person@example.com", planType: "plus" },
    loginPending: false,
    reloadRequired: false,
  });
  assert.equal(readyCalls, 0);
  assert.equal(client.calls.includes("start"), false);
  assert.ok(notifications.some((notification) => notification.type === "status" && notification.status.state === "authenticated"));

  assert.deepEqual(await adapter.listModels(), {
    models: [
      { modelName: "GPT-5", modelUpstreamName: "gpt-5", visible: true, isDefault: true },
      { modelName: "Hidden", modelUpstreamName: "hidden-model", visible: false },
    ],
    nextCursor: "next-page",
  });
  assert.deepEqual(await adapter.listModels({ cursor: "next-page" }), {
    models: [{ modelName: "GPT-5 Mini", modelUpstreamName: "gpt-5-mini", visible: true }],
  });
  assert.ok(client.calls.includes('listCodexModels:{"limit":100,"includeHidden":true}'));
  assert.ok(client.calls.includes('listCodexModels:{"cursor":"next-page","limit":100,"includeHidden":true}'));

  assert.deepEqual(await adapter.readUsage(), {
    windows: [
      {
        id: "codex:primary",
        usedPercent: 12,
        windowDurationMinutes: 300,
        resetsAt: new Date(1_700_000_000 * 1000).toISOString(),
      },
      { id: "codex:secondary", usedPercent: 4, windowDurationMinutes: 10080 },
    ],
  });
  assert.equal(client.calls.includes("readAccountRateLimits"), true);
  assert.equal(readyCalls, 0);

  unsubscribe();
  await adapter.dispose();
});

test("explicit login may start Codex, serializes concurrent logins, and confirms logout", async () => {
  const client = new FakeCodexSubscriptionClient();
  client.accountResult = { requiresOpenaiAuth: true, account: null };
  client.authResult = { requiresOpenaiAuth: true, authMethod: null };
  let running = false;
  let readyCalls = 0;
  let startCalls = 0;
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => {
      readyCalls += 1;
      if (!running) {
        running = true;
        startCalls += 1;
        await client.start();
      }
      return asClient(client);
    },
    readClient: async () => running ? asClient(client) : undefined,
  });
  const notifications: AgentSubscriptionNotification[] = [];
  adapter.subscribe((notification) => notifications.push(notification));

  const firstLogin = adapter.startLogin();
  const login = await firstLogin;
  assert.deepEqual(login, {
    kind: "device-code",
    verificationUrl: "https://auth.openai.com/device",
    userCode: "ABCD-EFGH",
  });
  assert.equal(readyCalls, 1);
  assert.equal(startCalls, 1);
  assert.equal(client.calls.includes("stop"), false);
  assert.ok(notifications.some((notification) => notification.type === "status" && notification.status.loginPending === true));

  await assert.rejects(adapter.startLogin(), hasErrorCode("AGENT_SUBSCRIPTION_LOGIN_PENDING", 409));
  assert.equal(client.calls.filter((call) => call === "startChatgptDeviceCodeLogin").length, 1);
  assert.equal(client.calls.includes("stop"), false);

  client.accountResult = {
    requiresOpenaiAuth: true,
    account: { type: "chatgpt", email: "person@example.com", planType: "plus" },
  };
  client.authResult = { requiresOpenaiAuth: true, authMethod: "chatgpt" };
  client.emit("notification", { method: "account/login/completed", params: { loginId: "login-1", success: true } });
  const authenticated: AgentSubscriptionStatus = await adapter.readStatus();
  assert.equal(authenticated.state, "authenticated");
  assert.equal(authenticated.loginPending, false);
  assert.equal(startCalls, 1);

  await adapter.logout();
  assert.deepEqual(await adapter.readStatus(), {
    state: "not-authenticated",
    loginPending: false,
    reloadRequired: false,
  });
  assert.equal(startCalls, 1);
  assert.ok(client.calls.includes("logoutAccount"));

  await adapter.dispose();
});

test("cancel and model reads reuse the running Codex client without stopping or starting it", async () => {
  const client = new FakeCodexSubscriptionClient();
  client.accountResult = { requiresOpenaiAuth: true, account: null };
  client.authResult = { requiresOpenaiAuth: true, authMethod: null };
  let running = false;
  let readyCalls = 0;
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => {
      readyCalls += 1;
      if (!running) {
        running = true;
        await client.start();
      }
      return asClient(client);
    },
    readClient: async () => running ? asClient(client) : undefined,
  });

  await adapter.startLogin();
  assert.equal(readyCalls, 1);
  await adapter.cancelLogin();
  assert.deepEqual(await adapter.readStatus(), {
    state: "not-authenticated",
    loginPending: false,
    reloadRequired: false,
  });
  client.accountResult = {
    requiresOpenaiAuth: true,
    account: { type: "chatgpt", email: "person@example.com", planType: "plus" },
  };
  client.authResult = { requiresOpenaiAuth: true, authMethod: "chatgpt" };
  assert.equal((await adapter.readStatus()).state, "authenticated");
  await adapter.listModels();
  assert.equal(client.calls.filter((call) => call === "start").length, 1);
  assert.equal(client.calls.includes("stop"), false);
  assert.ok(client.calls.includes("cancelAccountLogin:login-1"));
  await adapter.dispose();
});

test("connection replacement rejects an in-flight login and ignores late notifications", async () => {
  const firstClient = new FakeCodexSubscriptionClient();
  const secondClient = new FakeCodexSubscriptionClient();
  secondClient.accountResult = { requiresOpenaiAuth: true, account: null };
  secondClient.authResult = { requiresOpenaiAuth: true, authMethod: null };
  const loginStarted = deferred<void>();
  const loginResponse = deferred<JsonValue>();
  firstClient.startLoginImpl = () => {
    loginStarted.resolve();
    return loginResponse.promise;
  };
  let currentClient: FakeCodexSubscriptionClient | undefined;
  let readyCalls = 0;
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => {
      readyCalls += 1;
      currentClient = firstClient;
      return asClient(firstClient);
    },
    readClient: async () => currentClient && currentClient.isConnected()
      ? asClient(currentClient)
      : undefined,
  });
  const notifications: AgentSubscriptionNotification[] = [];
  adapter.subscribe((notification) => notifications.push(notification));

  const pendingLogin = adapter.startLogin();
  await loginStarted.promise;
  firstClient.connected = false;
  firstClient.emit("disconnect");
  loginResponse.resolve({
    type: "chatgptDeviceCode",
    loginId: "login-old",
    verificationUrl: "https://auth.openai.com/device",
    userCode: "OLD-CODE",
  });
  await assert.rejects(pendingLogin, hasErrorCode("AGENT_SUBSCRIPTION_STALE_RESULT", 409));
  assert.equal(notifications.some((notification) => (
    notification.type === "status" && notification.status.loginPending === true
  )), false);
  assert.equal(readyCalls, 1);

  currentClient = secondClient;
  const replacementStatus = await adapter.readStatus();
  assert.equal(replacementStatus.state, "not-authenticated");
  assert.equal(readyCalls, 1);

  notifications.length = 0;
  firstClient.emit("notification", { method: "account/login/completed", params: { loginId: "login-old", success: true } });
  await flush();
  assert.equal(notifications.length, 0);

  await adapter.dispose();
});

test("cancel login drops a result after the connection is invalidated", async () => {
  const client = new FakeCodexSubscriptionClient();
  const cancelStarted = deferred<void>();
  const cancelResult = deferred<JsonValue>();
  client.cancelAccountLoginImpl = () => {
    cancelStarted.resolve();
    return cancelResult.promise;
  };
  let running = false;
  let startCalls = 0;
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => {
      if (!running) {
        running = true;
        startCalls += 1;
      }
      return asClient(client);
    },
    readClient: async () => running && client.isConnected() ? asClient(client) : undefined,
  });
  const notifications: AgentSubscriptionNotification[] = [];
  adapter.subscribe((notification) => notifications.push(notification));

  await adapter.startLogin();
  const cancel = adapter.cancelLogin();
  await cancelStarted.promise;
  client.connected = false;
  client.emit("disconnect");
  cancelResult.resolve({ status: "canceled" });
  await cancel;

  assert.ok(client.calls.includes("cancelAccountLogin:login-1"));
  assert.deepEqual(await adapter.readStatus(), { state: "unavailable" });
  assert.equal(startCalls, 1);
  assert.equal(notifications.some((notification) => (
    notification.type === "status" && notification.status.loginPending === true
  )), true);
  assert.equal(notifications.at(-1)?.type === "status" && notifications.at(-1)?.status.loginPending, false);

  await adapter.dispose();
});

test("official subscription status requires the openai provider and file credential storage", async () => {
  const client = new FakeCodexSubscriptionClient();
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
  });
  const unavailable = { state: "unavailable", loginPending: false, reloadRequired: false };

  client.configResult = { config: { model_provider: "openai", cli_auth_credentials_store: "keyring" } };
  assert.deepEqual(await adapter.readStatus(), unavailable);

  client.configResult = { config: { model_provider: "task-handoff-model", cli_auth_credentials_store: "file" } };
  assert.deepEqual(await adapter.readStatus(), unavailable);

  client.configResult = { config: { model_provider: "openai", cli_auth_credentials_store: "file", openai_base_url: "https://proxy.example/v1" } };
  assert.deepEqual(await adapter.readStatus(), unavailable);

  client.configResult = { config: { model_provider: "openai", cli_auth_credentials_store: "file" } };
  client.accountResult = { requiresOpenaiAuth: true, account: { type: "chatgpt", email: "person@example.com" } };
  client.authResult = { requiresOpenaiAuth: true, authMethod: "apiKey" };
  assert.deepEqual(await adapter.readStatus(), unavailable);

  client.accountResult = { requiresOpenaiAuth: false, account: { type: "chatgpt", email: "person@example.com" } };
  client.authResult = { requiresOpenaiAuth: false, authMethod: "chatgpt" };
  assert.deepEqual(await adapter.readStatus(), unavailable);

  await adapter.dispose();
});

test("mode mismatch refuses login and logout without running native account mutations", async () => {
  const client = new FakeCodexSubscriptionClient();
  client.configResult = { config: { model_provider: "task-handoff-model", cli_auth_credentials_store: "file" } };
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
  });
  await assert.rejects(adapter.startLogin(), hasErrorCode("AGENT_SUBSCRIPTION_UNAVAILABLE", 409));
  await assert.rejects(adapter.logout(), hasErrorCode("AGENT_SUBSCRIPTION_UNAVAILABLE", 409));
  assert.equal(client.calls.includes("startChatgptDeviceCodeLogin"), false);
  assert.equal(client.calls.includes("logoutAccount"), false);
  await adapter.dispose();
});

test("native login rejection and invalid cancellation map to structured subscription errors", async () => {
  const client = new FakeCodexSubscriptionClient();
  client.accountResult = { requiresOpenaiAuth: true, account: null };
  client.authResult = { requiresOpenaiAuth: true, authMethod: null };
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
  });

  client.startLoginImpl = async () => ({ type: "unsupported" });
  await assert.rejects(adapter.startLogin(), hasErrorCode("AGENT_SUBSCRIPTION_LOGIN_UNSUPPORTED", 400));
  client.startLoginImpl = async () => { throw new Error("device code disabled by policy"); };
  await assert.rejects(adapter.startLogin(), hasErrorCode("AGENT_SUBSCRIPTION_NATIVE_ERROR", 502));
  client.startLoginImpl = undefined;

  await adapter.startLogin();
  client.cancelAccountLoginImpl = async () => ({ status: "unexpected" });
  await assert.rejects(adapter.cancelLogin(), hasErrorCode("AGENT_SUBSCRIPTION_INVALID_RESPONSE", 502));
  const stillPending = await adapter.readStatus();
  assert.equal(stillPending.loginPending, true);
  client.cancelAccountLoginImpl = async () => ({ status: "canceled" });
  await adapter.cancelLogin();
  assert.equal((await adapter.readStatus()).loginPending, false);
  await adapter.dispose();
});

test("usage updates read once without cache and merge sparsely when cached", async () => {
  const client = new FakeCodexSubscriptionClient();
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
  });
  const notifications: AgentSubscriptionNotification[] = [];
  adapter.subscribe((notification) => notifications.push(notification));
  assert.equal((await adapter.readStatus()).state, "authenticated");

  client.emit("notification", {
    method: "account/rateLimits/updated",
    params: { rateLimits: { limitId: "codex", primary: { usedPercent: 50 } } },
  });
  await flush();
  const initial = notifications.findLast((notification) => notification.type === "usage");
  assert.ok(initial && initial.type === "usage");
  assert.equal(initial.usage.windows.length, 2);
  assert.equal(initial.usage.windows.find((window) => window.id === "codex:primary")?.usedPercent, 12);

  client.emit("notification", {
    method: "account/rateLimits/updated",
    params: { rateLimits: { limitId: "codex", primary: { usedPercent: 33 } } },
  });
  await flush();
  const merged = notifications.findLast((notification) => notification.type === "usage");
  assert.ok(merged && merged.type === "usage");
  const primary = merged.usage.windows.find((window) => window.id === "codex:primary");
  assert.equal(primary?.usedPercent, 33);
  assert.equal(primary?.windowDurationMinutes, 300);
  assert.equal(primary?.resetsAt, new Date(1_700_000_000 * 1000).toISOString());
  assert.equal(merged.usage.windows.find((window) => window.id === "codex:secondary")?.usedPercent, 4);
  await adapter.dispose();
});

test("catalog and usage require authentication and map native failures and repeated cursors", async () => {
  const client = new FakeCodexSubscriptionClient();
  client.accountResult = { requiresOpenaiAuth: true, account: null };
  client.authResult = { requiresOpenaiAuth: true, authMethod: null };
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
  });
  assert.equal((await adapter.readStatus()).state, "not-authenticated");
  await assert.rejects(adapter.listModels(), hasErrorCode("AGENT_SUBSCRIPTION_NOT_AUTHENTICATED", 409));
  await assert.rejects(adapter.readUsage(), hasErrorCode("AGENT_SUBSCRIPTION_NOT_AUTHENTICATED", 409));

  client.accountResult = {
    requiresOpenaiAuth: true,
    account: { type: "chatgpt", email: "person@example.com", planType: "enterprise-unknown" },
  };
  client.authResult = { requiresOpenaiAuth: true, authMethod: "chatgpt" };
  const status = await adapter.readStatus();
  assert.equal(status.state, "authenticated");
  assert.equal(status.account?.planType, "enterprise-unknown");

  client.listCodexModels = async () => ({ data: [], nextCursor: "loop" });
  await assert.rejects(adapter.listModels({ cursor: "loop" }), hasErrorCode("AGENT_SUBSCRIPTION_INVALID_RESPONSE", 502));
  client.listCodexModels = async () => { throw new Error("model/list failed"); };
  await assert.rejects(adapter.listModels(), hasErrorCode("AGENT_SUBSCRIPTION_NATIVE_ERROR", 502));
  client.readAccountRateLimits = async () => { throw new Error("rateLimits failed"); };
  await assert.rejects(adapter.readUsage(), hasErrorCode("AGENT_SUBSCRIPTION_NATIVE_ERROR", 502));
  await adapter.dispose();
});

test("status reads discard a result when the connection generation changes mid-read", async () => {
  const firstClient = new FakeCodexSubscriptionClient();
  const secondClient = new FakeCodexSubscriptionClient();
  let started!: () => void;
  const startedPromise = new Promise<void>((resolve) => { started = resolve; });
  let release!: (value: JsonValue) => void;
  const configResult = new Promise<JsonValue>((resolve) => { release = resolve; });
  firstClient.readCodexConfig = async () => {
    started();
    return configResult;
  };
  let current = firstClient;
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(current),
    readClient: async () => current.isConnected() ? asClient(current) : undefined,
  });

  const pending = adapter.readStatus();
  await startedPromise;
  current = secondClient;
  firstClient.connected = false;
  firstClient.emit("disconnect");
  release({ config: { model_provider: "openai", cli_auth_credentials_store: "file" } });
  const status = await pending;
  assert.notEqual(status.state, "authenticated");
  assert.equal(status.state, "unverified");
  await adapter.dispose();
});

test("unmatched login completion leaves the pending login owned by its initiating flow", async () => {
  const client = new FakeCodexSubscriptionClient();
  client.accountResult = { requiresOpenaiAuth: true, account: null };
  client.authResult = { requiresOpenaiAuth: true, authMethod: null };
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
  });
  await adapter.startLogin();
  client.emit("notification", { method: "account/login/completed", params: { loginId: "other-login", success: true } });
  await flush();
  const status = await adapter.readStatus();
  assert.equal(status.loginPending, true);
  assert.equal(status.state, "not-authenticated");
  await adapter.cancelLogin();
  assert.equal((await adapter.readStatus()).loginPending, false);
  await adapter.dispose();
});

test("rejected login completion ends the pending flow without claiming authentication", async () => {
  const client = new FakeCodexSubscriptionClient();
  client.accountResult = { requiresOpenaiAuth: true, account: null };
  client.authResult = { requiresOpenaiAuth: true, authMethod: null };
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
  });
  const notifications: AgentSubscriptionNotification[] = [];
  adapter.subscribe((notification) => notifications.push(notification));
  await adapter.startLogin();
  assert.equal(notifications.some((notification) => (
    notification.type === "status" && notification.status.loginPending === true
  )), true);

  client.emit("notification", { method: "account/login/completed", params: { loginId: "login-1", success: false } });
  const status = await adapter.readStatus();
  assert.equal(status.state, "not-authenticated");
  assert.equal(status.loginPending, false);
  await adapter.dispose();
});

test("non-isolated Codex account storage blocks subscription operations without touching the native client", async () => {
  const client = new FakeCodexSubscriptionClient();
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
    isolationGuard: () => false,
  });
  assert.equal((await adapter.readStatus()).state, "unavailable");
  await assert.rejects(adapter.startLogin(), hasErrorCode("AGENT_SUBSCRIPTION_ISOLATION_UNAVAILABLE", 409));
  await assert.rejects(adapter.cancelLogin(), hasErrorCode("AGENT_SUBSCRIPTION_ISOLATION_UNAVAILABLE", 409));
  await assert.rejects(adapter.logout(), hasErrorCode("AGENT_SUBSCRIPTION_ISOLATION_UNAVAILABLE", 409));
  await assert.rejects(adapter.listModels(), hasErrorCode("AGENT_SUBSCRIPTION_ISOLATION_UNAVAILABLE", 409));
  await assert.rejects(adapter.readUsage(), hasErrorCode("AGENT_SUBSCRIPTION_ISOLATION_UNAVAILABLE", 409));
  assert.equal(client.calls.includes("startChatgptDeviceCodeLogin"), false);
  assert.equal(client.calls.includes("logoutAccount"), false);
  assert.equal(client.calls.includes("readCodexConfig"), false);
  await adapter.dispose();
});

test("a disabled built-in provider still verifies status and allows safe logout", async () => {
  const client = new FakeCodexSubscriptionClient();
  client.configResult = { config: { model_provider: "task-handoff-model", cli_auth_credentials_store: "file" } };
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
    officialProviderEnabled: () => false,
  });
  assert.equal((await adapter.readStatus()).state, "authenticated");
  await assert.rejects(adapter.startLogin(), hasErrorCode("AGENT_SUBSCRIPTION_DISABLED", 409));
  await assert.rejects(adapter.listModels(), hasErrorCode("AGENT_SUBSCRIPTION_DISABLED", 409));
  await assert.rejects(adapter.readUsage(), hasErrorCode("AGENT_SUBSCRIPTION_DISABLED", 409));
  await adapter.logout();
  assert.equal(client.calls.filter((call) => call === "logoutAccount").length, 1);
  assert.equal((await adapter.readStatus()).state, "not-authenticated");
  await adapter.dispose();
});

function tempAuthDirectory(t: { after(fn: () => void): void }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-subscription-watch-"));
  const directory = path.join(root, ".codex");
  fs.mkdirSync(directory, { mode: 0o700 });
  const authPath = path.join(directory, "auth.json");
  fs.writeFileSync(authPath, "invalid-marker-initial", { mode: 0o600 });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, directory, authPath };
}

function wait(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("Timed out waiting for subscription watcher state.");
    await wait(10);
  }
}

test("watches the private auth directory before snapshots and ignores another storage", async (t) => {
  const storage = tempAuthDirectory(t);
  const other = tempAuthDirectory(t);
  const client = new FakeCodexSubscriptionClient();
  const notifications: AgentSubscriptionNotification[] = [];
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
    officialAuthFilePath: () => storage.authPath,
  });
  t.after(async () => { await adapter.dispose(); });
  adapter.subscribe((notification) => notifications.push(notification));
  assert.equal((await adapter.readStatus()).state, "authenticated");
  const readsBefore = client.calls.filter((call) => call === "readCodexAccount").length;

  fs.writeFileSync(other.authPath, "invalid-marker-other-storage-longer", { mode: 0o600 });
  await wait(100);
  assert.equal(client.calls.filter((call) => call === "readCodexAccount").length, readsBefore);
  assert.equal(notifications.filter((entry) => entry.type === "status" && entry.status.state === "unverified").length, 0);

  fs.writeFileSync(storage.authPath, "invalid-marker-same-storage-replaced", { mode: 0o600 });
  const changed = await adapter.readStatus();
  assert.equal(changed.state, "unverified");
  assert.equal(changed.reloadRequired, true);
  client.emit("notification", { method: "account/updated", params: {} });
  await waitFor(() => notifications.some((entry) => entry.type === "status" && entry.status.state === "authenticated"));
  assert.equal(notifications.some((entry) => entry.type === "models-invalidated"), true);
  assert.equal((await adapter.readStatus()).state, "authenticated");
});

test("coalesces replacement and short truncation without reporting logout", async (t) => {
  const storage = tempAuthDirectory(t);
  const client = new FakeCodexSubscriptionClient();
  const notifications: AgentSubscriptionNotification[] = [];
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
    officialAuthFilePath: () => storage.authPath,
  });
  t.after(async () => { await adapter.dispose(); });
  adapter.subscribe((notification) => notifications.push(notification));
  assert.equal((await adapter.readStatus()).state, "authenticated");

  fs.writeFileSync(storage.authPath, "", { mode: 0o600 });
  await wait(2);
  const replacement = path.join(storage.directory, "auth.json.tmp");
  fs.writeFileSync(replacement, "invalid-marker-replacement-longer", { mode: 0o600 });
  fs.renameSync(replacement, storage.authPath);
  await wait(140);
  const stale = await adapter.readStatus();
  assert.equal(stale.state, "unverified");
  assert.equal(stale.reloadRequired, true);
  assert.equal(notifications.some((entry) => entry.type === "status" && entry.status.state === "not-authenticated"), false);
  assert.equal(notifications.some((entry) => entry.type === "status" && entry.status.state === "unverified"), true);
  client.emit("notification", { method: "account/updated", params: {} });
  await wait(80);
  assert.equal((await adapter.readStatus()).state, "authenticated");
});

test("preflights storage before official operations and discards in-flight catalog results", async (t) => {
  const storage = tempAuthDirectory(t);
  const client = new FakeCodexSubscriptionClient();
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
    officialAuthFilePath: () => storage.authPath,
  });
  t.after(async () => { await adapter.dispose(); });
  assert.equal((await adapter.readStatus()).state, "authenticated");

  const started = deferred<JsonValue>();
  const release = deferred<void>();
  const originalList = client.listCodexModels.bind(client);
  client.listCodexModels = async (options = {}) => {
    client.calls.push(`listCodexModels:${JSON.stringify(options)}`);
    started.resolve({ data: [] });
    await release.promise;
    return originalList(options);
  };
  const pending = adapter.listModels();
  await started.promise;
  fs.writeFileSync(storage.authPath, "invalid-marker-changed-during-read-longer", { mode: 0o600 });
  release.resolve();
  await assert.rejects(pending, hasErrorCode("AGENT_SUBSCRIPTION_STALE_RESULT", 409));

  client.accountResult = { requiresOpenaiAuth: true, account: null };
  client.authResult = { requiresOpenaiAuth: true, authMethod: null };
  fs.writeFileSync(storage.authPath, "invalid-marker-external-logout-longer", { mode: 0o600 });
  await assert.rejects(adapter.readUsage(), hasErrorCode("AGENT_SUBSCRIPTION_UNAVAILABLE", 503));
});

test("native refresh keeps same identity while external changes compete with pending login", async (t) => {
  const storage = tempAuthDirectory(t);
  const client = new FakeCodexSubscriptionClient();
  const notifications: AgentSubscriptionNotification[] = [];
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
    officialAuthFilePath: () => storage.authPath,
  });
  t.after(async () => { await adapter.dispose(); });
  adapter.subscribe((notification) => notifications.push(notification));
  assert.equal((await adapter.readStatus()).state, "authenticated");
  await adapter.readUsage();

  fs.writeFileSync(storage.authPath, "invalid-marker-native-refresh", { mode: 0o600 });
  client.emit("notification", { method: "account/updated", params: {} });
  await wait(100);
  assert.equal(notifications.some((entry) => entry.type === "status" && entry.status.state === "not-authenticated"), false);
  assert.equal((await adapter.readStatus()).state, "authenticated");

  const login = await adapter.startLogin();
  assert.equal(login.kind, "device-code");
  client.accountResult = {
    requiresOpenaiAuth: true,
    account: { type: "chatgpt", email: "external@example.com", planType: "pro" },
  };
  fs.writeFileSync(storage.authPath, "invalid-marker-external-cli-login", { mode: 0o600 });
  await wait(100);
  const duringExternal = await adapter.readStatus();
  assert.equal(duringExternal.state, "unverified");
  assert.equal(duringExternal.reloadRequired, true);
  assert.equal(duringExternal.loginPending, true);
  client.emit("notification", { method: "account/updated", params: {} });
  await wait(100);
  const adoptedExternal = await adapter.readStatus();
  assert.equal(adoptedExternal.state, "authenticated");
  assert.equal(adoptedExternal.account?.email, "external@example.com");
  assert.equal(adoptedExternal.loginPending, true);

  client.emit("notification", { method: "account/login/completed", params: { loginId: "login-1", success: true } });
  await wait(100);
  const afterCompletion = await adapter.readStatus();
  assert.equal(afterCompletion.account?.email, "external@example.com");
  assert.equal(afterCompletion.loginPending, false);

  await adapter.startLogin();
  client.accountResult = {
    requiresOpenaiAuth: true,
    account: { type: "chatgpt", email: "external-cancelled@example.com", planType: "pro" },
  };
  fs.writeFileSync(storage.authPath, "invalid-marker-external-before-cancel", { mode: 0o600 });
  await wait(100);
  client.emit("notification", { method: "account/updated", params: {} });
  await wait(100);
  const beforeCancel = await adapter.readStatus();
  assert.equal(beforeCancel.state, "authenticated");
  assert.equal(beforeCancel.loginPending, true);
  await adapter.cancelLogin();
  const afterCancel = await adapter.readStatus();
  assert.equal(afterCancel.state, "authenticated");
  assert.equal(afterCancel.account?.email, "external-cancelled@example.com");
  assert.equal(afterCancel.loginPending, false);
});

test("watcher interruption requires re-verification and dispose releases storage observation", async (t) => {
  const storage = tempAuthDirectory(t);
  const client = new FakeCodexSubscriptionClient();
  const notifications: AgentSubscriptionNotification[] = [];
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
    officialAuthFilePath: () => storage.authPath,
  });
  t.after(async () => { await adapter.dispose(); });
  adapter.subscribe((notification) => notifications.push(notification));
  assert.equal((await adapter.readStatus()).state, "authenticated");

  const watcher = (adapter as unknown as { authWatcher?: fs.FSWatcher }).authWatcher;
  assert.ok(watcher);
  watcher.close();
  await waitFor(() => notifications.some((entry) => entry.type === "status" && entry.status.state === "unverified"));
  const interrupted = await adapter.readStatus();
  assert.equal(interrupted.state, "unverified");
  assert.equal(interrupted.reloadRequired, true);

  await adapter.dispose();
  assert.equal(client.listenerCount("notification"), 0);
  assert.equal(client.listenerCount("disconnect"), 0);
  const readsAfterDispose = client.calls.filter((call) => call === "readCodexAccount").length;
  fs.writeFileSync(storage.authPath, "invalid-marker-after-dispose", { mode: 0o600 });
  await wait(100);
  assert.equal(client.calls.filter((call) => call === "readCodexAccount").length, readsAfterDispose);
  assert.equal((await adapter.readStatus()).state, "unavailable");
});

test("stale native cache requires reload and identity confirmation once per auth generation", async (t) => {
  const storage = tempAuthDirectory(t);
  const client = new FakeCodexSubscriptionClient();
  const notifications: AgentSubscriptionNotification[] = [];
  let reloads = 0;
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
    officialAuthFilePath: () => storage.authPath,
    reloadProcess: async () => { reloads += 1; },
  });
  t.after(async () => { await adapter.dispose(); });
  adapter.subscribe((notification) => notifications.push(notification));
  assert.equal((await adapter.readStatus()).state, "authenticated");

  fs.writeFileSync(storage.authPath, "invalid-marker-stale-cache", { mode: 0o600 });
  const stale = await adapter.readStatus();
  assert.equal(stale.state, "unverified");
  assert.equal(stale.reloadRequired, true);
  assert.equal(stale.account, undefined);
  await assert.rejects(adapter.listModels(), hasErrorCode("AGENT_SUBSCRIPTION_UNAVAILABLE", 503));
  await assert.rejects(adapter.readUsage(), hasErrorCode("AGENT_SUBSCRIPTION_UNAVAILABLE", 503));
  await assert.rejects(adapter.startLogin(), hasErrorCode("AGENT_SUBSCRIPTION_RELOAD_REQUIRED", 409));
  await assert.rejects(adapter.logout(), hasErrorCode("AGENT_SUBSCRIPTION_RELOAD_REQUIRED", 409));
  assert.equal(reloads, 0);

  const reloaded = await adapter.reload();
  assert.equal(reloaded.state, "authenticated");
  assert.equal(reloaded.reloadRequired, false);
  assert.equal(reloads, 1);
  assert.equal(adapter.identityContinuityConfirmationRequired(), true);
  adapter.confirmIdentityContinuity();
  assert.equal(adapter.identityContinuityConfirmationRequired(), false);
  adapter.confirmIdentityContinuity();
  assert.equal(adapter.identityContinuityConfirmationRequired(), false);

  fs.writeFileSync(storage.authPath, "invalid-marker-second-generation", { mode: 0o600 });
  assert.equal((await adapter.readStatus()).reloadRequired, true);
  const reloadedAgain = await adapter.reload();
  assert.equal(reloadedAgain.state, "authenticated");
  assert.equal(reloads, 2);
  assert.equal(adapter.identityContinuityConfirmationRequired(), true);
});

test("normal shared process restart preserves identity continuity without confirmation", async (t) => {
  const storage = tempAuthDirectory(t);
  const first = new FakeCodexSubscriptionClient();
  const second = new FakeCodexSubscriptionClient();
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(second),
    readClient: async () => asClient(second),
    officialAuthFilePath: () => storage.authPath,
  });
  t.after(async () => { await adapter.dispose(); });
  adapter.observeClient(asClient(first));
  assert.equal((await adapter.readStatus()).state, "authenticated");
  first.emit("disconnect");
  assert.equal(adapter.identityContinuityConfirmationRequired(), false);
  const resumed = await adapter.readStatus();
  assert.equal(resumed.state, "authenticated");
  assert.equal(resumed.reloadRequired, false);
  assert.equal(adapter.identityContinuityConfirmationRequired(), false);
});

test("listener gap requires reload and identity confirmation once while busy reload is rejected", async (t) => {
  const storage = tempAuthDirectory(t);
  const client = new FakeCodexSubscriptionClient();
  let reloads = 0;
  let busy = true;
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
    officialAuthFilePath: () => storage.authPath,
    reloadProcess: async () => {
      if (busy) throw Object.assign(new Error("Codex shared process is busy."), { code: "AGENT_SUBSCRIPTION_RELOAD_BUSY", statusCode: 409 });
      reloads += 1;
    },
  });
  t.after(async () => { await adapter.dispose(); });
  assert.equal((await adapter.readStatus()).state, "authenticated");
  const watcher = (adapter as unknown as { authWatcher?: fs.FSWatcher }).authWatcher;
  assert.ok(watcher);
  watcher.close();
  await wait(20);
  const interrupted = await adapter.readStatus();
  assert.equal(interrupted.state, "unverified");
  assert.equal(interrupted.reloadRequired, true);
  await assert.rejects(adapter.reload(), hasErrorCode("AGENT_SUBSCRIPTION_RELOAD_BUSY", 409));
  assert.equal((await adapter.readStatus()).reloadRequired, true);
  busy = false;
  const recovered = await adapter.reload();
  assert.equal(recovered.state, "authenticated");
  assert.equal(recovered.reloadRequired, false);
  assert.equal(reloads, 1);
  assert.equal(adapter.identityContinuityConfirmationRequired(), true);
  adapter.confirmIdentityContinuity();
  const secondRecovery = await adapter.reload();
  assert.equal(secondRecovery.state, "authenticated");
  assert.equal(adapter.identityContinuityConfirmationRequired(), false);
});

test("browser login returns the native authorization URL and advertises both interactions", async () => {
  const client = new FakeCodexSubscriptionClient();
  client.accountResult = { requiresOpenaiAuth: true, account: null };
  client.authResult = { requiresOpenaiAuth: true, authMethod: null };
  const adapter = new CodexAppServerSubscriptionAdapter({
    readyClient: async () => asClient(client),
    readClient: async () => asClient(client),
  });
  try {
    const capabilities = codexAppServerSubscriptionCapabilities(asClient(client));
    assert.deepEqual(capabilities.loginInteractions, ["device-code", "browser"]);
    const login = await adapter.startLogin({ interaction: "browser" });
    assert.deepEqual(login, {
      kind: "browser",
      authorizationUrl: "https://auth.openai.com/oauth/authorize",
    });
    assert.equal(client.calls.includes("startChatgptBrowserLogin"), true);
    assert.equal(client.calls.includes("startChatgptDeviceCodeLogin"), false);
  } finally {
    await adapter.dispose();
  }
});
