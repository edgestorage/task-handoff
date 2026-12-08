const FEATURE_FLAG_DEFINITIONS = Object.freeze({
  officialAccount: Object.freeze({
    environmentVariable: "TASK_HANDOFF_OFFICIAL_ACCOUNT_ENABLED",
    // Compatibility for v0.0.32: mobile releases used the relay-specific name.
    legacyEnvironmentVariable: "TASK_HANDOFF_CLOUD_RELAY_ENABLED",
    defaultValue: true,
  }),
  agentRuns: Object.freeze({
    environmentVariable: "TASK_HANDOFF_AGENT_RUNS_ENABLED",
    defaultValue: false,
  }),
  // Gates the product-shipped built-in project that the node agent materializes
  // on the host. It controls both the build step that pulls the published skill
  // into the node-agent package and the node-agent projection that offers the
  // folder; a build without the flag ships no content.
  builtinProjects: Object.freeze({
    environmentVariable: "TASK_HANDOFF_BUILTIN_PROJECTS_ENABLED",
    defaultValue: false,
  }),
  thMiniApps: Object.freeze({
    environmentVariable: "TASK_HANDOFF_TH_MINI_APPS_ENABLED",
    defaultValue: false,
  }),
  thAssistant: Object.freeze({
    environmentVariable: "TASK_HANDOFF_TH_ASSISTANT_ENABLED",
    defaultValue: false,
  }),
  // Hidden until the instance settings control and all runtime surfaces are ready.
  fileAccessScope: Object.freeze({
    environmentVariable: "TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED",
    defaultValue: false,
  }),
});

function resolveFeatureFlags(environment = process.env) {
  return Object.freeze(Object.fromEntries(Object.entries(FEATURE_FLAG_DEFINITIONS).map(([name, definition]) => {
    const configured = environment[definition.environmentVariable]
      ?? environment[definition.legacyEnvironmentVariable];
    return [name, configured === undefined ? definition.defaultValue === true : configured === "1"];
  })));
}

module.exports = {
  FEATURE_FLAG_DEFINITIONS,
  resolveFeatureFlags,
};
