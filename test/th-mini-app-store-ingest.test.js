const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const test = require("node:test");
const ts = require("typescript");
const Fastify = require("fastify");
const { registerWorkspaceRequire } = require("./workspace-require.js");

registerWorkspaceRequire();
require.extensions[".ts"] = (module, filename) => {
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true,
    },
    fileName: filename,
  });
  module._compile(output.outputText, filename);
};

const { ThMiniAppPackageError, ThMiniAppPackageStore } = require("../packages/controlled-instance/src/th-mini-apps/package-store.ts");
const { registerThMiniAppRoutes } = require("../packages/controlled-instance/src/web/th-mini-app-routes.ts");

const fixtureRoot = path.join(__dirname, "fixtures/th-mini-app-store");
const cases = JSON.parse(fs.readFileSync(path.join(fixtureRoot, "cases.json"), "utf8"));

function digestOf(bytes) {
  return `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}`;
}

function readFixture(file) {
  return fs.readFileSync(path.join(fixtureRoot, file));
}

function storeFor(testCase, prefix) {
  const limits = testCase?.limits || {};
  return new ThMiniAppPackageStore(
    fs.mkdtempSync(path.join(os.tmpdir(), prefix)),
    Object.keys(limits).length > 0
      ? {
          limits: {
            ...(limits.maxFiles !== undefined ? { maxFiles: limits.maxFiles } : {}),
            ...(limits.maxFileBytes !== undefined ? { maxFileBytes: limits.maxFileBytes } : {}),
            ...(limits.maxTotalBytes !== undefined ? { maxTotalBytes: limits.maxTotalBytes } : {}),
          },
        }
      : undefined,
  );
}

function packageError(code) {
  return (error) => error instanceof ThMiniAppPackageError && error.code === code;
}

test("shared store archive fixtures ingest safely and reject invalid packages consistently", async (t) => {
  for (const testCase of cases.valid) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-ingest-valid-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const store = new ThMiniAppPackageStore(root);
    const bytes = readFixture(testCase.file);
    const result = await store.ingestArchive(Readable.from([bytes]), {
      digest: digestOf(bytes),
      sizeBytes: bytes.length,
    });

    assert.equal(result.manifest.name, testCase.name);
    assert.equal(result.manifest.miniAppId, testCase.miniAppId ?? "store_fixture");
    assert.equal(result.manifest.version, testCase.version ?? "1.2.3");
    assert.equal(result.manifest.frontend.surfaces.includes("tab"), true);
    assert.equal(Boolean(result.backend), testCase.hasBackend);
    assert.equal(store.readManifest(result.manifestDigest).manifest.miniAppId, result.manifest.miniAppId);
    assert.equal(store.readArtifact("frontend", result.frontend.digest, { verify: true }).ref.digest, result.frontend.digest);
    if (result.backend) {
      assert.equal(store.readArtifact("backend", result.backend.digest, { verify: true }).ref.digest, result.backend.digest);
    }
  }

  for (const testCase of cases.errors) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-ingest-invalid-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const store = storeFor(testCase, "task-handoff-th-mini-app-ingest-case-");
    const bytes = readFixture(testCase.file);
    await assert.rejects(
      () => store.ingestArchive(Readable.from([bytes]), {
        digest: digestOf(bytes),
        sizeBytes: bytes.length,
      }),
      packageError(testCase.code),
      testCase.file,
    );
  }

  for (const testCase of cases.mismatches) {
    const store = storeFor(testCase, "task-handoff-th-mini-app-ingest-mismatch-");
    const bytes = readFixture(testCase.file);
    await assert.rejects(
      () => store.ingestArchive(Readable.from([bytes]), {
        digest: testCase.digestOverride ?? digestOf(bytes),
        sizeBytes: bytes.length + testCase.sizeAdjustment,
      }),
      packageError(testCase.code),
      `${testCase.file} mismatch`,
    );
  }
});

test("private store ingest route streams gzip archives and reports package errors", async (t) => {
  const previousMode = process.env.TASK_HANDOFF_CONTROL_MODE;
  const previousToken = process.env.TASK_HANDOFF_REGISTRATION_TOKEN;
  process.env.TASK_HANDOFF_CONTROL_MODE = "controlled";
  process.env.TASK_HANDOFF_REGISTRATION_TOKEN = "test-registration-token";
  t.after(() => {
    if (previousMode === undefined) delete process.env.TASK_HANDOFF_CONTROL_MODE;
    else process.env.TASK_HANDOFF_CONTROL_MODE = previousMode;
    if (previousToken === undefined) delete process.env.TASK_HANDOFF_REGISTRATION_TOKEN;
    else process.env.TASK_HANDOFF_REGISTRATION_TOKEN = previousToken;
  });

  const storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-ingest-route-"));
  const store = new ThMiniAppPackageStore(storeRoot);
  const app = Fastify();
  app.addContentTypeParser("application/gzip", (_request, payload, done) => done(null, payload));
  registerThMiniAppRoutes(app, store, { enabled: true, workspaceRoots: [] });
  t.after(() => {
    fs.rmSync(storeRoot, { recursive: true, force: true });
    return app.close();
  });

  const bytes = readFixture("valid-package.tar.gz");
  const digest = digestOf(bytes);
  const headers = {
    authorization: "Bearer test-registration-token",
    "content-type": "application/gzip",
    "x-th-mini-app-package-digest": digest,
    "x-th-mini-app-package-size": String(bytes.length),
  };

  const denied = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/th-mini-apps/store/ingest",
    headers: { "content-type": "application/gzip" },
    payload: bytes,
  });
  assert.equal(denied.statusCode, 403);

  const missingDigest = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/th-mini-apps/store/ingest",
    headers: { ...headers, "x-th-mini-app-package-digest": "invalid" },
    payload: bytes,
  });
  assert.equal(missingDigest.statusCode, 400);
  assert.equal(missingDigest.json().error.code, "invalid_package");

  const ingested = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/th-mini-apps/store/ingest",
    headers,
    payload: bytes,
  });
  assert.equal(ingested.statusCode, 200, ingested.body);
  assert.equal(ingested.json().data.manifest.miniAppId, "store_fixture");
  assert.equal(ingested.json().data.manifest.version, "1.2.3");
  assert.equal(ingested.json().data.frontend.kind, "frontend");
  assert.equal(ingested.json().data.backend.kind, "backend");

  const oversizedStore = new ThMiniAppPackageStore(
    fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-ingest-too-large-")),
    { limits: { maxTotalBytes: 100 } },
  );
  const oversizedApp = Fastify();
  oversizedApp.addContentTypeParser("application/gzip", (_request, payload, done) => done(null, payload));
  registerThMiniAppRoutes(oversizedApp, oversizedStore, { enabled: true, workspaceRoots: [] });
  t.after(() => oversizedApp.close());
  const tooLarge = await oversizedApp.inject({
    method: "POST",
    url: "/api/internal/node-agent/th-mini-apps/store/ingest",
    headers,
    payload: bytes,
  });
  assert.equal(tooLarge.statusCode, 413, tooLarge.body);
  assert.equal(tooLarge.json().error.code, "package_too_large");
});
