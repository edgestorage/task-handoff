const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { registerWorkspaceRequire } = require("./workspace-require.js");

registerWorkspaceRequire();
require.extensions[".ts"] = (module, filename) => {
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true, allowSyntheticDefaultImports: true },
    fileName: filename,
  });
  module._compile(output.outputText, filename);
};

const { ThMiniAppPackageError, ThMiniAppPackageStore } = require("../packages/controlled-instance/src/th-mini-apps/package-store.ts");
const { ThMiniAppAppRevisionSchema } = require("../packages/protocol/src/th-mini-app-internal.ts");

const inputSchema = {
  type: "object",
  additionalProperties: false,
  properties: { path: { type: "string" } },
  required: ["path"],
};
const outputSchema = {
  type: "object",
  additionalProperties: false,
  properties: { path: { type: "string" }, content: { type: "string" } },
  required: ["path", "content"],
};

function workspace(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function write(root, relative, content) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function backendConfig(overrides = {}) {
  return {
    runtime: {
      engine: "node",
      abiVersion: 1,
      entry: "index.js",
      node: { versionRange: ">=24.0.0", dependencies: [] },
    },
    methods: [{
      id: "workspace.read",
      inputSchema,
      outputSchema,
      effect: "read",
      capabilities: ["workspace.read"],
      idempotent: true,
      timeoutMs: 30_000,
      maxOutputBytes: 1_048_576,
    }],
    ...overrides,
  };
}

function thMiniAppManifest(options = {}) {
  return {
    schemaVersion: 1,
    kind: "th-mini-app",
    name: options.name ?? "Workspace panel",
    ...(options.description ? { description: options.description } : {}),
    frontend: {
      entry: "index.html",
      renderer: "web",
      ...(options.frontend ?? {}),
    },
    ...(options.backend === false ? {} : { backend: backendConfig(options.backend ?? {}) }),
  };
}

function projectSource(root, options = {}) {
  write(root, "thapp.json", JSON.stringify(thMiniAppManifest(options)));
  write(root, "frontend/index.html", "<!doctype html><div id=\"app\"></div><script src=\"assets/app.js\"></script>");
  write(root, "frontend/assets/app.js", "document.querySelector('#app').textContent = 'workspace';");
  write(root, "frontend/assets/style.css", "#app { color: #111; }");
  if (options.backend !== false) {
    write(root, "backend/index.js", "export const methods = { async 'workspace.read'(input, context) { return { path: input.path, content: await context.fs.readFile(input.path) }; } };");
  }
  return root;
}

function packageError(code) {
  return (error) => error instanceof ThMiniAppPackageError && error.code === code;
}

function setArtifactStoredAt(root, kind, digest, storedAt) {
  const index = path.join(root, "index", `${kind}-${digest.slice("sha256:".length)}.json`);
  const value = JSON.parse(fs.readFileSync(index, "utf8"));
  value.storedAt = storedAt;
  fs.writeFileSync(index, JSON.stringify(value));
}

function setManifestStoredAt(root, digest, storedAt) {
  const index = path.join(root, "index", `manifest-${digest.slice("sha256:".length)}.json`);
  const value = JSON.parse(fs.readFileSync(index, "utf8"));
  value.storedAt = storedAt;
  fs.writeFileSync(index, JSON.stringify(value));
}

test("manifest icon must reference an existing frontend image relative to the project", (context) => {
  const root = workspace("task-handoff-th-mini-app-icon-");
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ThMiniAppPackageStore(path.join(root, "store"));
  const projectDir = projectSource(path.join(root, "project"));
  const prepare = (icon) => {
    write(projectDir, "thapp.json", JSON.stringify({ ...thMiniAppManifest(), icon }));
    return store.prepareRevision({ revision: 1, projectDir });
  };
  for (const icon of [null, "https://example.test/icon.png", "/icon.png", "backend/icon.png", "frontend/../icon.png", "frontend/%2e%2e/icon.png", "frontend/index.html"]) {
    assert.throws(() => prepare(icon), packageError("invalid_manifest"));
  }
  const icon = "frontend/assets/icon.svg";
  assert.throws(() => prepare(icon), packageError("missing_entry"));
  write(projectDir, icon, "<svg/>");
  assert.equal(prepare(icon).manifest.icon, icon);
});

test("one project manifest is stored with independent frontend and backend file trees", () => {
  const root = workspace("task-handoff-th-mini-app-store-");
  const store = new ThMiniAppPackageStore(root);
  const prepared = store.prepareRevision({ revision: 7, projectDir: projectSource(workspace("task-handoff-th-mini-app-project-")) });

  assert.equal(prepared.manifest.name, "Workspace panel");
  assert.equal(prepared.manifest.frontend.entry, "index.html");
  assert.equal(prepared.manifest.backend.runtime.entry, "index.js");
  assert.match(prepared.manifestDigest, /^sha256:[a-f0-9]{64}$/);
  assert.match(prepared.frontend.ref.digest, /^sha256:[a-f0-9]{64}$/);
  assert.match(prepared.backend.ref.digest, /^sha256:[a-f0-9]{64}$/);
  assert.notEqual(prepared.frontend.ref.digest, prepared.backend.ref.digest);
  assert.ok(prepared.frontend.files.some((file) => file.path === "index.html"));
  assert.ok(prepared.backend.files.some((file) => file.path === "index.js"));
  assert.equal(prepared.frontend.files.some((file) => file.path === "thapp.json"), false);
  assert.equal(prepared.backend.files.some((file) => file.path === "thapp.json"), false);
  assert.deepEqual(prepared.appRevision, ThMiniAppAppRevisionSchema.parse({
    revision: 7,
    manifestDigest: prepared.manifestDigest,
    frontend: prepared.frontend.ref,
    backend: prepared.backend.ref,
  }));
  assert.equal(store.readArtifact("frontend", prepared.frontend.ref.digest, { verify: true }).ref.digest, prepared.frontend.ref.digest);
  assert.equal(store.readArtifact("backend", prepared.backend.ref.digest, { verify: true }).ref.digest, prepared.backend.ref.digest);
  assert.deepEqual(store.readManifest(prepared.manifestDigest).manifest, prepared.manifest);
});

test("project file trees are deterministic while the manifest owns the revision metadata", () => {
  const left = workspace("task-handoff-th-mini-app-left-");
  projectSource(left);
  const right = workspace("task-handoff-th-mini-app-right-");
  write(right, "frontend/assets/style.css", "#app { color: #111; }");
  write(right, "frontend/assets/app.js", "document.querySelector('#app').textContent = 'workspace';");
  write(right, "frontend/index.html", "<!doctype html><div id=\"app\"></div><script src=\"assets/app.js\"></script>");
  write(right, "backend/index.js", "export const methods = { async 'workspace.read'(input, context) { return { path: input.path, content: await context.fs.readFile(input.path) }; } };");
  write(right, "thapp.json", JSON.stringify(thMiniAppManifest()));

  const store = new ThMiniAppPackageStore(workspace("task-handoff-th-mini-app-digest-"));
  const preparedLeft = store.importProject(left);
  const preparedRight = store.importProject(right);
  assert.equal(preparedLeft.frontend.ref.digest, preparedRight.frontend.ref.digest);
  assert.equal(preparedLeft.backend.ref.digest, preparedRight.backend.ref.digest);
  assert.equal(preparedLeft.manifestDigest, preparedRight.manifestDigest);

  const renamed = store.importProject(projectSource(workspace("task-handoff-th-mini-app-renamed-"), { name: "Renamed" }));
  assert.equal(renamed.frontend.ref.digest, preparedLeft.frontend.ref.digest);
  assert.equal(renamed.backend.ref.digest, preparedLeft.backend.ref.digest);
  assert.notEqual(renamed.manifestDigest, preparedLeft.manifestDigest);
});

test("prepareRevision supports optional backends and delivers only frontend entry data", () => {
  const staticProject = projectSource(workspace("task-handoff-th-mini-app-static-"), { backend: false });
  const store = new ThMiniAppPackageStore(workspace("task-handoff-th-mini-app-prepared-"));
  const staticApp = store.prepareRevision({ revision: 12, projectDir: staticProject });
  assert.equal(staticApp.backend, undefined);
  assert.equal(staticApp.appRevision.backend, undefined);
  assert.equal(staticApp.manifest.backend, undefined);

  const fixtureRoot = path.join(__dirname, "fixtures/th-mini-app-packages");
  const prepared = store.prepareRevision({ revision: 13, projectDir: fixtureRoot });
  const delivery = store.readFrontendDelivery(prepared.manifestDigest, prepared.frontend.ref.digest);
  assert.equal(delivery.entry, "index.html");
  assert.deepEqual(delivery.files.map((file) => file.path), ["assets/app.js", "assets/style.css", "index.html"]);
  const html = store.readFrontendFile(prepared.manifestDigest, prepared.frontend.ref.digest, "index.html");
  assert.equal(html.contentType, "text/html");
  assert.match(html.bytes.toString("utf8"), /<!doctype html>/);
  assert.equal(JSON.stringify(delivery).includes(prepared.backend.ref.digest), false);
  assert.equal(JSON.stringify(delivery).includes("workspace.read"), false);

  assert.throws(() => store.readFrontendFile(prepared.manifestDigest, prepared.frontend.ref.digest, "../backend/index.js"), packageError("unsafe_path"));
  assert.throws(() => store.readFrontendFile(prepared.manifestDigest, prepared.frontend.ref.digest, "missing.js"), packageError("missing_entry"));
  assert.throws(() => store.readFrontendFile(prepared.manifestDigest, prepared.backend.ref.digest, "index.js"), packageError("invalid_package"));
});

test("project validation rejects missing manifests, split folders, unsafe links and invalid Node backends", () => {
  const store = new ThMiniAppPackageStore(workspace("task-handoff-th-mini-app-invalid-"));
  assert.throws(() => store.prepareRevision({ revision: 1, projectDir: workspace("task-handoff-th-mini-app-empty-") }), packageError("invalid_manifest"));

  const split = workspace("task-handoff-th-mini-app-split-");
  write(split, "frontend/thapp.json", JSON.stringify({ schemaVersion: 1, kind: "frontend", entry: "index.html" }));
  write(split, "frontend/index.html", "<html></html>");
  assert.throws(() => store.importProject(split), packageError("invalid_manifest"));

  const missingBackend = projectSource(workspace("task-handoff-th-mini-app-missing-backend-"));
  fs.rmSync(path.join(missingBackend, "backend"), { recursive: true });
  assert.throws(() => store.importProject(missingBackend), packageError("invalid_package"));

  const undeclaredBackend = projectSource(workspace("task-handoff-th-mini-app-undeclared-backend-"), { backend: false });
  write(undeclaredBackend, "backend/index.js", "export const methods = {};");
  assert.throws(() => store.importProject(undeclaredBackend), packageError("invalid_manifest"));

  const symlinked = projectSource(workspace("task-handoff-th-mini-app-symlink-"));
  fs.symlinkSync(path.join(symlinked, "frontend/index.html"), path.join(symlinked, "frontend/alias.html"));
  assert.throws(() => store.importProject(symlinked), packageError("symlink"));

  const hardLinked = projectSource(workspace("task-handoff-th-mini-app-hardlink-"));
  fs.linkSync(path.join(hardLinked, "frontend/index.html"), path.join(hardLinked, "frontend/second.html"));
  assert.throws(() => store.importProject(hardLinked), packageError("non_regular_file"));

  const missingNode = projectSource(workspace("task-handoff-th-mini-app-missing-node-"), {
    backend: { runtime: { engine: "node", abiVersion: 1, entry: "index.js" } },
  });
  assert.throws(() => store.importProject(missingNode), packageError("invalid_manifest"));

  const nonJsEntry = projectSource(workspace("task-handoff-th-mini-app-non-js-entry-"), {
    backend: { runtime: { engine: "node", abiVersion: 1, entry: "index.wasm", node: { versionRange: ">=24.0.0", dependencies: [] } } },
  });
  write(nonJsEntry, "backend/index.wasm", Buffer.from([0, 97, 115, 109]));
  assert.throws(() => store.importProject(nonJsEntry), packageError("invalid_manifest"));
});

test("garbage collection keeps live manifests, frontend and backend trees", () => {
  const now = "2026-11-26T00:10:00.000Z";
  const root = workspace("task-handoff-th-mini-app-gc-");
  const store = new ThMiniAppPackageStore(root, { now: () => now });
  const live = store.importProject(projectSource(workspace("task-handoff-th-mini-app-gc-live-")));
  const oldProject = projectSource(workspace("task-handoff-th-mini-app-gc-old-"), { name: "Old" });
  write(oldProject, "frontend/old.css", ".old { color: red; }");
  write(oldProject, "backend/old.js", "export const old = true;");
  const old = store.importProject(oldProject);
  const recentProject = projectSource(workspace("task-handoff-th-mini-app-gc-recent-"), { name: "Recent" });
  write(recentProject, "frontend/recent.css", ".recent { color: blue; }");
  write(recentProject, "backend/recent.js", "export const recent = true;");
  const recent = store.importProject(recentProject);
  const projectPath = (prepared) => path.join(root, "projects", prepared.projectDigest.slice(7));
  for (const prepared of [live, old, recent]) {
    const time = new Date(prepared === recent ? now : "2026-11-20T00:00:00.000Z");
    fs.utimesSync(projectPath(prepared), time, time);
  }
  const appHash = (appId) => crypto.createHash("sha256").update(appId).digest("hex");
  for (const appId of ["live", "deleted"]) {
    write(root, `data/apps/${appHash(appId)}/state`, "value");
    write(root, `storage/${appHash(appId)}.json`, "{}");
  }

  for (const prepared of [live, old]) {
    setManifestStoredAt(root, prepared.manifestDigest, "2026-11-20T00:00:00.000Z");
    setArtifactStoredAt(root, "frontend", prepared.frontend.ref.digest, "2026-11-20T00:00:00.000Z");
    setArtifactStoredAt(root, "backend", prepared.backend.ref.digest, "2026-11-20T00:00:00.000Z");
  }
  setManifestStoredAt(root, recent.manifestDigest, now);
  setArtifactStoredAt(root, "frontend", recent.frontend.ref.digest, now);
  setArtifactStoredAt(root, "backend", recent.backend.ref.digest, now);

  const result = store.collectGarbage({
    deletedAppIds: ["deleted"],
    liveProjectDigests: [live.projectDigest],
    liveManifestDigests: [live.manifestDigest],
    liveFrontendDigests: [live.frontend.ref.digest],
    liveBackendDigests: [live.backend.ref.digest],
    minimumAgeMs: 10 * 60_000,
  });
  assert.deepEqual(result, {
    removedManifestDigests: [old.manifestDigest],
    removedFrontendDigests: [old.frontend.ref.digest],
    removedBackendDigests: [old.backend.ref.digest],
    skippedRecent: 4,
  });
  assert.equal(fs.existsSync(projectPath(old)), false);
  assert.equal(fs.existsSync(projectPath(live)), true);
  assert.equal(fs.existsSync(projectPath(recent)), true);
  for (const appId of ["live", "deleted"]) {
    assert.equal(fs.existsSync(path.join(root, "data/apps", appHash(appId))), appId === "live");
    assert.equal(fs.existsSync(path.join(root, "storage", `${appHash(appId)}.json`)), appId === "live");
  }
  assert.equal(store.readManifest(live.manifestDigest).manifest.name, "Workspace panel");
  assert.equal(store.readArtifact("frontend", recent.frontend.ref.digest, { verify: true }).ref.digest, recent.frontend.ref.digest);
  assert.equal(fs.existsSync(path.join(root, "manifests", old.manifestDigest.slice("sha256:".length))), false);
  assert.equal(fs.existsSync(path.join(root, "frontend", old.frontend.ref.digest.slice("sha256:".length))), false);
  assert.equal(fs.existsSync(path.join(root, "backend", old.backend.ref.digest.slice("sha256:".length))), false);
});

test("managed source survives workspace removal and checkout never mutates the snapshot", () => {
  const root = workspace("mini-project-store-");
  const source = projectSource(workspace("mini-project-input-"));
  write(source, "src/source.ts", "original");
  const store = new ThMiniAppPackageStore(root);
  const { projectDigest } = store.importProject(source);
  fs.rmSync(source, { recursive: true });
  const target = workspace("mini-checkout-");
  const first = store.checkoutProject(projectDigest, target);
  write(first, "src/source.ts", "local");
  const second = store.checkoutProject(projectDigest, target);
  assert.notEqual(first, second);
  assert.equal(fs.readFileSync(path.join(second, "src/source.ts"), "utf8"), "original");
  store.collectGarbage({ deletedAppIds: [], liveManifestDigests: [], liveProjectDigests: [], liveFrontendDigests: [], liveBackendDigests: [], minimumAgeMs: 0 });
  assert.throws(() => store.verifyProject(projectDigest));
});
