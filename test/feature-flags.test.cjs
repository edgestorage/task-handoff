const assert = require("node:assert/strict");
const test = require("node:test");

const { FEATURE_FLAG_DEFINITIONS, resolveFeatureFlags } = require("../shared/feature-flags.cjs");

test("official account is enabled by default while other feature flags remain opt-in", () => {
  assert.deepEqual(resolveFeatureFlags({}), { officialAccount: true, agentRuns: false, builtinProjects: false, thMiniApps: false, thAssistant: false, fileAccessScope: false });
  assert.deepEqual(
    resolveFeatureFlags({ TASK_HANDOFF_OFFICIAL_ACCOUNT_ENABLED: "1" }),
    { officialAccount: true, agentRuns: false, builtinProjects: false, thMiniApps: false, thAssistant: false, fileAccessScope: false },
  );
  assert.deepEqual(
    resolveFeatureFlags({ TASK_HANDOFF_OFFICIAL_ACCOUNT_ENABLED: "true" }),
    { officialAccount: false, agentRuns: false, builtinProjects: false, thMiniApps: false, thAssistant: false, fileAccessScope: false },
  );
  assert.deepEqual(
    resolveFeatureFlags({ TASK_HANDOFF_OFFICIAL_ACCOUNT_ENABLED: "0" }),
    { officialAccount: false, agentRuns: false, builtinProjects: false, thMiniApps: false, thAssistant: false, fileAccessScope: false },
  );
});

test("the canonical official account flag takes precedence over the v0.0.32 alias", () => {
  assert.equal(FEATURE_FLAG_DEFINITIONS.officialAccount.environmentVariable, "TASK_HANDOFF_OFFICIAL_ACCOUNT_ENABLED");
  assert.deepEqual(
    resolveFeatureFlags({ TASK_HANDOFF_CLOUD_RELAY_ENABLED: "1" }),
    { officialAccount: true, agentRuns: false, builtinProjects: false, thMiniApps: false, thAssistant: false, fileAccessScope: false },
  );
  assert.deepEqual(resolveFeatureFlags({
    TASK_HANDOFF_OFFICIAL_ACCOUNT_ENABLED: "0",
    TASK_HANDOFF_CLOUD_RELAY_ENABLED: "1",
  }), { officialAccount: false, agentRuns: false, builtinProjects: false, thMiniApps: false, thAssistant: false, fileAccessScope: false });
});

test("agent runs are gated by their own flag and stay off by default", () => {
  assert.equal(FEATURE_FLAG_DEFINITIONS.agentRuns.environmentVariable, "TASK_HANDOFF_AGENT_RUNS_ENABLED");
  assert.equal(FEATURE_FLAG_DEFINITIONS.agentRuns.legacyEnvironmentVariable, undefined);
  assert.equal(resolveFeatureFlags({ TASK_HANDOFF_AGENT_RUNS_ENABLED: "1" }).agentRuns, true);
  assert.equal(resolveFeatureFlags({ TASK_HANDOFF_AGENT_RUNS_ENABLED: "true" }).agentRuns, false);
  assert.equal(resolveFeatureFlags({ TASK_HANDOFF_OFFICIAL_ACCOUNT_ENABLED: "1" }).agentRuns, false);
});

test("built-in projects are gated by their own flag and stay off by default", () => {
  assert.equal(FEATURE_FLAG_DEFINITIONS.builtinProjects.environmentVariable, "TASK_HANDOFF_BUILTIN_PROJECTS_ENABLED");
  assert.equal(FEATURE_FLAG_DEFINITIONS.builtinProjects.legacyEnvironmentVariable, undefined);
  assert.equal(resolveFeatureFlags({ TASK_HANDOFF_BUILTIN_PROJECTS_ENABLED: "1" }).builtinProjects, true);
  assert.equal(resolveFeatureFlags({ TASK_HANDOFF_BUILTIN_PROJECTS_ENABLED: "true" }).builtinProjects, false);
  assert.equal(resolveFeatureFlags({ TASK_HANDOFF_AGENT_RUNS_ENABLED: "1" }).builtinProjects, false);
});

test("TH Mini Apps are gated by their own flag and stay off by default", () => {
  assert.equal(FEATURE_FLAG_DEFINITIONS.thMiniApps.environmentVariable, "TASK_HANDOFF_TH_MINI_APPS_ENABLED");
  assert.equal(FEATURE_FLAG_DEFINITIONS.thMiniApps.legacyEnvironmentVariable, undefined);
  assert.equal(resolveFeatureFlags({ TASK_HANDOFF_TH_MINI_APPS_ENABLED: "1" }).thMiniApps, true);
  assert.equal(resolveFeatureFlags({ TASK_HANDOFF_TH_MINI_APPS_ENABLED: "true" }).thMiniApps, false);
  assert.equal(resolveFeatureFlags({ TASK_HANDOFF_OFFICIAL_ACCOUNT_ENABLED: "1" }).thMiniApps, false);
});

test("TH Assistant UI is gated by its own flag and stays off by default", () => {
  assert.equal(FEATURE_FLAG_DEFINITIONS.thAssistant.environmentVariable, "TASK_HANDOFF_TH_ASSISTANT_ENABLED");
  assert.equal(FEATURE_FLAG_DEFINITIONS.thAssistant.legacyEnvironmentVariable, undefined);
  assert.equal(resolveFeatureFlags({ TASK_HANDOFF_TH_ASSISTANT_ENABLED: "1" }).thAssistant, true);
  assert.equal(resolveFeatureFlags({ TASK_HANDOFF_TH_ASSISTANT_ENABLED: "true" }).thAssistant, false);
  assert.equal(resolveFeatureFlags({ TASK_HANDOFF_TH_MINI_APPS_ENABLED: "1" }).thAssistant, false);
});

test("file access scope is gated by its own flag and stays off by default", () => {
  assert.equal(FEATURE_FLAG_DEFINITIONS.fileAccessScope.environmentVariable, "TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED");
  assert.equal(FEATURE_FLAG_DEFINITIONS.fileAccessScope.legacyEnvironmentVariable, undefined);
  assert.equal(resolveFeatureFlags({}).fileAccessScope, false);
  assert.equal(resolveFeatureFlags({ TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED: "1" }).fileAccessScope, true);
  assert.equal(resolveFeatureFlags({ TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED: "true" }).fileAccessScope, false);
  assert.equal(resolveFeatureFlags({ TASK_HANDOFF_TH_MINI_APPS_ENABLED: "1" }).fileAccessScope, false);
});
