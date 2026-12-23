const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createPackageWithOptions } = require("@electron/asar");
const { normalizeNodePtyRuntime, validateDesktopServerRuntime, validateDesktopTrayResource } = require("../scripts/after-pack.cjs");

async function buildServerArchive(appOutDir, options = {}) {
  const source = path.join(appOutDir, "source");
  const resources = path.join(appOutDir, "TaskHandoff.app", "Contents", "Resources");
  fs.mkdirSync(resources, { recursive: true });
  for (const file of ["bin/task-handoff.js", "dist/cli.js", "dist/embedded-browser-control.js", "node_modules/fastify/package.json", "packages/control-plane-ui/dist/index.html"]) {
    if (file === options.omit) continue;
    const target = path.join(source, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "{}");
  }
  await createPackageWithOptions(source, path.join(resources, "app.asar"), { unpack: options.unpack });
}

test("afterPack forces node-pty to use its prebuild without doubling app.asar.unpacked", () => {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-after-pack-"));
  const nodePtyRoot = path.join(appOutDir, "TaskHandoff.app", "Contents", "Resources", "app.asar.unpacked", "node_modules", "node-pty");
  const libDir = path.join(nodePtyRoot, "lib");
  fs.mkdirSync(path.join(nodePtyRoot, "build", "Release"), { recursive: true });
  fs.mkdirSync(libDir, { recursive: true });
  fs.writeFileSync(path.join(nodePtyRoot, "build", "Release", "pty.node"), "rebuilt");
  fs.writeFileSync(
    path.join(libDir, "unixTerminal.js"),
    "helperPath = helperPath.replace('app.asar', 'app.asar.unpacked');\n",
  );

  const context = {
    appOutDir,
    electronPlatformName: "darwin",
    packager: { appInfo: { productFilename: "TaskHandoff" } },
  };
  normalizeNodePtyRuntime(context);
  normalizeNodePtyRuntime(context);

  assert.equal(fs.existsSync(path.join(nodePtyRoot, "build")), false);
  assert.match(fs.readFileSync(path.join(libDir, "unixTerminal.js"), "utf8"), /app\\\.asar\(\?!\\\.unpacked\)/);
});

test("afterPack rejects missing and unintentionally unpacked archive entries", async (contextTest) => {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-after-pack-runtime-"));
  contextTest.after(() => fs.rmSync(appOutDir, { recursive: true, force: true }));
  await buildServerArchive(appOutDir, { omit: "dist/embedded-browser-control.js", unpack: "**/fastify/package.json" });
  const context = {
    appOutDir,
    electronPlatformName: "darwin",
    packager: { appInfo: { productFilename: "TaskHandoff" } },
  };
  assert.throws(
    () => validateDesktopServerRuntime(context),
    /incomplete: dist\/embedded-browser-control\.js, node_modules\/fastify\/package\.json$/,
  );
});

test("afterPack requires the dedicated transparent tray icon", () => {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-after-pack-tray-"));
  const resources = path.join(appOutDir, "resources");
  fs.mkdirSync(resources, { recursive: true });
  const context = {
    appOutDir,
    electronPlatformName: "win32",
    packager: { appInfo: { productFilename: "TaskHandoff" } },
  };
  assert.throws(() => validateDesktopTrayResource(context), /tray icon is missing/);
  fs.writeFileSync(path.join(resources, "tray-icon.png"), "icon");
  assert.doesNotThrow(() => validateDesktopTrayResource(context));
});

test("afterPack rejects a desktop bundle that dropped a node agent bootstrap asset", async (contextTest) => {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-after-pack-bootstrap-"));
  contextTest.after(() => fs.rmSync(appOutDir, { recursive: true, force: true }));
  await buildServerArchive(appOutDir);
  const runtimeRoot = path.join(appOutDir, "TaskHandoff.app", "Contents", "Resources", "app.asar.unpacked");
  const context = {
    appOutDir,
    electronPlatformName: "darwin",
    packager: {
      appInfo: { productFilename: "TaskHandoff" },
      projectDir: path.resolve(__dirname, "../../.."),
    },
  };

  assert.throws(
    () => validateDesktopServerRuntime(context),
    /missing docker\/entrypoint\.sh, docker\/git-provision\.sh/,
  );

  const sourceDockerDir = path.join(context.packager.projectDir, "docker");
  const sourceAssets = fs.readdirSync(sourceDockerDir).filter((name) => fs.statSync(path.join(sourceDockerDir, name)).isFile());
  fs.mkdirSync(path.join(runtimeRoot, "docker"), { recursive: true });
  for (const name of sourceAssets) {
    if (name === "git-provision.sh") continue;
    fs.copyFileSync(path.join(sourceDockerDir, name), path.join(runtimeRoot, "docker", name));
  }

  assert.throws(
    () => validateDesktopServerRuntime(context),
    /missing docker\/git-provision\.sh/,
  );

  fs.copyFileSync(path.join(sourceDockerDir, "git-provision.sh"), path.join(runtimeRoot, "docker", "git-provision.sh"));
  assert.doesNotThrow(() => validateDesktopServerRuntime(context));
});
