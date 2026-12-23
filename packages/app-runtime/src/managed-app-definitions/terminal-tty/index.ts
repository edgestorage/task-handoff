import type { ManagedAppProvider } from "../types";
import { bundledDistribution } from "../shared";

export const terminalTtyProvider: ManagedAppProvider = {
  id: "terminal-tty",
  capabilities: { supportsCwdSelection: true },
  definition: ({ env }) => ({
    launcher: {
      id: "terminal-tty",
      name: "Terminal",
      kind: "tty",
      description: "Interactive shell in the task workspace.",
      command: env.SHELL || (process.platform === "win32" ? env.ComSpec || "cmd.exe" : "/bin/bash"),
    },
    detection: [{ type: "launcher-executable" }],
    distribution: bundledDistribution(),
  }),
};
