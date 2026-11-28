export function miniAppsRuntimeEnvironment(environment: NodeJS.ProcessEnv = process.env) {
  return {
    TASK_HANDOFF_MINI_APPS_ENABLED: environment.TASK_HANDOFF_MINI_APPS_ENABLED === "1" ? "1" : "0",
  };
}

/**
 * Pin local mini-app backends to the Node Agent's Node executable instead of
 * inheriting whatever runtime launched the controlled instance.
 */
export function localMiniAppRuntimeEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
  executable: string = process.execPath,
) {
  return {
    TASK_HANDOFF_MINI_APP_NODE_EXECUTABLE: environment.TASK_HANDOFF_MINI_APP_NODE_EXECUTABLE?.trim() || executable,
  };
}
