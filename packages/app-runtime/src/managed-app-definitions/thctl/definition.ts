import type { ManagedAppDefinition } from "../../types.ts";
import { THCTL_INSTANCE_CLI_MANAGED_VERSION } from "@task-handoff/protocol/internal/thctl-instance-cli";

export const THCTL_MANAGED_VERSION = THCTL_INSTANCE_CLI_MANAGED_VERSION;

export function thctlDefinition(env: NodeJS.ProcessEnv): ManagedAppDefinition {
  return {
    launcher: {
      id: "thctl",
      name: "thctl",
      kind: "tty",
      description: "TaskHandoff Control Plane command line client.",
      command: env.TASK_HANDOFF_THCTL_COMMAND || "thctl",
    },
    // Managed (install/uninstall) but never offered as a launchable app session.
    launchable: false,
    detection: [{ type: "launcher-executable", versionArgs: ["--version"] }],
    distribution: {
      recipes: [
        {
          type: "node-package",
          platforms: ["linux", "darwin", "win32"],
          arches: ["x64", "arm64"],
          installer: "npm",
          packages: ["@task-handoff/thctl"],
          managed: true,
          version: THCTL_MANAGED_VERSION,
          privilege: "user",
        },
      ],
    },
  };
}
