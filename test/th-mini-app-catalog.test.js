const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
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

const {
  TH_MINI_APP_CATALOG_SCHEMA_VERSION,
  TH_MINI_APP_OFFICIAL_CATALOG_SOURCE_ID,
  ThMiniAppCatalogChangedEventSchema,
  ThMiniAppCatalogDocumentSchema,
  ThMiniAppCatalogSnapshotSchema,
  isAllowedThMiniAppStoreUrl,
  resolveThMiniAppCatalogText,
} = require("@task-handoff/protocol/th-mini-app-catalog");
const {
  ThMiniAppStoreInstallCommandSchema: StoreInstallCommandSchema,
  ThMiniAppStoreIngestResultSchema,
} = require("@task-handoff/protocol/th-mini-app-store-internal");
const {
  ThMiniAppManifestSchema,
  compareThMiniAppSemVer,
  parseThMiniAppSemVer,
} = require("@task-handoff/th-mini-app-protocol");
const {
  aggregateThMiniAppCatalog,
  fetchThMiniAppCatalogDocument,
  normalizeThMiniAppCatalogSourceUrl,
  officialThMiniAppCatalogSource,
  parseThMiniAppCatalogDocument,
} = require("../packages/control-plane/src/control-plane/th-mini-app-store/catalog.ts");
const {
  ThMiniAppCatalogService,
} = require("../packages/control-plane/src/control-plane/th-mini-app-store/service.ts");
const { createControlPlaneDatabase } = require("../packages/control-plane/src/control-plane/persistence/database/index.ts");
const { controlPlaneStorePaths } = require("../packages/control-plane/src/control-plane/persistence/paths.ts");

const digestA = `sha256:${"a".repeat(64)}`;
const digestB = `sha256:${"b".repeat(64)}`;
const digestC = `sha256:${"c".repeat(64)}`;

function source(id, kind = "third-party", enabled = true) {
  return {
    id,
    kind,
    url: `https://${id}.example.test/catalog.json`,
    enabled,
    status: "ready",
  };
}

function entry(miniAppId, version, options = {}) {
  return {
    miniAppId,
    version,
    name: options.name || `${miniAppId} ${version}`,
    ...(options.localizedNames ? { localizedNames: options.localizedNames } : {}),
    ...(options.description ? { description: options.description } : {}),
    package: {
      url: options.url || `https://packages.example.test/${miniAppId}/${version}.tar.gz`,
      digest: options.digest || digestA,
      sizeBytes: options.sizeBytes ?? 1024,
    },
  };
}

function document(entries, defaultLanguage = "zh-CN") {
  return {
    schemaVersion: TH_MINI_APP_CATALOG_SCHEMA_VERSION,
    defaultLanguage,
    entries,
  };
}

