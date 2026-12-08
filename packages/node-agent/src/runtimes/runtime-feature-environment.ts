export function thMiniAppsRuntimeEnvironment(environment: NodeJS.ProcessEnv = process.env) {
  return {
    TASK_HANDOFF_TH_MINI_APPS_ENABLED: environment.TASK_HANDOFF_TH_MINI_APPS_ENABLED === "1" ? "1" : "0",
  };
}

/** Keep hidden instance settings and their runtime enforcement on the same gate. */
export function fileAccessScopeRuntimeEnvironment(environment: NodeJS.ProcessEnv = process.env) {
  return {
    TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED: environment.TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED === "1" ? "1" : "0",
  };
}

/** TH Mini App debugging is enabled by default, but can be rolled back without
 * disabling the normal iframe, Bridge, or backend feature. */
export function thMiniAppDebugFeatureEnabled(environment: NodeJS.ProcessEnv = process.env) {
  const value = environment.TASK_HANDOFF_TH_MINI_APP_DEBUG_ENABLED?.trim().toLowerCase();
  return value !== "0" && value !== "false" && value !== "off" && value !== "no";
}

export function thMiniAppDebugRuntimeEnvironment(environment: NodeJS.ProcessEnv = process.env) {
  return {
    TASK_HANDOFF_TH_MINI_APP_DEBUG_ENABLED: thMiniAppDebugFeatureEnabled(environment) ? "1" : "0",
  };
}

/**
 * Pin local th-mini-app backends to the Node Agent's Node executable instead of
 * inheriting whatever runtime launched the controlled instance.
 */
export function localThMiniAppRuntimeEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
  executable: string = process.execPath,
) {
  return {
    TASK_HANDOFF_TH_MINI_APP_NODE_EXECUTABLE: environment.TASK_HANDOFF_TH_MINI_APP_NODE_EXECUTABLE?.trim() || executable,
  };
}
