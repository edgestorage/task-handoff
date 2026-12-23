import assert from "node:assert/strict";
import test from "node:test";
import { CodexBuiltinProviderRuntime } from "../src/web/codex-builtin-provider.ts";

function createHarness(options: { initialEnabled?: boolean; active?: boolean; idle?: boolean } = {}) {
  const calls: string[] = [];
  const state = {
    active: options.active ?? false,
    idle: options.idle ?? true,
    cancelError: undefined as unknown,
  };
  const runtime = new CodexBuiltinProviderRuntime({
    initialEnabled: options.initialEnabled === true,
    hasActiveSharedProcess: () => state.active,
    isIdle: () => state.idle,
    applyConfig: (enabled) => {
      calls.push(`config:${enabled}`);
    },
    setRuntimeEnvironment: (enabled, updateOptions) => {
      calls.push(`env:${enabled}:${updateOptions.preserveActive}`);
    },
    stopSharedProcess: async () => {
      calls.push("stop");
      state.active = false;
    },
    cancelPendingLogin: () => {
      calls.push("cancel-login");
      if (state.cancelError) throw state.cancelError;
    },
  });
  return { runtime, calls, state };
}

test("disabling applies immediately without restarting the active Codex process", async () => {
  const { runtime, calls } = createHarness({ initialEnabled: true, active: true });
  const state = await runtime.updateDesired(false);
  assert.deepEqual(state, { enabled: false, desiredEnabled: false, restartRequired: false });
  assert.deepEqual(calls, ["config:false", "env:false:true", "cancel-login"]);
});

test("enabling a running instance marks restart required until idle confirmation", async () => {
  const { runtime, calls, state } = createHarness({ initialEnabled: false, active: true, idle: false });
  assert.deepEqual(await runtime.updateDesired(true), {
    enabled: false,
    desiredEnabled: true,
    restartRequired: true,
  });
  assert.deepEqual(calls, []);
  await assert.rejects(
    () => runtime.applyPendingRestart(),
    (error: unknown) => Boolean(error && typeof error === "object"
      && "code" in error && error.code === "CODEX_BUILTIN_PROVIDER_RESTART_BUSY"
      && "statusCode" in error && error.statusCode === 409),
  );
  assert.deepEqual(calls, []);

  state.idle = true;
  assert.deepEqual(await runtime.applyPendingRestart(), {
    enabled: true,
    desiredEnabled: true,
    restartRequired: false,
  });
  assert.deepEqual(calls, ["stop", "config:true", "env:true:true"]);
});

test("enabling without an active shared process applies immediately", async () => {
  const { runtime, calls } = createHarness({ initialEnabled: false, active: false });
  assert.deepEqual(await runtime.updateDesired(true), {
    enabled: true,
    desiredEnabled: true,
    restartRequired: false,
  });
  assert.deepEqual(calls, ["config:true", "env:true:true"]);
});

test("disabling a pending enable cancels the restart without stopping the process", async () => {
  const { runtime, calls } = createHarness({ initialEnabled: false, active: true });
  await runtime.updateDesired(true);
  assert.deepEqual(await runtime.updateDesired(false), {
    enabled: false,
    desiredEnabled: false,
    restartRequired: false,
  });
  assert.deepEqual(calls, ["config:false", "env:false:true", "cancel-login"]);
});

test("a pending login cancellation failure does not block disabling", async () => {
  const { runtime, calls, state } = createHarness({ initialEnabled: true, active: true });
  state.cancelError = new Error("unsupported");
  const result = await runtime.updateDesired(false);
  assert.equal(result.enabled, false);
  assert.ok(calls.includes("cancel-login"));
});