async function startServer(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

function withOfficialUrl(t, url) {
  const previous = process.env.TASK_HANDOFF_TH_MINI_APP_OFFICIAL_CATALOG_URL;
  process.env.TASK_HANDOFF_TH_MINI_APP_OFFICIAL_CATALOG_URL = url;
  t.after(() => {
    if (previous === undefined) delete process.env.TASK_HANDOFF_TH_MINI_APP_OFFICIAL_CATALOG_URL;
    else process.env.TASK_HANDOFF_TH_MINI_APP_OFFICIAL_CATALOG_URL = previous;
  });
}

test("catalog images stay on their version and never enter install metadata", () => {
  const iconUrl = "https://images.example.test/icon.png";
  const imageUrl = "https://images.example.test/demo.webp";
  const item = entry("mini_store", "1.0.0");
  const parsed = parseThMiniAppCatalogDocument(document([{ ...item, iconUrl, imageUrl }]));
  const aggregate = aggregateThMiniAppCatalog([{ source: source("official"), document: parsed }], "en-US");
  const version = aggregate.candidates[0].versions[0];
  assert.equal(version.iconUrl, iconUrl);
  assert.equal(version.imageUrl, imageUrl);
  assert.equal(version.package, undefined);
  assert.equal(aggregate.resolved.get(item.miniAppId).iconUrl, undefined);
  assert.equal(aggregate.resolved.get(item.miniAppId).imageUrl, undefined);
  for (const field of ["iconUrl", "imageUrl"]) {
    assert.equal(parseThMiniAppCatalogDocument(document([{ ...item, [field]: iconUrl }])).entries[0][field], iconUrl);
    for (const invalid of ["frontend/icon.png", "https://127.0.0.1/image", "data:image/png;base64,AA=="]) {
      assert.throws(() => parseThMiniAppCatalogDocument(document([{ ...item, [field]: invalid }])));
    }
  }
});

test("SemVer 2.0.0 validates canonical identities and orders pre-release versions without build precedence", () => {
  for (const value of ["0.0.0", "1.2.3", "1.2.3-rc.1", "1.2.3-alpha.1+build.5", "9007199254740993.0.0"]) {
    assert.doesNotThrow(() => parseThMiniAppSemVer(value), value);
  }
  for (const value of ["1.2", "01.2.3", "1.02.3", "1.2.3-01", "1.2.3-", "1.2.3+", "v1.2.3", "1.2.3.4"]) {
    assert.throws(() => parseThMiniAppSemVer(value), value);
  }
  const ordered = [
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
  ];
  for (let index = 0; index < ordered.length - 1; index += 1) {
    assert.equal(compareThMiniAppSemVer(ordered[index], ordered[index + 1]), -1, `${ordered[index]} < ${ordered[index + 1]}`);
    assert.equal(compareThMiniAppSemVer(ordered[index + 1], ordered[index]), 1);
  }
  assert.equal(compareThMiniAppSemVer("1.0.0+build.1", "1.0.0+build.2"), 0);
  assert.equal(compareThMiniAppSemVer("1.0.0-alpha+001", "1.0.0-alpha+002"), 0);
  assert.equal(compareThMiniAppSemVer("1.0.0-alpha", "1.0.0-alpha.0"), -1);
  assert.equal(compareThMiniAppSemVer("1.0.0-1", "1.0.0-a"), -1);
  assert.equal(compareThMiniAppSemVer("10.0.0", "9.99.99"), 1);
});

test("catalog document parsing validates whole documents and ignores unknown wire fields", () => {
  const raw = {
    ...document([
      {
        ...entry("mini_store", "1.2.3", {
          localizedNames: { "zh-CN": "商店", "en-US": "Store" },
          description: "Description",
        }),
        futureEntryField: { enabled: true },
      },
    ]),
    futureDocumentField: "ignored",
  };
  const parsed = parseThMiniAppCatalogDocument(raw);
  assert.equal(parsed.entries[0].miniAppId, "mini_store");
  assert.equal("futureDocumentField" in parsed, false);
  assert.equal("futureEntryField" in parsed.entries[0], false);
  assert.equal(resolveThMiniAppCatalogText({ defaultValue: parsed.entries[0].name, localized: parsed.entries[0].localizedNames }, "en_US"), "Store");
  assert.equal(resolveThMiniAppCatalogText({ defaultValue: parsed.entries[0].name, localized: parsed.entries[0].localizedNames }, "ja-JP"), parsed.entries[0].name);

  const invalidCases = [
    { ...document([entry("mini_store", "1.2.3")]), schemaVersion: "2025-01-01" },
    document([entry("mini_store", "1.2.3"), entry("mini_store", "1.2.4")]),
    document([entry("mini_store", "1.2")]),
    document([entry("mini_store", "1.2.3", { digest: `sha256:${"A".repeat(64)}` })]),
    document([entry("mini_store", "1.2.3", { sizeBytes: 0 })]),
    document([entry("mini_store", "1.2.3", { url: "http://packages.example.test/package.tar.gz" })]),
    document([entry("mini_store", "1.2.3", { url: "https://user:pass@packages.example.test/package.tar.gz" })]),
    document([entry("mini_store", "1.2.3", { url: "https://127.0.0.1/package.tar.gz" })]),
    document([entry("mini_store", "1.2.3", { url: "https://[fe80::1]/package.tar.gz" })]),
  ];
  for (const invalid of invalidCases) {
    assert.throws(() => parseThMiniAppCatalogDocument(invalid), /Catalog document is invalid|package URL/);
  }
  assert.doesNotThrow(() => parseThMiniAppCatalogDocument(
    document([entry("mini_store", "1.2.3", { url: "http://127.0.0.1:8080/package.tar.gz" })]),
    { allowLoopbackDev: true },
  ));
  assert.equal(isAllowedThMiniAppStoreUrl("http://localhost:8080/catalog.json", { allowLoopbackDev: true }), true);
  assert.equal(isAllowedThMiniAppStoreUrl("http://localhost:8080/catalog.json", { allowLoopbackDev: false }), false);
  assert.equal(isAllowedThMiniAppStoreUrl("https://[::ffff:10.0.0.1]/catalog.json"), false);
});

test("catalog aggregation selects highest SemVer, merges identical winners, and never resolves conflicts or lower fallbacks", () => {
  const loaded = [
    {
      source: source("source_official", "official"),
      document: document([
        entry("merged_app", "1.2.3", { digest: digestA, sizeBytes: 100 }),
        entry("highest_app", "1.9.0", { digest: digestB }),
        entry("release_app", "1.0.0-rc.1"),
        entry("conflict_app", "2.0.0", { digest: digestA }),
      ], "zh-CN"),
    },
    {
      source: source("source_friend"),
      document: document([
        entry("merged_app", "1.2.3", { digest: digestA, sizeBytes: 100 }),
        entry("highest_app", "1.10.0", { digest: digestC }),
        entry("release_app", "1.0.0"),
        entry("conflict_app", "2.0.0", { digest: digestB }),
        entry("conflict_app", "1.5.0", { digest: digestB }),
        entry("build_conflict", "1.2.3+build.1", { digest: digestA }),
        entry("disabled_app", "1.0.0"),
      ], "en-US"),
    },
    {
      source: source("source_build", "third-party", true),
      document: document([entry("build_conflict", "1.2.3+build.2", { digest: digestA })], "en-US"),
    },
    {
      source: source("source_disabled", "third-party", false),
      document: document([entry("disabled_app", "2.0.0")], "en-US"),
    },
  ];
  const aggregate = aggregateThMiniAppCatalog(loaded, "fr-FR");
  assert.equal(aggregate.defaultLanguage, "zh-CN");
  assert.equal(aggregate.candidates.find((item) => item.miniAppId === "highest_app").selectedVersion, "1.10.0");
  assert.equal(aggregate.resolved.get("highest_app").version, "1.10.0");
  assert.equal(aggregate.resolved.get("highest_app").provenance[0].sourceId, "source_friend");
  assert.equal(aggregate.candidates.find((item) => item.miniAppId === "release_app").selectedVersion, "1.0.0");
  assert.equal(aggregate.candidates.find((item) => item.miniAppId === "merged_app").conflict, undefined);
  assert.deepEqual(aggregate.resolved.get("merged_app").provenance.map((item) => item.sourceId), ["source_official", "source_friend"]);
  const conflict = aggregate.candidates.find((item) => item.miniAppId === "conflict_app");
  assert.equal(conflict.conflict.code, "same_version_mismatch");
  assert.equal(conflict.selectedVersion, undefined);
  assert.equal(aggregate.resolved.has("conflict_app"), false);
  assert.equal(conflict.versions.some((item) => item.version === "1.5.0"), true);
  assert.equal(aggregate.candidates.find((item) => item.miniAppId === "build_conflict").conflict.code, "same_version_mismatch");
  assert.equal(aggregate.candidates.find((item) => item.miniAppId === "disabled_app").selectedVersion, "1.0.0");
  assert.equal(aggregate.resolved.get("disabled_app").version, "1.0.0");

  const emptyOfficial = aggregateThMiniAppCatalog([
    { source: source("source_official", "official"), document: document([], "zh-CN") },
    { source: source("source_friend"), document: document([entry("third_party", "2.0.0")], "en-US") },
  ], "fr-FR");
  assert.equal(emptyOfficial.defaultLanguage, "en-US");
  assert.equal(aggregateThMiniAppCatalog([], "fr-FR").defaultLanguage, "fr-FR");
});

test("catalog fetch adapter blocks private resolution, enforces redirect and size policy, and refreshes without package acquisition", async (t) => {
  const { baseUrl } = await startServer(t, (request, response) => {
    if (request.url === "/catalog.json") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(document([entry("remote_app", "1.0.0")])));
      return;
    }
    if (request.url === "/redirect") {
      response.writeHead(302, { location: "/catalog.json" });
      response.end();
      return;
    }
    if (request.url === "/escape") {
      response.writeHead(302, { location: "http://packages.example.test/catalog.json" });
      response.end();
      return;
    }
    if (request.url === "/large") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end("x".repeat(2048));
      return;
    }
    response.writeHead(500);
    response.end("failure");
  });
  const parsed = await fetchThMiniAppCatalogDocument(`${baseUrl}/redirect`, { allowLoopbackDev: true });
  assert.equal(parsed.entries[0].miniAppId, "remote_app");
  await assert.rejects(
    () => fetchThMiniAppCatalogDocument(`${baseUrl}/escape`, { allowLoopbackDev: true }),
    (error) => error.code === "TH_MINI_APP_CATALOG_SOURCE_INVALID",
  );
  await assert.rejects(
    () => fetchThMiniAppCatalogDocument(`${baseUrl}/large`, { allowLoopbackDev: true, maxBytes: 100 }),
    (error) => error.code === "TH_MINI_APP_CATALOG_SOURCE_INVALID",
  );
  await assert.rejects(
    () => fetchThMiniAppCatalogDocument(`${baseUrl}/catalog.json`, { allowLoopbackDev: false }),
    (error) => error.code === "TH_MINI_APP_CATALOG_SOURCE_INVALID",
  );

  let fetched = false;
  await assert.rejects(
    () => fetchThMiniAppCatalogDocument("https://catalog.example.test/index.json", {
      lookupImpl: async () => [{ address: "10.0.0.8" }],
      fetchImpl: async () => {
        fetched = true;
        return new Response("{}", { status: 200 });
      },
    }),
    (error) => error.code === "TH_MINI_APP_CATALOG_SOURCE_INVALID",
  );
  assert.equal(fetched, false);
  assert.equal(normalizeThMiniAppCatalogSourceUrl("https://Catalog.Example.Test:443/path#fragment"), "https://catalog.example.test/path");
  assert.throws(
    () => normalizeThMiniAppCatalogSourceUrl("http://catalog.example.test/path", { allowLoopbackDev: true }),
    (error) => error.code === "TH_MINI_APP_CATALOG_SOURCE_INVALID",
  );
  assert.throws(
    () => normalizeThMiniAppCatalogSourceUrl("https://user:pass@catalog.example.test/path"),
    (error) => error.code === "TH_MINI_APP_CATALOG_SOURCE_INVALID",
  );
  assert.equal(officialThMiniAppCatalogSource().status, "pending");
  assert.equal(officialThMiniAppCatalogSource().lastSuccessAt, undefined);
});

