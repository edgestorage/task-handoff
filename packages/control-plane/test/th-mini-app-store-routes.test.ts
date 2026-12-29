import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import Fastify from "fastify";
import {
  TH_MINI_APP_CATALOG_CHANGED_EVENT_TYPE,
  TH_MINI_APP_CATALOG_SCHEMA_VERSION,
  TH_MINI_APP_OFFICIAL_CATALOG_SOURCE_ID,
  type ThMiniAppCatalogChangedEvent,
  type ThMiniAppCatalogDocument,
  type ThMiniAppCatalogSnapshot,
} from "@task-handoff/protocol/th-mini-app-catalog";
import type { ThMiniAppResolvedCatalogEntry } from "@task-handoff/protocol/th-mini-app-store-internal";
import { supportsControlledInstanceThMiniApps } from "@task-handoff/protocol/control-plane";
import { ControlPlaneService } from "../src/control-plane/application/service.ts";
import { sqliteMigrations } from "../src/control-plane/auth/database/migrations.ts";
import { createControlPlaneDatabase } from "../src/control-plane/persistence/database/index.ts";
import { controlPlaneStorePaths } from "../src/control-plane/persistence/paths.ts";
import {
  officialThMiniAppCatalogSource,
} from "../src/control-plane/th-mini-app-store/catalog.ts";
import { ThMiniAppCatalogService } from "../src/control-plane/th-mini-app-store/service.ts";
import { registerThMiniAppRoutes } from "../src/control-plane/http/th-mini-app-routes.ts";
import { cloudEventPermission, routeAuthorization } from "../src/control-plane/http/cloud-relay-authorization.ts";

const digestA = `sha256:${"a".repeat(64)}`;
const digestB = `sha256:${"b".repeat(64)}`;
const digestC = `sha256:${"c".repeat(64)}`;
const timestamp = "2026-12-18T00:00:00.000Z";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function catalogDocument(
  defaultLanguage: string,
  entries: ThMiniAppCatalogDocument["entries"],
): ThMiniAppCatalogDocument {
  return {
    schemaVersion: TH_MINI_APP_CATALOG_SCHEMA_VERSION,
    defaultLanguage,
    entries,
  };
}

function catalogEntry(miniAppId: string, version: string, digest: string, sizeBytes = 1_024) {
  return {
    miniAppId,
    version,
    name: `${miniAppId} ${version}`,
    package: {
      url: `https://packages.example/${miniAppId}-${version}.tar.gz`,
      digest,
      sizeBytes,
    },
  };
}

