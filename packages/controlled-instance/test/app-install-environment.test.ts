import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AppInstallEnvironmentManager, MANAGED_NODE_VERSION } from "../src/web/app-install-environment.ts";

function installPrivateNodeToolchain(dataDir: string) {
  const root = path.join(dataDir, "toolchains", "node", `v${MANAGED_NODE_VERSION}`);
  const binDir = path.join(root, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  for (const command of ["node", "npm"]) {
    fs.writeFileSync(path.join(binDir, command), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  fs.writeFileSync(path.join(dataDir, "toolchains", "node", "current.json"), JSON.stringify({
    version: MANAGED_NODE_VERSION,
    root,
  }));
  return binDir;
}

test("managed app private node overrides prepend PATH instead of replacing it", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-install-environment-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const env = { PATH: ["/usr/bin", "/bin"].join(path.delimiter), HOME: "/tmp/home" };
  const manager = new AppInstallEnvironmentManager({
    dataDir,
    stateDir: path.join(dataDir, "state"),
    env,
    platform: "darwin",
    arch: "arm64",
  });
  const binDir = installPrivateNodeToolchain(dataDir);
  const expectedPath = [binDir, ...env.PATH.split(path.delimiter)].join(path.delimiter);

  assert.equal(manager.runtimeOverrides().PATH, expectedPath);

  // Managed model environments do not carry PATH. The runtime override must
  // still be composed on top of the process PATH rather than rebuilding PATH
  // from that subset.
  const managed = { OPENAI_API_KEY: "test-key", ...manager.runtimeOverrides() };
  assert.equal(managed.PATH, expectedPath);
});