test("catalog service performs one initial official refresh, persists snapshots, tracks revisions, and protects official source", async (t) => {
  let officialRequests = 0;
  let officialFailure = false;
  let officialVersion = "1.0.0";
  const catalogResponse = () => JSON.stringify(document([entry("official_app", officialVersion)], "zh-CN"));
  const { baseUrl } = await startServer(t, (request, response) => {
    if (request.url === "/official.json") {
      officialRequests += 1;
      if (officialFailure) {
        response.writeHead(503);
        response.end("offline");
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(catalogResponse());
      return;
    }
    response.writeHead(404);
    response.end();
  });
  withOfficialUrl(t, `${baseUrl}/official.json`);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-th-mini-app-catalog-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const database = await createControlPlaneDatabase(controlPlaneStorePaths(root));
  t.after(() => database.close());
  const events = [];
  let now = "2026-12-19T00:00:00.000Z";
  const service = new ThMiniAppCatalogService({
    repository: database.thMiniAppCatalog,
    allowLoopbackDev: true,
    now: () => now,
    onCatalogChanged: (event) => events.push(ThMiniAppCatalogChangedEventSchema.parse(event)),
  });

  const first = await service.snapshot();
  ThMiniAppCatalogSnapshotSchema.parse(first);
  assert.equal(officialRequests, 1);
  assert.equal(first.sources.find((item) => item.id === TH_MINI_APP_OFFICIAL_CATALOG_SOURCE_ID).status, "ready");
  assert.equal(first.candidates.find((item) => item.miniAppId === "official_app").selectedVersion, "1.0.0");
  assert.equal((await service.resolveEntry("official_app")).version, "1.0.0");
  const second = await service.snapshot();
  assert.equal(officialRequests, 1, "a cached official snapshot must not refetch on normal reads");
  assert.equal(second.catalogRevision, first.catalogRevision);

  officialFailure = true;
  now = "2026-12-19T00:01:00.000Z";
  const stale = await service.refreshSource(TH_MINI_APP_OFFICIAL_CATALOG_SOURCE_ID);
  const staleSource = stale.snapshot.sources.find((item) => item.id === TH_MINI_APP_OFFICIAL_CATALOG_SOURCE_ID);
  assert.equal(staleSource.status, "stale");
  assert.match(staleSource.lastError, /503/);
  assert.equal(stale.snapshot.candidates.find((item) => item.miniAppId === "official_app").selectedVersion, "1.0.0");
  assert.ok(stale.snapshot.catalogRevision > first.catalogRevision);

  officialFailure = false;
  officialVersion = "1.1.0";
  now = "2026-12-19T00:02:00.000Z";
  const refreshed = await service.refreshSource(TH_MINI_APP_OFFICIAL_CATALOG_SOURCE_ID);
  assert.equal(refreshed.snapshot.candidates.find((item) => item.miniAppId === "official_app").selectedVersion, "1.1.0");
  assert.ok(refreshed.snapshot.catalogRevision > stale.snapshot.catalogRevision);
  assert.deepEqual(events.map((event) => event.catalogRevision), [...new Set(events.map((event) => event.catalogRevision))].sort((a, b) => a - b));
  assert.equal(events.at(-1).catalogRevision, refreshed.snapshot.catalogRevision);

  await assert.rejects(
    () => service.updateSourceEnabled(TH_MINI_APP_OFFICIAL_CATALOG_SOURCE_ID, false),
    (error) => error.code === "TH_MINI_APP_CATALOG_SOURCE_IMMUTABLE" && error.statusCode === 403,
  );
  await assert.rejects(
    () => service.removeSource(TH_MINI_APP_OFFICIAL_CATALOG_SOURCE_ID),
    (error) => error.code === "TH_MINI_APP_CATALOG_SOURCE_IMMUTABLE" && error.statusCode === 403,
  );
});

test("catalog service manages third-party source lifecycle, stale fallback, duplicate URLs, and explicit refresh", async (t) => {
  let thirdRequests = 0;
  let thirdFailure = false;
  let thirdVersion = "2.0.0";
  const { baseUrl } = await startServer(t, (request, response) => {
    if (request.url === "/third.json") {
      thirdRequests += 1;
      if (thirdFailure) {
        response.writeHead(502);
        response.end("bad gateway");
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(document([entry("third_app", thirdVersion)], "en-US")));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  withOfficialUrl(t, `${baseUrl}/official.json`);
  const official = await startServer(t, (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(document([], "zh-CN")));
  });
  process.env.TASK_HANDOFF_TH_MINI_APP_OFFICIAL_CATALOG_URL = `${official.baseUrl}/official.json`;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-th-mini-app-source-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const database = await createControlPlaneDatabase(controlPlaneStorePaths(root));
  t.after(() => database.close());
  const service = new ThMiniAppCatalogService({ repository: database.thMiniAppCatalog, allowLoopbackDev: true });
  await service.snapshot();

  const added = await service.addSource({ url: `${baseUrl}/third.json#ignored` });
  const sourceId = added.snapshot.sources.find((item) => item.kind === "third-party").id;
  assert.equal(added.snapshot.candidates.find((item) => item.miniAppId === "third_app").selectedVersion, "2.0.0");
  assert.equal(added.snapshot.defaultLanguage, "en-US");
  assert.equal(thirdRequests, 1);
  await assert.rejects(
    () => service.addSource({ url: `${baseUrl}/third.json#duplicate` }),
    (error) => error.code === "TH_MINI_APP_CATALOG_SOURCE_DUPLICATE" && error.statusCode === 409,
  );

  const disabled = await service.updateSourceEnabled(sourceId, false);
  assert.equal(disabled.snapshot.candidates.some((item) => item.miniAppId === "third_app"), false);
  assert.ok(disabled.snapshot.catalogRevision > added.snapshot.catalogRevision);
  assert.equal(thirdRequests, 1);
  await service.updateSourceEnabled(sourceId, true);

  thirdFailure = true;
  const stale = await service.refreshSource(sourceId);
  const staleSource = stale.snapshot.sources.find((item) => item.id === sourceId);
  assert.equal(staleSource.status, "stale");
  assert.match(staleSource.lastError, /502/);
  assert.equal(stale.snapshot.candidates.find((item) => item.miniAppId === "third_app").selectedVersion, "2.0.0");
  const afterStaleRead = await service.snapshot();
  assert.equal(thirdRequests, 2, "stale sources refresh only when the user explicitly requests it");
  assert.equal(afterStaleRead.catalogRevision, stale.snapshot.catalogRevision);

  thirdFailure = false;
  thirdVersion = "2.1.0";
  const recovered = await service.refreshSource(sourceId);
  assert.equal(recovered.snapshot.sources.find((item) => item.id === sourceId).status, "ready");
  assert.equal(recovered.snapshot.candidates.find((item) => item.miniAppId === "third_app").selectedVersion, "2.1.0");
  assert.equal(thirdRequests, 3);

  const removed = await service.removeSource(sourceId);
  assert.equal(removed.snapshot.sources.some((item) => item.id === sourceId), false);
  assert.equal(removed.snapshot.candidates.some((item) => item.miniAppId === "third_app"), false);
  assert.ok(removed.snapshot.catalogRevision > recovered.snapshot.catalogRevision);
});

test("catalog and store wire models ignore unknown fields and preserve legacy manifest compatibility", () => {
  const documentInput = {
    schemaVersion: TH_MINI_APP_CATALOG_SCHEMA_VERSION,
    defaultLanguage: "zh-CN",
    entries: [entry("wire_app", "1.0.0")],
    futureField: { accepted: true },
  };
  assert.equal(ThMiniAppCatalogDocumentSchema.parse(documentInput).entries.length, 1);
  const currentCommand = StoreInstallCommandSchema.parse({
    requestId: "request_one",
    entry: {
      miniAppId: "wire_app",
      version: "1.0.0",
      name: "Wire app",
      package: { url: "https://packages.example.test/wire.tar.gz", digest: digestA, sizeBytes: 10 },
      provenance: [{ sourceId: "source_official", sourceKind: "official", sourceUrl: "https://catalog.example.test/index.json" }],
      futureEntryField: true,
    },
    expectedRevision: 2,
    overwriteLocalChanges: false,
    futureCommandField: "ignored",
  });
  assert.equal(
    StoreInstallCommandSchema.parse(currentCommand).entry.package.digest,
    digestA,
  );
  assert.equal(ThMiniAppStoreIngestResultSchema.safeParse({}).success, false);
  assert.equal(
    ThMiniAppManifestSchema.parse({
      schemaVersion: 1,
      kind: "th-mini-app",
      name: "Legacy app",
      frontend: { entry: "index.html", renderer: "web", surfaces: ["tab"] },
    }).miniAppId,
    undefined,
  );
  assert.equal(
    ThMiniAppManifestSchema.parse({
      schemaVersion: 1,
      kind: "th-mini-app",
      miniAppId: "wire_app",
      version: "1.0.0",
      name: "Store app",
      frontend: { entry: "index.html", renderer: "web", surfaces: ["tab"] },
    }).version,
    "1.0.0",
  );
  assert.equal(ThMiniAppManifestSchema.safeParse({
    schemaVersion: 1,
    kind: "th-mini-app",
    miniAppId: "wire_app",
    version: "1.0",
    name: "Bad store app",
    frontend: { entry: "index.html", renderer: "web", surfaces: ["tab"] },
  }).success, false);
});