async function seedReadyOfficial(
  repository: Awaited<ReturnType<typeof createControlPlaneDatabase>>["thMiniAppCatalog"],
  document: ThMiniAppCatalogDocument,
) {
  const source = {
    ...officialThMiniAppCatalogSource(),
    status: "ready" as const,
    lastAttemptAt: timestamp,
    lastSuccessAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await repository.ensureOfficialSource(source);
  await repository.putSourceSnapshot(source.id, document, timestamp);
  return source;
}

for (const baseline of ["v0.0.84", "pre-consolidation"]) {
  test(`TH App catalog upgrade from ${baseline} retains both 0024 migrations and the last good snapshot`, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "th-catalog-upgrade-"));
    const paths = controlPlaneStorePaths(root);
    const released = baseline === "v0.0.84";
    const document = catalogDocument("en", [catalogEntry("sample", "1.0.0", digestA)]);
    try {
      const legacy = new DatabaseSync(paths.databasePath);
      legacy.exec(`CREATE TABLE cp_migration_ledger (
        id TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL, details TEXT NOT NULL
      )`);
      const insert = legacy.prepare("INSERT INTO cp_migration_ledger VALUES (?, ?, ?, '{}')");
      for (const migration of sqliteMigrations) {
        if (migration.id === "0025_th_mini_app_catalog_consolidation") break;
        if (migration.id === (released ? "0024_th_mini_app_catalog" : "0024_notification_preferences")) continue;
        legacy.exec(migration.sql);
        insert.run(migration.id, migration.checksum, timestamp);
      }
      if (!released) {
        legacy.prepare(`INSERT INTO cp_th_mini_app_catalog_sources
          (id, kind, url, enabled, status, last_success_at, created_at, updated_at)
          VALUES ('catalog', 'third-party', 'https://catalog.example/', 1, 'stale', ?, ?, ?)`)
          .run(timestamp, timestamp, timestamp);
        legacy.prepare("INSERT INTO cp_th_mini_app_catalog_snapshots VALUES ('catalog', ?, ?)").run(JSON.stringify(document), timestamp);
        legacy.exec("INSERT INTO cp_th_mini_app_catalog_revisions VALUES ('th-mini-app-catalog', 9)");
      }
      legacy.close();
      const database = await createControlPlaneDatabase(paths);
      try {
        assert.equal(await database.thMiniAppCatalog.getRevision(), released ? 0 : 9);
        assert.deepEqual(await database.thMiniAppCatalog.listSnapshots(), released ? [] : [
          { sourceId: "catalog", document, fetchedAt: timestamp },
        ]);
        if (!released) assert.equal((await database.thMiniAppCatalog.getSource("catalog"))?.status, "stale");
      } finally {
        await database.close();
      }
      const verify = new DatabaseSync(paths.databasePath, { readOnly: true });
      try {
        assert.equal(verify.prepare("SELECT count(*) AS total FROM cp_migration_ledger WHERE id GLOB '0024_*'").get()?.total, 2);
        assert.equal(verify.prepare("SELECT count(*) AS total FROM sqlite_master WHERE type='table' AND name GLOB 'cp_th_mini_app*'").get()?.total, 2);
      } finally {
        verify.close();
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

async function createCatalogFixture(t: test.TestContext, seed = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-th-mini-app-store-"));
  const paths = controlPlaneStorePaths(root);
  const database = await createControlPlaneDatabase(paths);
  const events: ThMiniAppCatalogChangedEvent[] = [];
  const requests: string[] = [];
  const failRefresh = { value: false };
  const service = new ThMiniAppCatalogService({
    repository: database.thMiniAppCatalog,
    allowLoopbackDev: true,
    fetchImpl: (async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      requests.push(url.toString());
      if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
        if (url.pathname === "/catalog.json" && failRefresh.value) {
          return jsonResponse({ error: "offline" }, 503);
        }
        const routes: Record<string, () => Response> = {
          "/catalog.json": () => jsonResponse(catalogDocument("en-US", [
            catalogEntry("store_fixture", "1.2.3", digestA),
          ])),
          "/semver.json": () => jsonResponse(catalogDocument("en-US", [
            catalogEntry("semver_app", "1.2.0", digestA),
          ])),
          "/semver-b.json": () => jsonResponse(catalogDocument("en-US", [
            catalogEntry("semver_app", "1.10.0", digestA),
            catalogEntry("conflict_app", "2.0.0", digestB),
          ])),
          "/conflict.json": () => jsonResponse(catalogDocument("en-US", [
            catalogEntry("conflict_app", "2.0.0", digestC),
          ])),
        };
        const handler = routes[url.pathname];
        return handler ? handler() : jsonResponse({ error: "not found" }, 404);
      }
      return jsonResponse({ error: "not found" }, 404);
    }) as typeof fetch,
    onCatalogChanged: (event) => events.push(event),
  });
  if (seed) await seedReadyOfficial(database.thMiniAppCatalog, catalogDocument("zh-CN", []));
  t.after(async () => {
    await database.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { database, events, failRefresh, requests, service };
}

test("an official catalog 404 cannot fabricate a successful fetch or a cached listing", async (t) => {
  const { database, requests, service } = await createCatalogFixture(t, false);
  const initial = await service.snapshot();
  assert.equal(initial.sources[0].status, "error");
  assert.equal(initial.sources[0].lastSuccessAt, undefined);
  assert.match(initial.sources[0].lastError ?? "", /404/);
  assert.deepEqual(await database.thMiniAppCatalog.listSnapshots(), []);
  await service.snapshot();
  assert.equal(requests.length, 1);
  await service.refreshSource(initial.sources[0].id);
  assert.equal(requests.length, 2);
});

test("catalog service protects the official source, deduplicates normalized URLs, retains stale snapshots, and publishes revision-only events", async (t) => {
  const { database, events, failRefresh, service } = await createCatalogFixture(t);

  const initial = await service.snapshot();
  assert.deepEqual(initial.sources.map((source) => source.kind), ["official"]);

  const added = await service.addSource({ url: "http://127.0.0.1:4100/catalog.json" });
  assert.equal(added.changed, true);
  assert.ok(added.snapshot.catalogRevision > initial.catalogRevision);
  const thirdParty = added.snapshot.sources.find((source) => source.kind === "third-party");
  assert.ok(thirdParty);
  assert.equal(thirdParty.status, "ready");
  assert.deepEqual(added.snapshot.candidates.map((candidate) => candidate.miniAppId), ["store_fixture"]);
  assert.equal(added.snapshot.candidates[0]?.selectedVersion, "1.2.3");

  await assert.rejects(
    () => service.addSource({ url: "http://127.0.0.1:4100/catalog.json#duplicate" }),
    (error: { code?: string; statusCode?: number }) => error.code === "TH_MINI_APP_CATALOG_SOURCE_DUPLICATE" && error.statusCode === 409,
  );
  await assert.rejects(
    () => service.updateSourceEnabled(TH_MINI_APP_OFFICIAL_CATALOG_SOURCE_ID, false),
    (error: { code?: string; statusCode?: number }) => error.code === "TH_MINI_APP_CATALOG_SOURCE_IMMUTABLE" && error.statusCode === 403,
  );
  await assert.rejects(
    () => service.removeSource(TH_MINI_APP_OFFICIAL_CATALOG_SOURCE_ID),
    (error: { code?: string; statusCode?: number }) => error.code === "TH_MINI_APP_CATALOG_SOURCE_IMMUTABLE" && error.statusCode === 403,
  );

  failRefresh.value = true;
  const stale = await service.refreshSource(thirdParty.id);
  failRefresh.value = false;
  assert.equal(stale.changed, true);
  assert.ok(stale.snapshot.catalogRevision > added.snapshot.catalogRevision);
  const staleSource = stale.snapshot.sources.find((source) => source.id === thirdParty.id);
  assert.equal(staleSource?.status, "stale");
  assert.ok(staleSource?.lastError);
  assert.equal(stale.snapshot.candidates[0]?.selectedVersion, "1.2.3");

  const recovered = await service.refreshSource(thirdParty.id);
  assert.equal(recovered.changed, true);
  assert.ok(recovered.snapshot.catalogRevision > stale.snapshot.catalogRevision);
  assert.equal(recovered.snapshot.sources.find((source) => source.id === thirdParty.id)?.status, "ready");

  const disabled = await service.updateSourceEnabled(thirdParty.id, false);
  assert.ok(disabled.snapshot.catalogRevision > recovered.snapshot.catalogRevision);
  assert.equal(disabled.snapshot.sources.find((source) => source.id === thirdParty.id)?.enabled, false);
  assert.equal(disabled.snapshot.candidates.length, 0);
  await assert.rejects(
    () => service.resolveEntry("store_fixture"),
    (error: { code?: string; statusCode?: number }) => error.code === "TH_MINI_APP_STORE_ENTRY_NOT_FOUND" && error.statusCode === 404,
  );

  const removed = await service.removeSource(thirdParty.id);
  assert.ok(removed.snapshot.catalogRevision > disabled.snapshot.catalogRevision);
  assert.equal(removed.snapshot.sources.some((source) => source.id === thirdParty.id), false);
  assert.ok(events.length >= 5);
  for (const event of events) {
    assert.equal(event.type, TH_MINI_APP_CATALOG_CHANGED_EVENT_TYPE);
    assert.deepEqual(Object.keys(event).sort(), ["catalogRevision", "type"]);
  }
  const revisions = events.map((event) => event.catalogRevision);
  assert.deepEqual(revisions, [...new Set(revisions)].sort((left, right) => left - right));
  assert.equal((await database.thMiniAppCatalog.getRevision()), removed.snapshot.catalogRevision);
});

test("catalog service selects the highest SemVer and blocks same-precedence conflicts", async (t) => {
  const { service } = await createCatalogFixture(t);
  const first = await service.addSource({ url: "http://127.0.0.1:4200/semver.json" });
  const second = await service.addSource({ url: "http://127.0.0.1:4200/semver-b.json" });

  const semverCandidate = second.snapshot.candidates.find((candidate) => candidate.miniAppId === "semver_app");
  assert.equal(semverCandidate?.selectedVersion, "1.10.0");
  assert.deepEqual(semverCandidate?.versions.map((version) => version.version), ["1.10.0", "1.2.0"]);
  const resolved = await service.resolveEntry("semver_app");
  assert.equal(resolved.version, "1.10.0");
  assert.equal(resolved.package.digest, digestA);
  assert.equal(resolved.provenance.length, 1);

  const third = await service.addSource({ url: "http://127.0.0.1:4200/conflict.json" });
  const conflictCandidate = third.snapshot.candidates.find((candidate) => candidate.miniAppId === "conflict_app");
  assert.equal(conflictCandidate?.conflict?.code, "same_version_mismatch");
  assert.equal(conflictCandidate?.selectedVersion, undefined);
  await assert.rejects(
    () => service.resolveEntry("conflict_app"),
    (error: { code?: string; statusCode?: number }) => error.code === "TH_MINI_APP_STORE_ENTRY_CONFLICT" && error.statusCode === 409,
  );

  const secondSourceId = second.snapshot.sources.find((source) => source.url.includes("/semver-b.json"))?.id;
  assert.ok(secondSourceId);
  assert.ok(first.snapshot.sources.length < third.snapshot.sources.length);
  const disabled = await service.updateSourceEnabled(secondSourceId, false);
  assert.equal(disabled.snapshot.candidates.find((candidate) => candidate.miniAppId === "semver_app")?.selectedVersion, "1.2.0");
});

function stubSnapshot(catalogRevision: number): ThMiniAppCatalogSnapshot {
  return {
    catalogRevision,
    generatedAt: timestamp,
    defaultLanguage: "zh-CN",
    sources: [],
    candidates: [],
  };
}

test("store HTTP routes dispatch catalog source actions and the single install action", async (t) => {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const record = {
    id: "th_mini_app_one",
    instanceId: "instance_one",
    name: "Store fixture",
    revision: 1,
    stateRevision: 2,
    retention: "saved",
    status: "active",
    frontend: { kind: "frontend", digest: digestA, sizeBytes: 1_024, fileCount: 2 },
    hasBackend: false,
    storeOrigin: { miniAppId: "store_fixture", version: "1.2.3", locallyModified: false },
    idleSinceAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const service = {
    async thMiniAppCatalogSnapshot() {
      calls.push({ method: "snapshot", args: [] });
      return stubSnapshot(7);
    },
    async addThMiniAppCatalogSource(input: unknown) {
      calls.push({ method: "add", args: [input] });
      return { snapshot: stubSnapshot(8), changed: true };
    },
    async updateThMiniAppCatalogSource(id: string, input: unknown) {
      calls.push({ method: "update", args: [id, input] });
      return { snapshot: stubSnapshot(9), changed: true };
    },
    async refreshThMiniAppCatalogSource(id: string) {
      calls.push({ method: "refresh", args: [id] });
      return { snapshot: stubSnapshot(10), changed: true };
    },
    async removeThMiniAppCatalogSource(id: string) {
      calls.push({ method: "remove", args: [id] });
      return { snapshot: stubSnapshot(11), changed: true };
    },
    async installThMiniAppFromStore(instanceId: string, input: unknown) {
      calls.push({ method: "install", args: [instanceId, input] });
      return { app: record, created: true, replayed: false };
    },
  };
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    const record = error as { statusCode?: number; code?: string; message?: string };
    const statusCode = record.statusCode || (error.name === "ZodError" ? 400 : 500);
    return reply.code(statusCode).send({ error: { code: record.code || (statusCode === 400 ? "INVALID_REQUEST" : "ERROR"), message: record.message || "error" } });
  });
  registerThMiniAppRoutes(app, service as never);
  t.after(() => app.close());

  const snapshot = await app.inject({ method: "GET", url: "/api/th-mini-app-catalog" });
  assert.equal(snapshot.statusCode, 200, snapshot.body);
  assert.equal(snapshot.json().data.catalogRevision, 7);

  const added = await app.inject({
    method: "POST",
    url: "/api/th-mini-app-catalog/sources",
    payload: { url: "http://127.0.0.1:4100/catalog.json", futureField: true },
  });
  assert.equal(added.statusCode, 201, added.body);
  assert.equal(added.json().data.snapshot.catalogRevision, 8);

  const updated = await app.inject({
    method: "PATCH",
    url: "/api/th-mini-app-catalog/sources/source_third",
    payload: { enabled: false },
  });
  assert.equal(updated.statusCode, 200, updated.body);
  assert.equal(updated.json().data.snapshot.catalogRevision, 9);

  const refreshed = await app.inject({ method: "POST", url: "/api/th-mini-app-catalog/sources/source_third/refresh" });
  assert.equal(refreshed.statusCode, 200, refreshed.body);
  assert.equal(refreshed.json().data.snapshot.catalogRevision, 10);

  const removed = await app.inject({ method: "DELETE", url: "/api/th-mini-app-catalog/sources/source_third" });
  assert.equal(removed.statusCode, 200, removed.body);
  assert.equal(removed.json().data.snapshot.catalogRevision, 11);

  const installed = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/th-mini-apps/store/install",
    payload: {
      miniAppId: "store_fixture",
      clientRequestId: "install_one",
      expectedRevision: 4,
      overwriteLocalChanges: true,
      packageUrl: "https://evil.example/package.tar.gz",
      futureField: "ignored",
    },
  });
  assert.equal(installed.statusCode, 200, installed.body);
  assert.equal(installed.json().data.app.id, record.id);
  const installCall = calls.find((call) => call.method === "install");
  assert.deepEqual(installCall?.args, ["instance_one", {
    miniAppId: "store_fixture",
    clientRequestId: "install_one",
    expectedRevision: 4,
    overwriteLocalChanges: true,
    packageUrl: "https://evil.example/package.tar.gz",
    futureField: "ignored",
    instanceId: "instance_one",
  }]);

  const invalid = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/th-mini-apps/store/install",
    payload: { clientRequestId: "missing_mini_app_id" },
  });
  assert.equal(invalid.statusCode, 400, invalid.body);

  assert.deepEqual(routeAuthorization("GET", "/api/th-mini-app-catalog"), {
    action: "read",
    resource: { type: "public-directory" },
  });
  assert.deepEqual(routeAuthorization("POST", "/api/th-mini-app-catalog/sources"), {
    action: "manage-settings",
    resource: { type: "control-plane-settings" },
  });
  assert.equal(cloudEventPermission({ type: TH_MINI_APP_CATALOG_CHANGED_EVENT_TYPE }), "public-directory:read");
});

