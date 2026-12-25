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
  if (options.installation) {
    fs.mkdirSync(path.join(source, "build"), { recursive: true });
    fs.writeFileSync(path.join(source, "build", "installation.json"), JSON.stringify(options.installation));
  }
  for (const file of ["bin/task-handoff.js", "dist/cli.js", "dist/embedded-browser-control.js", "node_modules/fastify/package.json", "packages/control-plane-ui/dist/index.html"]) {
    if (file === options.omit) continue;
    const target = path.join(source, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "{}");
  }
  await createPackageWithOptions(source, path.join(resources, "app.asar"), { unpack: options.unpack });
}

test("afterPack prepares executable macOS node-pty helpers without doubling app.asar.unpacked", (contextTest) => {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-after-pack-"));
  contextTest.after(() => fs.rmSync(appOutDir, { recursive: true, force: true }));
  const nodePtyRoot = path.join(appOutDir, "TaskHandoff.app", "Contents", "Resources", "app.asar.unpacked", "node_modules", "node-pty");
  const libDir = path.join(nodePtyRoot, "lib");
  const helpers = ["darwin-arm64", "darwin-x64"].map((target) => path.join(nodePtyRoot, "prebuilds", target, "spawn-helper"));
  for (const helper of helpers) {
    fs.mkdirSync(path.dirname(helper), { recursive: true });
    fs.writeFileSync(helper, "helper", { mode: 0o644 });
  }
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
  for (const helper of helpers) {
    if (process.platform !== "win32") assert.equal(fs.statSync(helper).mode & 0o777, 0o755);
  }
  normalizeNodePtyRuntime(context);

  assert.equal(fs.existsSync(path.join(nodePtyRoot, "build")), false);
  assert.match(fs.readFileSync(path.join(libDir, "unixTerminal.js"), "utf8"), /app\\\.asar\(\?!\\\.unpacked\)/);
  fs.unlinkSync(helpers[0]);
  assert.throws(() => normalizeNodePtyRuntime(context), /darwin-arm64.*spawn-helper/);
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

test("desktop releases require the matching Kubernetes descriptor inside app.asar", async (contextTest) => {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-helm-"));
  contextTest.after(() => fs.rmSync(appOutDir, { recursive: true, force: true }));
  const projectDir = path.join(appOutDir, "source");
  fs.mkdirSync(path.join(projectDir, "docker"), { recursive: true });
  const context = {
    appOutDir, electronPlatformName: "darwin",
    packager: { projectDir, appInfo: { productFilename: "TaskHandoff", version: "1.2.3" } },
  };
  await buildServerArchive(appOutDir);
  assert.doesNotThrow(() => validateDesktopServerRuntime(context, false));
  assert.throws(() => validateDesktopServerRuntime(context, true), /incomplete: build\/installation.json/);
  await buildServerArchive(appOutDir, { installation: { chart: { version: "1.2.3" } } });
  assert.doesNotThrow(() => validateDesktopServerRuntime(context, true));
  context.packager.appInfo.version = "1.2.4";
  assert.throws(() => validateDesktopServerRuntime(context, true), /does not match/);
  context.packager.appInfo.version = "1.2.3";
  fs.writeFileSync(path.join(projectDir, "build", "installation.json"), "{}");
  assert.throws(() => validateDesktopServerRuntime(context, true), /does not match/);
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
