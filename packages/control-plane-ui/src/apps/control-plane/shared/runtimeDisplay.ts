import type { Translate } from "../../../i18n/status.ts";

const BUILTIN_RUNTIME_LABEL = "task-handoff.node-agent.builtin";
const BUILTIN_LOCAL_DOCKER_RUNTIME_ID = "runtime_local_docker";
const BUILTIN_WSL_RUNTIME_ID = "runtime_wsl_host";

type RuntimeDisplaySource = {
  id?: string;
  name: string;
  type: string;
  labels?: Record<string, string>;
};

export function runtimeDisplayName(runtime: RuntimeDisplaySource, t: Translate) {
  if (runtime.id === BUILTIN_LOCAL_DOCKER_RUNTIME_ID) return t("instances.runtimeNames.localDocker");
  if (runtime.type === "local") return t("instances.runtimeNames.localRuntime");
  if (runtime.id === BUILTIN_WSL_RUNTIME_ID || (runtime.type === "wsl" && runtime.labels?.[BUILTIN_RUNTIME_LABEL] === "true")) {
    return t("instances.runtimeNames.wsl");
  }
  if (runtime.type === "kubernetes") return t("instances.runtimeNames.kubernetes");
  return runtime.name;
}