test("store install resolves the catalog entry and sends one private command without package URLs", async () => {
  const service = Object.create(ControlPlaneService.prototype) as unknown as {
    installThMiniAppFromStore: (instanceId: string, input: unknown) => Promise<{ app: { id: string }; created: boolean }>;
    [key: string]: unknown;
  };
  service.requireThMiniAppsEnabled = () => undefined;
  const instance = {
    id: "instance_one",
    nodeId: "node_one",
    capabilities: {
      features: {
        thMiniApps: {
          protocolVersion: "2026-11-28",
          renderers: ["web"],
        },
      },
    },
  };
  const node = {
    id: "node_one",
    capabilities: {
      agent: {
        capabilities: {
          thMiniAppStore: { install: true, packageDownload: true, storeOrigin: true },
        },
      },
    },
  };
  const resolvedEntry: ThMiniAppResolvedCatalogEntry = {
    miniAppId: "store_fixture",
    version: "1.2.3",
    name: "Store fixture",
    package: {
      url: "https://packages.example/store_fixture-1.2.3.tar.gz",
      digest: digestA,
      sizeBytes: 1_024,
    },
    provenance: [{
      sourceId: "source_official",
      sourceKind: "official",
      sourceUrl: "https://images.thandoff.com/th-mini-apps/v1/catalog.json",
    }],
  };
  const resolvedCalls: string[] = [];
  const privateRequests: Array<{ instanceId: string; suffix: string; init?: RequestInit }> = [];
  service.requireControlledInstance = async () => instance;
  service.requireNode = () => node;
  service.thMiniAppStoreCatalog = {
    resolveEntry: async (miniAppId: string) => {
      resolvedCalls.push(miniAppId);
      return resolvedEntry;
    },
  };
  service.thMiniAppRequest = async (instanceId: string, suffix: string, init?: RequestInit) => {
    privateRequests.push({ instanceId, suffix, init });
    return {
      app: {
        id: "th_mini_app_one",
        instanceId: "instance_one",
        name: "Store fixture",
        revision: 1,
        stateRevision: 2,
        retention: "saved",
        status: "active",
        frontend: { kind: "frontend", digest: digestA, sizeBytes: 1_024, fileCount: 2 },
        hasBackend: false,
        storeOrigin: { miniAppId: "store_fixture", version: "1.2.3", locallyModified: false },
        idleSinceAt: timestamp,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      created: true,
      replayed: false,
    };
  };

  const result = await service.installThMiniAppFromStore("instance_one", {
    instanceId: "instance_one",
    miniAppId: "store_fixture",
    clientRequestId: "install_one",
    expectedRevision: 4,
    overwriteLocalChanges: true,
    packageUrl: "https://evil.example/package.tar.gz",
  } as never);
  assert.equal(result.app.id, "th_mini_app_one");
  assert.equal(result.created, true);
  assert.deepEqual(resolvedCalls, ["store_fixture"]);
  assert.equal(privateRequests.length, 1);
  assert.equal(privateRequests[0]?.instanceId, "instance_one");
  assert.equal(privateRequests[0]?.suffix, "/store/install");
  assert.equal(privateRequests[0]?.init?.method, "POST");
  const command = JSON.parse(String(privateRequests[0]?.init?.body));
  assert.equal(command.requestId, "install_one");
  assert.equal(command.entry.package.url, resolvedEntry.package.url);
  assert.equal(command.expectedRevision, 4);
  assert.equal(command.overwriteLocalChanges, true);
  assert.equal("packageUrl" in command, false);
  assert.equal("package" in command, false);

  service.requireNode = () => ({ id: "node_one", capabilities: { agent: { capabilities: {} } } });
  await assert.rejects(
    () => service.installThMiniAppFromStore("instance_one", {
      instanceId: "instance_one",
      miniAppId: "store_fixture",
      clientRequestId: "install_two",
    }),
    (error: { code?: string; statusCode?: number }) => error.code === "TH_MINI_APP_STORE_CAPABILITY_UNAVAILABLE" && error.statusCode === 409,
  );
  assert.equal(privateRequests.length, 1);
  assert.equal(supportsControlledInstanceThMiniApps(instance.capabilities), true);

  service.requireNode = () => node;
  service.requireControlledInstance = async () => ({ id: "instance_one", nodeId: "node_one", capabilities: {} });
  await assert.rejects(
    () => service.installThMiniAppFromStore("instance_one", {
      instanceId: "instance_one",
      miniAppId: "store_fixture",
      clientRequestId: "install_three",
    }),
    (error: { code?: string; statusCode?: number }) => error.code === "TH_MINI_APP_STORE_CAPABILITY_UNAVAILABLE" && error.statusCode === 409,
  );
});
