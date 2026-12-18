export const CLI_GLOBAL_OPTIONS = [
  { flags: "--profile <label>", description: "Profile to use (overrides TASK_HANDOFF_CLI_PROFILE)" },
  { flags: "--direct", description: "Use the default stored profile directly instead of the instance connection broker" },
  { flags: "--broker", description: "Force the instance connection broker for this command" },
  { flags: "--json", description: "Emit JSON (the default output format)" },
  { flags: "--table", description: "Emit human-readable data as tables" },
  { flags: "--yes", description: "Skip interactive confirmation for write commands" },
  { flags: "--dry-run", description: "Print the request a write command would send without sending it" },
  { flags: "--token-stdin", description: "Read a secret (token, join token, credential) from stdin instead of a flag" },
  { flags: "--no-update-check", description: "Skip background CLI/skill checks and silent skill updates" },
] as const;
