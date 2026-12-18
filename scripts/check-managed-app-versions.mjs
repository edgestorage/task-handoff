#!/usr/bin/env node

import { parseArgs } from "node:util";
import {
  assertManagedAppVersionsMatch,
  resolveManagedAppVersions,
} from "./managed-app-versions.mjs";

const { values: options } = parseArgs({
  options: {
    expected: { type: "string" },
  },
  strict: true,
});

try {
  const versions = resolveManagedAppVersions(process.env);
  if (options.expected !== undefined) {
    assertManagedAppVersionsMatch(versions, options.expected, "release version");
  }
  const summary = Object.entries(versions).map(([name, version]) => `${name}=${version}`).join(" ");
  process.stdout.write(`Managed app versions: ${summary}${options.expected ? ` (release ${options.expected})` : ""}\n`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
