import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import { AppInstallEnvironmentManager, MANAGED_NODE_VERSION, extractNodeZip } from "../src/web/app-install-environment.ts";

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

function installWindowsPrivateNodeToolchain(dataDir: string) {
  const root = path.join(dataDir, "toolchains", "node", `v${MANAGED_NODE_VERSION}`);
  fs.mkdirSync(root, { recursive: true });
  for (const command of ["node.exe", "npm.cmd"]) {
    fs.writeFileSync(path.join(root, command), "stub");
  }
  fs.writeFileSync(path.join(dataDir, "toolchains", "node", "current.json"), JSON.stringify({
    version: MANAGED_NODE_VERSION,
    root,
  }));
  return root;
}

test("managed app node toolchain supports Windows archives and runtime layout", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-install-environment-win-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const manager = new AppInstallEnvironmentManager({
    dataDir,
    stateDir: path.join(dataDir, "state"),
    env: { Path: "C:\\Windows\\System32" },
    platform: "win32",
    arch: "x64",
  });

  assert.equal(manager.supportsNodeToolchain(), true);
  const root = installWindowsPrivateNodeToolchain(dataDir);
  const runtime = manager.runtimeEnvironment();
  assert.equal(runtime.Path, undefined);
  assert.equal(runtime.PATH.startsWith(`${root};`), true);
  assert.equal(runtime.PATH.includes("C:\\Windows\\System32"), true);
});

test("Windows Node zip extraction strips the archive root and rejects unsafe paths", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-node-zip-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const archive = path.join(directory, "node.zip");
  const destination = path.join(directory, "extracted");
  fs.writeFileSync(archive, zipSync({
    "node-v24.19.0-win-x64/node.exe": strToU8("node"),
    "node-v24.19.0-win-x64/npm.cmd": strToU8("npm"),
  }));

  extractNodeZip(archive, destination);
  assert.equal(fs.readFileSync(path.join(destination, "node.exe"), "utf8"), "node");
  assert.equal(fs.readFileSync(path.join(destination, "npm.cmd"), "utf8"), "npm");

  const unsafe = path.join(directory, "unsafe.zip");
  fs.writeFileSync(unsafe, zipSync({ "../escape.txt": strToU8("bad") }));
  assert.throws(() => extractNodeZip(unsafe, path.join(directory, "unsafe")), /unsafe path/);
  assert.equal(fs.existsSync(path.join(directory, "escape.txt")), false);
});
