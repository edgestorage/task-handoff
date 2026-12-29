import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ThMiniAppStoreInstallCommandSchema } from "@task-handoff/protocol/th-mini-app-store-internal";
import { projectThMiniAppRecord } from "../src/th-mini-apps/project.ts";
import { ThMiniAppService } from "../src/th-mini-apps/service.ts";
import { downloadThMiniAppStorePackage } from "../src/th-mini-apps/store-download.ts";
import { thMiniAppStoreRequestFingerprint } from "../src/th-mini-apps/store.ts";
import { createStoryDatabaseFixture } from "./story-database-fixture.ts";

const require = createRequire(import.meta.url);
const { createThMiniAppStoreIngestApp } = require("../../../test/fixtures/th-mini-app-instance-app.cjs") as {
  createThMiniAppStoreIngestApp(options: { packageRoot: string }): Promise<{
    app: import("fastify").FastifyInstance;
    store: import("../../controlled-instance/src/th-mini-apps/package-store.ts").ThMiniAppPackageStore;
  }>;
};

const timestamp = "2026-12-19T00:00:00.000Z";
const fixtureRoot = path.resolve(import.meta.dirname, "../../../test/fixtures/th-mini-app-store");
const registrationToken = "th-mini-app-store-test-token";
const instanceId = "ins_0000000000001";

function sha256(bytes: Buffer) {
  return `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}`;
}

function catalogEntry(url: string, bytes: Buffer, overrides: Partial<{
  miniAppId: string;
  version: string;
  digest: string;
  sizeBytes: number;
}> = {}) {
  return {
    miniAppId: overrides.miniAppId ?? "store_fixture",
    version: overrides.version ?? "1.2.3",
    name: "Store fixture",
    package: {
      url,
      digest: overrides.digest ?? sha256(bytes),
      sizeBytes: overrides.sizeBytes ?? bytes.length,
    },
    provenance: [{
      sourceId: "source_official",
      sourceKind: "official" as const,
      sourceUrl: "https://catalog.example.test/index.json",
    }],
  };
}

function installCommand(entry: ReturnType<typeof catalogEntry>, overrides: Partial<{
  requestId: string;
  expectedRevision?: number;
  overwriteLocalChanges: boolean;
}> = {}) {
  return ThMiniAppStoreInstallCommandSchema.parse({
    requestId: overrides.requestId ?? "request_one",
    entry,
    ...(overrides.expectedRevision === undefined ? {} : { expectedRevision: overrides.expectedRevision }),
    overwriteLocalChanges: overrides.overwriteLocalChanges ?? false,
  });
}

async function listen(t: { after: (callback: () => unknown) => void }, server: http.Server) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

function seedInstance(client: import("node:sqlite").DatabaseSync) {
  client.prepare(`INSERT INTO na_node_identity (singleton_key, node_id, created_at, updated_at)
    VALUES (1, 'node_test', ?, ?) ON CONFLICT(singleton_key) DO NOTHING`).run(timestamp, timestamp);
  client.prepare(`INSERT INTO na_runtimes
    (id, node_id, name, type, status, access_strategy, capabilities_json, labels_json, created_at, updated_at)
    VALUES ('runtime_docker', 'node_test', 'Docker', 'docker', 'online', 'direct', '{}', '{}', ?, ?)`)
    .run(timestamp, timestamp);
  client.prepare(`INSERT INTO na_instances
    (id, node_id, runtime_id, source_local_folder_id, name, status, state_revision, process_incarnation_id,
     registration_credential, desired_json, created_at, updated_at)
    VALUES (?, 'node_test', 'runtime_docker', NULL, 'Instance', 'running', 1, NULL, ?, '{}', ?, ?)`)
    .run(instanceId, registrationToken, timestamp, timestamp);
}

function artifact(digit: string, kind: "frontend" | "backend" = "frontend") {
  return { kind, digest: `sha256:${digit.repeat(64)}`, sizeBytes: kind === "frontend" ? 100 : 40, fileCount: kind === "frontend" ? 2 : 1 };
}

