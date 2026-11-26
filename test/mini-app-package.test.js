const assert = require("node:assert/strict");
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

const { MiniAppPackageError, MiniAppPackageStore } = require("../packages/controlled-instance/src/mini-apps/package-store.ts");
const { MiniAppAppRevisionSchema, MiniAppFrontendManifestSchema, MiniAppInstanceManifestSchema } = require("../packages/protocol/src/mini-apps.ts");

const inputSchema = {
  type: "object",
  properties: { profile: { type: "string" } },
  required: ["profile"],
};
const outputSchema = {
  type: "object",
  properties: { ok: { type: "boolean" } },
  required: ["ok"],
};

function workspace(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function write(root, relative, content) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function frontendSource(root, overrides = {}) {
  write(root, "mini-app.json", JSON.stringify({
    schemaVersion: 1,
    kind: "frontend",
    name: "Workspace panel",
    entry: "index.html",
    renderer: "web",
    scripts: [{ id: "run-checks", inputSchema, outputSchema }],
    ...overrides,
  }));
  write(root, "index.html", "<!doctype html><div id=\"app\"></div><script src=\"assets/app.js\"></script>");
  write(root, "assets/app.js", "document.querySelector('#app').textContent = 'workspace';");
  write(root, "assets/style.css", "#app { color: #111; }");
  return root;
}

function instanceSource(root, overrides = {}) {
  write(root, "mini-app.json", JSON.stringify({
    schemaVersion: 1,
    kind: "instance",
    scripts: [{ id: "run-checks", entry: "scripts/run-checks.js", inputSchema, outputSchema }],
    ...overrides,
  }));
  write(root, "scripts/run-checks.js", "export async function run(input) { return { ok: Boolean(input.profile) }; }");
  return root;
}

function packageError(code) {
  return (error) => error instanceof MiniAppPackageError && error.code === code;
}

function setStoredAt(root, kind, digest, storedAt) {
  const index = path.join(root, "index", kind, `${digest.slice("sha256:".length)}.json`);
  const value = JSON.parse(fs.readFileSync(index, "utf8"));
  value.storedAt = storedAt;
  fs.writeFileSync(index, JSON.stringify(value));
}

test("frontend and instance packages are stored and verified as independent artifacts", () => {
  const root = workspace("task-handoff-mini-app-store-");
  const store = new MiniAppPackageStore(root);
  const frontend = store.importDirectory("frontend", frontendSource(workspace("task-handoff-mini-app-frontend-")));
  const instance = store.importDirectory("instance", instanceSource(workspace("task-handoff-mini-app-instance-")));

  assert.equal(frontend.ref.kind, "frontend");
  assert.equal(instance.ref.kind, "instance");
  assert.match(frontend.ref.digest, /^sha256:[a-f0-9]{64}$/);
  assert.match(instance.ref.digest, /^sha256:[a-f0-9]{64}$/);
  assert.notEqual(frontend.ref.digest, instance.ref.digest);
  assert.deepEqual(frontend.manifest, MiniAppFrontendManifestSchema.parse(frontend.manifest));
  assert.deepEqual(instance.manifest, MiniAppInstanceManifestSchema.parse(instance.manifest));
  assert.ok(frontend.files.some((file) => file.path === "index.html"));
  assert.ok(instance.files.some((file) => file.path === "scripts/run-checks.js"));
  assert.equal(store.verifyArtifact("frontend", frontend.ref.digest).ref.digest, frontend.ref.digest);
  assert.equal(store.verifyArtifact("instance", instance.ref.digest).ref.digest, instance.ref.digest);
});

test("package digests are deterministic across file creation order", () => {
  const left = workspace("task-handoff-mini-app-left-");
  frontendSource(left);
  const right = workspace("task-handoff-mini-app-right-");
  write(right, "assets/style.css", "#app { color: #111; }");
  write(right, "assets/app.js", "document.querySelector('#app').textContent = 'workspace';");
  write(right, "index.html", "<!doctype html><div id=\"app\"></div><script src=\"assets/app.js\"></script>");
  write(right, "mini-app.json", JSON.stringify({
    schemaVersion: 1,
    kind: "frontend",
    name: "Workspace panel",
    entry: "index.html",
    renderer: "web",
    scripts: [{ id: "run-checks", inputSchema, outputSchema }],
  }));

  const store = new MiniAppPackageStore(workspace("task-handoff-mini-app-digest-"));
  assert.equal(store.importDirectory("frontend", left).ref.digest, store.importDirectory("frontend", right).ref.digest);
});

test("prepareRevision binds the two artifacts into one App revision", () => {
  const store = new MiniAppPackageStore(workspace("task-handoff-mini-app-revision-"));
  const prepared = store.prepareRevision({
    revision: 7,
    frontendDir: frontendSource(workspace("task-handoff-mini-app-frontend-")),
    instanceDir: instanceSource(workspace("task-handoff-mini-app-instance-")),
  });

  assert.equal(prepared.appRevision.revision, 7);
  assert.equal(prepared.appRevision.frontend.digest, prepared.frontend.ref.digest);
  assert.equal(prepared.appRevision.instance.digest, prepared.instance.ref.digest);
  assert.deepEqual(MiniAppAppRevisionSchema.parse(prepared.appRevision), prepared.appRevision);
});

test("prepareRevision allows a frontend without an instance package when it declares no scripts", () => {
  const store = new MiniAppPackageStore(workspace("task-handoff-mini-app-no-instance-"));
  const source = frontendSource(workspace("task-handoff-mini-app-frontend-"), { scripts: [] });
  const prepared = store.prepareRevision({ revision: 1, frontendDir: source });
  assert.equal(prepared.instance, undefined);
  assert.equal(prepared.appRevision.instance, undefined);
});

test("prepareRevision treats an explicit null instance digest as package removal", () => {
  const store = new MiniAppPackageStore(workspace("task-handoff-mini-app-remove-instance-"));
  const source = frontendSource(workspace("task-handoff-mini-app-frontend-"), { scripts: [] });
  const prepared = store.prepareRevision({ revision: 2, frontendDir: source, instanceDigest: null });
  assert.equal(prepared.instance, undefined);
  assert.equal(prepared.appRevision.instance, undefined);
});

test("prepareRevision rejects a frontend script without a matching instance implementation", () => {
  const store = new MiniAppPackageStore(workspace("task-handoff-mini-app-mismatch-"));
  assert.throws(
    () => store.prepareRevision({
      revision: 2,
      frontendDir: frontendSource(workspace("task-handoff-mini-app-frontend-")),
      instanceDir: instanceSource(workspace("task-handoff-mini-app-instance-"), {
        scripts: [{ id: "other", entry: "scripts/run-checks.js", inputSchema, outputSchema }],
      }),
    }),
    packageError("contract_mismatch"),
  );
});

test("prepareRevision rejects differing frontend and instance script contracts", () => {
  const store = new MiniAppPackageStore(workspace("task-handoff-mini-app-contract-"));
  assert.throws(
    () => store.prepareRevision({
      revision: 3,
      frontendDir: frontendSource(workspace("task-handoff-mini-app-frontend-")),
      instanceDir: instanceSource(workspace("task-handoff-mini-app-instance-"), {
        scripts: [{ id: "run-checks", entry: "scripts/run-checks.js", inputSchema: { type: "string" }, outputSchema }],
      }),
    }),
    packageError("contract_mismatch"),
  );
});

test("package validation rejects wrong package kinds, missing entries, symlinks, and tampering", () => {
  const storeRoot = workspace("task-handoff-mini-app-invalid-");
  const store = new MiniAppPackageStore(storeRoot);
  const frontendDir = frontendSource(workspace("task-handoff-mini-app-frontend-"));
  assert.throws(() => store.importDirectory("instance", frontendDir), packageError("wrong_package_kind"));

  const missingEntry = frontendSource(workspace("task-handoff-mini-app-missing-"), { entry: "missing.html" });
  assert.throws(() => store.importDirectory("frontend", missingEntry), packageError("missing_entry"));

  const symlinkSource = frontendSource(workspace("task-handoff-mini-app-symlink-"));
  fs.symlinkSync(path.join(symlinkSource, "index.html"), path.join(symlinkSource, "linked.html"));
  assert.throws(() => store.importDirectory("frontend", symlinkSource), packageError("symlink"));

  const stored = store.importDirectory("frontend", frontendSource(workspace("task-handoff-mini-app-tamper-")));
  fs.appendFileSync(path.join(stored.root, "assets/app.js"), "\n// tampered");
  assert.throws(() => store.verifyArtifact("frontend", stored.ref.digest), packageError("invalid_package"));
});

test("package limits are enforced before an artifact becomes visible", () => {
  const store = new MiniAppPackageStore(workspace("task-handoff-mini-app-limits-"), { limits: { maxFiles: 1 } });
  assert.throws(() => store.importDirectory("frontend", frontendSource(workspace("task-handoff-mini-app-frontend-"))), packageError("too_many_files"));
});

test("shared fixtures produce the same artifact references expected by the Rust implementation", () => {
  const root = path.join(__dirname, "fixtures/mini-app-packages");
  const store = new MiniAppPackageStore(workspace("task-handoff-mini-app-parity-"));
  const prepared = store.prepareRevision({
    revision: 11,
    frontendDir: path.join(root, "frontend"),
    instanceDir: path.join(root, "instance"),
  });

  assert.deepEqual(prepared.frontend.ref, {
    kind: "frontend",
    digest: "sha256:07e23bdfabd21762fbee8b1fcb236fa32981e897543672846b24146faba51590",
    manifestDigest: "sha256:0c3689c7d64774db808545efac8625a163e4af4026d195e145700b822c199aba",
    sizeBytes: 1010,
    fileCount: 4,
  });
  assert.deepEqual(prepared.instance.ref, {
    kind: "instance",
    digest: "sha256:503f6c2c7ec33982357b709231bfbb55c11bf024218fcf0aef7ca9e4a1fcaa03",
    manifestDigest: "sha256:2d36ad962bfff765653e4344877eb28ef588451818c072f9133cb9eaaa1679e9",
    sizeBytes: 592,
    fileCount: 2,
  });
  assert.equal(prepared.appRevision.frontend.digest, prepared.frontend.ref.digest);
  assert.equal(prepared.appRevision.instance.digest, prepared.instance.ref.digest);
});

test("frontend delivery exposes only regular frontend files with verified bytes", () => {
  const root = path.join(__dirname, "fixtures/mini-app-packages");
  const store = new MiniAppPackageStore(workspace("task-handoff-mini-app-delivery-"));
  const prepared = store.prepareRevision({
    revision: 12,
    frontendDir: path.join(root, "frontend"),
    instanceDir: path.join(root, "instance"),
  });

  const delivery = store.readFrontendDelivery(prepared.frontend.ref.digest);
  assert.equal(delivery.entry, "index.html");
  assert.deepEqual(delivery.files.map((file) => file.path), [
    "assets/app.js",
    "assets/style.css",
    "index.html",
    "mini-app.json",
  ]);
  const html = store.readFrontendFile(prepared.frontend.ref.digest, "index.html");
  assert.equal(html.contentType, "text/html");
  assert.match(html.bytes.toString("utf8"), /<!doctype html>/);
  assert.equal(html.artifact.digest, prepared.frontend.ref.digest);

  assert.throws(
    () => store.readFrontendFile(prepared.frontend.ref.digest, "../instance/scripts/run-checks.js"),
    packageError("unsafe_path"),
  );
  assert.throws(
    () => store.readFrontendFile(prepared.frontend.ref.digest, "missing.js"),
    packageError("missing_entry"),
  );
  assert.throws(
    () => store.readFrontendFile(prepared.instance.ref.digest, "scripts/run-checks.js"),
    packageError("invalid_package"),
  );

  fs.appendFileSync(path.join(prepared.frontend.root, "index.html"), "tampered");
  assert.throws(
    () => store.readFrontendFile(prepared.frontend.ref.digest, "index.html"),
    packageError("invalid_package"),
  );
});

test("garbage collection keeps live references and removes only aged orphan packages", () => {
  let now = "2026-11-26T00:10:00.000Z";
  const root = workspace("task-handoff-mini-app-gc-");
  const store = new MiniAppPackageStore(root, { now: () => now });
  const liveFrontend = store.importDirectory("frontend", frontendSource(workspace("task-handoff-mini-app-gc-live-front-"), { name: "Live" }));
  const liveInstance = store.importDirectory("instance", instanceSource(workspace("task-handoff-mini-app-gc-live-inst-")));
  const oldFrontend = store.importDirectory("frontend", frontendSource(workspace("task-handoff-mini-app-gc-old-front-"), { name: "Old" }));
  const oldInstanceSource = instanceSource(workspace("task-handoff-mini-app-gc-old-inst-"));
  write(oldInstanceSource, "scripts/old.js", "export const old = true;");
  const oldInstance = store.importDirectory("instance", oldInstanceSource);
  const recentFrontend = store.importDirectory("frontend", frontendSource(workspace("task-handoff-mini-app-gc-recent-front-"), { name: "Recent" }));

  for (const artifact of [liveFrontend, liveInstance, oldFrontend, oldInstance]) {
    setStoredAt(root, artifact.ref.kind, artifact.ref.digest, "2026-11-20T00:00:00.000Z");
  }
  setStoredAt(root, recentFrontend.ref.kind, recentFrontend.ref.digest, now);

  const result = store.collectGarbage({
    liveFrontendDigests: [liveFrontend.ref.digest],
    liveInstanceDigests: [liveInstance.ref.digest],
    minimumAgeMs: 10 * 60_000,
  });
  assert.deepEqual(result, {
    removedFrontendDigests: [oldFrontend.ref.digest],
    removedInstanceDigests: [oldInstance.ref.digest],
    skippedRecent: 1,
  });
  assert.equal(store.verifyArtifact("frontend", liveFrontend.ref.digest).ref.digest, liveFrontend.ref.digest);
  assert.equal(store.verifyArtifact("instance", liveInstance.ref.digest).ref.digest, liveInstance.ref.digest);
  assert.equal(store.verifyArtifact("frontend", recentFrontend.ref.digest).ref.digest, recentFrontend.ref.digest);
  for (const artifact of [oldFrontend, oldInstance]) {
    assert.equal(fs.existsSync(path.join(root, artifact.ref.kind, artifact.ref.digest.slice("sha256:".length))), false);
    assert.equal(fs.existsSync(path.join(root, "index", artifact.ref.kind, `${artifact.ref.digest.slice("sha256:".length)}.json`)), false);
  }
});
