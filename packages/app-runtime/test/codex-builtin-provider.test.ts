import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CodexRuntimeExtension,
  CODEX_BUILTIN_PROVIDER_ENV,
  CODEX_BUILTIN_PROVIDER_ISOLATED_ENV,
} from "../src/managed-app-definitions/codex/runtime.ts";

function fakeChild() {
  const child = new EventEmitter() as any;
  child.killed = false;
  child.exitCode = null;
  child.pid = 4242;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

function fakeRuntimeHost(root: string, spawns: Array<{ args: string[]; env: NodeJS.ProcessEnv; unset?: readonly string[] }>) {
  return {
    paths: {
      runtimeDir: path.join(root, "runtime"),
      logDir: path.join(root, "logs"),
    },
    allocatePort: () => 8123,
    hasCommand: () => true,
    spawnLogged: (_command: string, args: string[], env: NodeJS.ProcessEnv, _logDir: string, _logName: string, _cwd?: string, _logHeader?: string, unset?: readonly string[]) => {
      spawns.push({ args, env, unset });
      return fakeChild();
    },
    stopProcessTree: async () => true,
    waitForUnixSocket: () => {},
    waitForHttp: () => {},
    patchSession: () => {},
    activeAppSessions: () => [],
  } as any;
}

const isolatedEnvironment = {
  OPENAI_API_KEY: "api-key",
  OPENAI_BASE_URL: "https://proxy.example/v1",
  OPENAI_ORGANIZATION: "org",
  OPENAI_PROJECT: "project",
  CODEX_API_KEY: "codex-api-key",
  CODEX_ACCESS_TOKEN: "codex-access-token",
  CODEX_APP_SERVER_CHATGPT_BASE_URL: "https://chatgpt-proxy.example",
  CODEX_REFRESH_TOKEN_URL_OVERRIDE: "https://refresh.example",
  CODEX_REVOKE_TOKEN_URL_OVERRIDE: "https://revoke.example",
  CODEX_APP_SERVER_LOGIN_CLIENT_ID: "client",
  CODEX_APP_SERVER_LOGIN_ISSUER: "https://issuer.example",
  CODEX_APP_SERVER_DEV_OPEN_APP_URL: "https://dev.example",
  CODEX_AUTHAPI_BASE_URL: "https://authapi.example",
  CODEX_AGENT_IDENTITY_AUTHAPI_BASE_URL: "https://agent-auth.example",
  CODEX_AGENT_IDENTITY_JWKS_BASE_URL: "https://jwks.example",
  OPENAI_FEDERATION_RULE_ID: "rule",
  OPENAI_IDENTITY_TOKEN_FILE: "/invalid-token-file",
  OPENAI_WORKLOAD_IDENTITY_CONTEXT: "context",
  TASK_HANDOFF_CODEX_BASE_URL: "https://legacy.example/v1",
  TASK_HANDOFF_CODEX_MODEL: "legacy-model",
};

test("official Codex app-server launch forces openai and removes ambient API-key and endpoint overrides", async () => {
  const previousTransport = process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT;
  process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT = "ws";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-runtime-"));
  const spawns: Array<{ args: string[]; env: NodeJS.ProcessEnv; unset?: readonly string[] }> = [];
  const extension = new CodexRuntimeExtension(fakeRuntimeHost(root, spawns));
  try {
    extension.sharedResource.replacePrivateEnvironment({
      TASK_HANDOFF_AGENT_TOOLS_ENDPOINT: "https://tools.example",
      TASK_HANDOFF_AGENT_TOOLS_TOKEN: "tools-token",
      [CODEX_BUILTIN_PROVIDER_ENV]: "1",
    });
    extension.sharedResource.acquire("codex", root, {
      PATH: "/usr/bin",
      CODEX_HOME: path.join(root, "private-codex"),
      TASK_HANDOFF_CODEX_PROVIDER_MDL_PRIMARY_API_KEY: "custom-provider-key",
      TASK_HANDOFF_REGISTRATION_TOKEN: "registration-token",
      ...isolatedEnvironment,
    }, "consumer");

    assert.equal(spawns.length, 1);
    const spawn = spawns[0];
    assert.deepEqual(spawn.args.slice(0, 14), [
      "-c", "mcp_servers.task_handoff.url='https://tools.example/mcp'",
      "-c", "mcp_servers.task_handoff.bearer_token_env_var='TASK_HANDOFF_AGENT_TOOLS_TOKEN'",
      "-c", "mcp_servers.task_handoff.tool_input_schema_max_bytes=8192",
      "-c", "mcp_servers.th_mini_app.url='https://tools.example/th-mini-app/mcp'",
      "-c", "mcp_servers.th_mini_app.bearer_token_env_var='TASK_HANDOFF_AGENT_TOOLS_TOKEN'",
      "-c", "mcp_servers.th_mini_app.tool_input_schema_max_bytes=8192",
      "-c", "model_provider='openai'",
    ]);
    assert.equal(spawn.args.includes("app-server"), true);
    assert.deepEqual(spawn.unset, CODEX_BUILTIN_PROVIDER_ISOLATED_ENV);
    for (const key of CODEX_BUILTIN_PROVIDER_ISOLATED_ENV) assert.equal(Object.hasOwn(spawn.env, key), false);
    assert.equal(spawn.env.CODEX_HOME, path.join(root, "private-codex"));
    assert.equal(spawn.env.TASK_HANDOFF_CODEX_PROVIDER_MDL_PRIMARY_API_KEY, "custom-provider-key");
    assert.equal(spawn.env.TASK_HANDOFF_REGISTRATION_TOKEN, "registration-token");
    assert.equal(spawn.env.TASK_HANDOFF_AGENT_TOOLS_TOKEN, "tools-token");
  } finally {
    await extension.stopAll();
    if (previousTransport === undefined) delete process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT;
    else process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT = previousTransport;
  }
});

test("non-official Codex app-server launch keeps the existing environment and arguments", async () => {
  const previousTransport = process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT;
  process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT = "ws";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-runtime-"));
  const spawns: Array<{ args: string[]; env: NodeJS.ProcessEnv; unset?: readonly string[] }> = [];
  const extension = new CodexRuntimeExtension(fakeRuntimeHost(root, spawns));
  try {
    extension.sharedResource.acquire("codex", root, {
      PATH: "/usr/bin",
      CODEX_HOME: path.join(root, "private-codex"),
      OPENAI_API_KEY: "existing-api-key",
    }, "consumer");

    assert.equal(spawns.length, 1);
    const spawn = spawns[0];
    assert.equal(spawn.args.some((arg) => arg.includes("model_provider")), false);
    assert.equal(spawn.unset, undefined);
    assert.equal(spawn.env.OPENAI_API_KEY, "existing-api-key");
  } finally {
    await extension.stopAll();
    if (previousTransport === undefined) delete process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT;
    else process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT = previousTransport;
  }
});

test("preserving the active Codex process on a private environment change reuses the shared child", async () => {
  const previousTransport = process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT;
  process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT = "ws";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-runtime-"));
  const spawns: Array<{ args: string[]; env: NodeJS.ProcessEnv; unset?: readonly string[] }> = [];
  const stops: number[] = [];
  const host = {
    ...fakeRuntimeHost(root, spawns),
    stopProcessTree: async (child: { pid?: number }) => {
      stops.push(child.pid ?? 0);
      return true;
    },
  } as any;
  const extension = new CodexRuntimeExtension(host);
  try {
    extension.sharedResource.replacePrivateEnvironment({ [CODEX_BUILTIN_PROVIDER_ENV]: "1" });
    const first = extension.sharedResource.acquire("codex", root, { PATH: "/usr/bin" }, "consumer-a");
    assert.equal(spawns.length, 1);
    assert.equal(stops.length, 0);

    extension.sharedResource.replacePrivateEnvironment({}, { preserveActive: true });
    assert.equal(stops.length, 0);
    const second = extension.sharedResource.acquire("codex", root, { PATH: "/usr/bin" }, "consumer-b");
    assert.equal(spawns.length, 1);
    assert.equal(second.details.pid, first.details.pid);

    await extension.stopAll();
    assert.equal(stops.length, 1);
  } finally {
    if (previousTransport === undefined) delete process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT;
    else process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT = previousTransport;
  }
});

test("an ambient builtin-provider flag cannot enable official launch without the private resource switch", async () => {
  const previousTransport = process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT;
  process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT = "ws";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-runtime-"));
  const spawns: Array<{ args: string[]; env: NodeJS.ProcessEnv; unset?: readonly string[] }> = [];
  const extension = new CodexRuntimeExtension(fakeRuntimeHost(root, spawns));
  try {
    extension.sharedResource.acquire("codex", root, {
      PATH: "/usr/bin",
      CODEX_HOME: path.join(root, "private-codex"),
      OPENAI_API_KEY: "existing-api-key",
      [CODEX_BUILTIN_PROVIDER_ENV]: "1",
    }, "consumer");

    assert.equal(spawns.length, 1);
    const spawn = spawns[0];
    assert.equal(spawn.args.some((arg) => arg.includes("model_provider")), false);
    assert.equal(spawn.unset, undefined);
    assert.equal(spawn.env.OPENAI_API_KEY, "existing-api-key");
  } finally {
    await extension.stopAll();
    if (previousTransport === undefined) delete process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT;
    else process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT = previousTransport;
  }
});