test("Node Agent store downloader validates URL policy, redirects, size, digest, and private DNS", async (t) => {
  const bytes = fs.readFileSync(path.join(fixtureRoot, "valid-package.tar.gz"));
  const server = http.createServer((request, response) => {
    if (request.url === "/package.tar.gz") {
      response.writeHead(200, { "content-type": "application/gzip", "content-length": String(bytes.length) });
      response.end(bytes);
      return;
    }
    if (request.url === "/redirect") {
      response.writeHead(302, { location: "/package.tar.gz" });
      response.end();
      return;
    }
    if (request.url === "/escape") {
      response.writeHead(302, { location: "http://packages.example.test/package.tar.gz" });
      response.end();
      return;
    }
    if (request.url === "/short") {
      response.writeHead(200, { "content-type": "application/gzip", "content-length": String(bytes.length - 1) });
      response.end(bytes.subarray(0, bytes.length - 1));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  const baseUrl = await listen(t, server);

  const downloaded = await downloadThMiniAppStorePackage(catalogEntry(`${baseUrl}/redirect`, bytes), { allowLoopbackDev: true });
  try {
    assert.equal(downloaded.sizeBytes, bytes.length);
    assert.equal(downloaded.digest, sha256(bytes));
    assert.equal(fs.existsSync(downloaded.archivePath), true);
    assert.deepEqual(fs.readFileSync(downloaded.archivePath), bytes);
  } finally {
    const archivePath = downloaded.archivePath;
    downloaded.cleanup();
    assert.equal(fs.existsSync(archivePath), false);
  }

  await assert.rejects(
    () => downloadThMiniAppStorePackage(catalogEntry(`${baseUrl}/package.tar.gz`, bytes, { digest: `sha256:${"0".repeat(64)}` }), { allowLoopbackDev: true }),
    (error: any) => error.code === "TH_MINI_APP_STORE_DOWNLOAD_DIGEST_MISMATCH",
  );
  await assert.rejects(
    () => downloadThMiniAppStorePackage(catalogEntry(`${baseUrl}/short`, bytes, { sizeBytes: bytes.length }), { allowLoopbackDev: true }),
    (error: any) => error.code === "TH_MINI_APP_STORE_DOWNLOAD_SIZE_MISMATCH",
  );
  await assert.rejects(
    () => downloadThMiniAppStorePackage(catalogEntry(`${baseUrl}/escape`, bytes), { allowLoopbackDev: true }),
    (error: any) => error.code === "TH_MINI_APP_STORE_DOWNLOAD_FAILED",
  );
  await assert.rejects(
    () => downloadThMiniAppStorePackage(catalogEntry("https://packages.example.test/package.tar.gz", bytes), {
      lookupImpl: async () => [{ address: "10.0.0.8", family: 4 }],
    }),
    (error: any) => error.code === "TH_MINI_APP_STORE_DOWNLOAD_FAILED",
  );
  await assert.rejects(
    () => downloadThMiniAppStorePackage(catalogEntry("http://packages.example.test/package.tar.gz", bytes), { allowLoopbackDev: true }),
    (error: any) => error.code === "TH_MINI_APP_STORE_DOWNLOAD_FAILED",
  );
});

test("project and tab availability follow the current revision in snapshots and events", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-mini-actions-");
  try {
    seedInstance(fixture.database.client);
    const repository = fixture.repository.thMiniApps;
    const widget = await repository.create({
      instanceId, name: "Widget Demo", retention: "saved", manifestDigest: `sha256:${"7".repeat(64)}`,
      frontend: artifact("1"), metadata: { surfaces: ["widget"], agentTools: [] },
    });
    const app = projectThMiniAppRecord((await repository.snapshot(instanceId)).apps[0]);
    assert.equal(app.supportsTab, false);
    assert.equal(app.hasProject, false);
    assert.equal((await repository.eventsAfter(instanceId, 0)).events[0].app?.supportsTab, false);
    await repository.commitRevision(instanceId, widget.id, 1, {
      name: widget.name, manifestDigest: `sha256:${"8".repeat(64)}`, frontend: artifact("2"),
      metadata: { surfaces: ["tab", "widget"], agentTools: [] }, projectDigest: `sha256:${"9".repeat(64)}`,
    });
    const updated = projectThMiniAppRecord((await repository.eventsAfter(instanceId, 1)).events[0].app!);
    assert.equal(updated.supportsTab, true);
    assert.equal(updated.hasProject, true);
    assert.equal("projectDigest" in updated, false);
    fixture.database.client.prepare("UPDATE na_th_mini_app_events SET payload_json = json_remove(payload_json, '$.app.hasProject') WHERE app_id = ?").run(widget.id);
    assert.equal((await repository.eventsAfter(instanceId, 0)).resetRequired, true);
  } finally {
    await fixture.close();
  }
});

test("Node Agent store repository separates local app identity, enforces revisions, and protects local edits", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-th-mini-app-store-repo-");
  try {
    seedInstance(fixture.database.client);
    const repository = fixture.repository.thMiniApps;
    const local = await repository.create({
      instanceId,
      name: "Local app",
      manifestDigest: `sha256:${"7".repeat(64)}`,
      frontend: artifact("1"),
    });

    const entry = catalogEntry("https://packages.example.test/store.tar.gz", Buffer.alloc(10));
    const command = installCommand(entry, { requestId: "install_one" });
    const fingerprint = thMiniAppStoreRequestFingerprint(command);
    const precondition = {
      requestId: command.requestId,
      requestFingerprint: fingerprint,
      miniAppId: command.entry.miniAppId,
      version: command.entry.version,
      packageDigest: command.entry.package.digest,
      overwriteLocalChanges: false,
    };
    assert.equal((await repository.storeInstallOperation(instanceId, precondition)).operation, "install");

    const installed = await repository.commitStoreInstall(instanceId, {
      ...precondition,
      manifestDigest: `sha256:${"8".repeat(64)}`,
      name: command.entry.name,
      frontend: artifact("2"),
      backend: artifact("3", "backend"),
    });
    assert.equal(installed.created, true);
    assert.equal(installed.record.retention, "saved");
    await assert.rejects(repository.lifecycle(instanceId, installed.record.id, { action: "unsave", expectedRevision: 1 }), { code: "TH_MINI_APP_STORE_INSTALLED" });
    const fork = await repository.lifecycle(instanceId, installed.record.id, { action: "fork", expectedRevision: 1 });
    assert.equal(fork.retention, "saved");
    assert.equal(fork.storeOrigin, undefined);
    assert.equal(fork.storyId, undefined);
    assert.notEqual(installed.record.id, local.id);
    assert.equal(installed.record.revision, 1);
    assert.equal(installed.record.storeOrigin?.miniAppId, "store_fixture");
    assert.deepEqual(projectThMiniAppRecord(installed.record).storeOrigin, {
      miniAppId: "store_fixture",
      version: "1.2.3",
      locallyModified: false,
    });
    assert.ok(await repository.get(instanceId, local.id));

    const replay = await repository.commitStoreInstall(instanceId, {
      ...precondition,
      manifestDigest: `sha256:${"8".repeat(64)}`,
      name: command.entry.name,
      frontend: artifact("2"),
      backend: artifact("3", "backend"),
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.record.id, installed.record.id);
    await assert.rejects(
      () => repository.storeInstallOperation(instanceId, {
        ...precondition,
        requestId: "install_one",
        requestFingerprint: "e".repeat(64),
        packageDigest: `sha256:${"9".repeat(64)}`,
      }),
      (error: any) => error.code === "TH_MINI_APP_STORE_OPERATION_CONFLICT",
    );

    const samePrecedenceConflict = await repository.storeInstallOperation(instanceId, {
      ...precondition,
      requestId: "build_conflict",
      version: "1.2.3+build.2",
      expectedRevision: 1,
    }).catch((error) => error);
    assert.equal(samePrecedenceConflict.code, "TH_MINI_APP_STORE_VERSION_CONFLICT");

    const downgrade = await repository.storeInstallOperation(instanceId, {
      ...precondition,
      requestId: "semver_downgrade",
      version: "1.2.2+build.9",
      expectedRevision: 1,
    }).catch((error) => error);
    assert.equal(downgrade.code, "TH_MINI_APP_STORE_DOWNGRADE");

    const stale = await repository.storeInstallOperation(instanceId, {
      ...precondition,
      requestId: "stale_revision",
      version: "1.3.0",
      packageDigest: `sha256:${"a".repeat(64)}`,
      expectedRevision: 99,
    }).catch((error) => error);
    assert.equal(stale.code, "TH_MINI_APP_REVISION_CONFLICT");

    const modified = await repository.commitRevision(instanceId, installed.record.id, 1, {
      manifestDigest: `sha256:${"b".repeat(64)}`,
      name: "Locally edited",
      frontend: artifact("4"),
    });
    assert.equal(modified.revision, 2);
    assert.equal(projectThMiniAppRecord(modified).storeOrigin?.locallyModified, true);

    const updateInput = {
      ...precondition,
      requestId: "update_local",
      version: "1.3.0",
      packageDigest: `sha256:${"c".repeat(64)}`,
      expectedRevision: 2,
      overwriteLocalChanges: false,
    };
    const blocked = await repository.storeInstallOperation(instanceId, updateInput).catch((error) => error);
    assert.equal(blocked.code, "TH_MINI_APP_STORE_LOCAL_MODIFICATIONS");
    assert.equal((await repository.storeInstallOperation(instanceId, { ...updateInput, overwriteLocalChanges: true })).operation, "update");

    const updated = await repository.commitStoreInstall(instanceId, {
      ...updateInput,
      overwriteLocalChanges: true,
      manifestDigest: `sha256:${"d".repeat(64)}`,
      name: "Store fixture",
      frontend: artifact("5"),
    });
    assert.equal(updated.record.id, installed.record.id);
    assert.equal(updated.record.revision, 3);
    assert.equal(updated.record.storeOrigin?.version, "1.3.0");
    assert.equal(projectThMiniAppRecord(updated.record).storeOrigin?.locallyModified, false);

    const noopInput = {
      ...updateInput,
      expectedRevision: 3,
      requestId: "noop_one",
      packageDigest: updated.record.storeOrigin!.packageDigest,
    };
    assert.equal((await repository.storeInstallOperation(instanceId, noopInput)).operation, "noop");
    const noop = await repository.storeInstallNoop(instanceId, noopInput);
    assert.equal(noop.changed, false);
    assert.equal(noop.replayed, false);
    assert.equal((await repository.storeInstallNoop(instanceId, noopInput)).replayed, true);

    await repository.archive(instanceId, installed.record.id);
    const archived = await repository.storeInstallOperation(instanceId, {
      ...updateInput,
      requestId: "archived_update",
      packageDigest: updated.record.storeOrigin!.packageDigest,
      expectedRevision: 3,
    }).catch((error) => error);
    assert.equal(archived.code, "TH_MINI_APP_ARCHIVED");

    await repository.delete(instanceId, installed.record.id);
    assert.deepEqual(await repository.storeOriginState(instanceId, "store_fixture"), {});
    const reinstallInput = {
      ...precondition,
      requestId: "reinstall_after_delete",
    };
    assert.equal((await repository.storeInstallOperation(instanceId, reinstallInput)).operation, "install");
    const reinstalled = await repository.commitStoreInstall(instanceId, {
      ...reinstallInput,
      manifestDigest: `sha256:${"f".repeat(64)}`,
      name: command.entry.name,
      frontend: artifact("6"),
    });
    assert.equal(reinstalled.created, true);
    assert.notEqual(reinstalled.record.id, installed.record.id);
    assert.equal(reinstalled.record.storeOrigin?.miniAppId, "store_fixture");
    assert.equal(reinstalled.record.storeOrigin?.version, "1.2.3");
  } finally {
    await fixture.close();
  }
});

test("Node Agent store service streams the downloaded archive through Controlled Instance ingest", async (t) => {
  const previousMode = process.env.TASK_HANDOFF_CONTROL_MODE;
  const previousToken = process.env.TASK_HANDOFF_REGISTRATION_TOKEN;
  process.env.TASK_HANDOFF_CONTROL_MODE = "controlled";
  process.env.TASK_HANDOFF_REGISTRATION_TOKEN = registrationToken;
  t.after(() => {
    if (previousMode === undefined) delete process.env.TASK_HANDOFF_CONTROL_MODE;
    else process.env.TASK_HANDOFF_CONTROL_MODE = previousMode;
    if (previousToken === undefined) delete process.env.TASK_HANDOFF_REGISTRATION_TOKEN;
    else process.env.TASK_HANDOFF_REGISTRATION_TOKEN = previousToken;
  });

  const fixture = await createStoryDatabaseFixture("task-handoff-th-mini-app-store-service-");
  t.after(() => fixture.close());
  seedInstance(fixture.database.client);
  const packageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-store-ingest-controlled-"));
  t.after(() => fs.rmSync(packageRoot, { recursive: true, force: true }));
  const { app: controlledApp, store: controlledStore } = await createThMiniAppStoreIngestApp({ packageRoot });
  const address = await controlledApp.listen({ host: "127.0.0.1", port: 0 });
  t.after(() => controlledApp.close());

  const archiveBytes = fs.readFileSync(path.join(fixtureRoot, "valid-package.tar.gz"));
  const archivePath = path.join(packageRoot, "downloaded-package.tar.gz");
  fs.writeFileSync(archivePath, archiveBytes);
  let downloads = 0;
  const instance = {
    id: instanceId,
    nodeId: "node_test",
    registrationToken,
  };
  const service = new ThMiniAppService({
    state: {
      requireInstance: (id: string) => {
        assert.equal(id, instanceId);
        return instance;
      },
    } as never,
    repository: fixture.repository.thMiniApps,
    fetchImpl: fetch,
    resolveInstanceWeb: async () => address,
    publish: () => undefined,
    downloadStorePackage: async () => {
      downloads += 1;
      return {
        archivePath,
        sizeBytes: archiveBytes.length,
        digest: sha256(archiveBytes),
        cleanup: () => undefined,
      };
    },
  });

  const entry = catalogEntry("https://packages.example.test/store.tar.gz", archiveBytes);
  const command = installCommand(entry, { requestId: "stream_install_one" });
  const created = await service.installFromStore(instanceId, command);
  assert.equal(created.created, true);
  assert.equal(created.replayed, false);
  assert.equal(created.record.storeOrigin?.version, "1.2.3");
  assert.equal(Boolean(created.record.backend), true);
  assert.equal(downloads, 1);
  assert.ok(controlledStore.readManifest(created.record.manifestDigest));
  assert.equal(controlledStore.readArtifact("frontend", created.record.frontend.digest, { verify: true }).ref.digest, created.record.frontend.digest);

  const replay = await service.installFromStore(instanceId, command);
  assert.equal(replay.replayed, true);
  assert.equal(downloads, 1);

  const noop = await service.installFromStore(instanceId, installCommand(entry, {
    requestId: "stream_install_noop",
    expectedRevision: 1,
  }));
  assert.equal(noop.changed, false);
  assert.equal(noop.replayed, false);
  assert.equal(downloads, 1);

  await assert.rejects(
    () => service.installFromStore(instanceId, installCommand(catalogEntry(
      "https://packages.example.test/wrong.tar.gz",
      archiveBytes,
      { miniAppId: "wrong_app", version: "9.0.0" },
    ), { requestId: "stream_install_mismatch" })),
    (error: any) => error.code === "TH_MINI_APP_STORE_MANIFEST_MISMATCH",
  );
  assert.equal(downloads, 2);
  assert.equal((await fixture.repository.thMiniApps.list(instanceId)).length, 1);
});
