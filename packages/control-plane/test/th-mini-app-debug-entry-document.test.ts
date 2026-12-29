import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ThMiniAppBridgeBinding, ThMiniAppBridgeSession } from "@task-handoff/protocol/th-mini-app-internal";
import { ControlPlaneService } from "../src/control-plane/application/service.ts";
import { createControlPlaneDatabase } from "../src/control-plane/persistence/database/index.ts";
import { controlPlaneStorePaths } from "../src/control-plane/persistence/paths.ts";
import { SecretEnvelopeService } from "../src/control-plane/persistence/secret-envelope.ts";

const digest = `sha256:${"d".repeat(64)}`;
const manifestDigest = `sha256:${"e".repeat(64)}`;
const actorRef = "actor_th_mini_app_debug_entry";
const instanceId = "instance_th_mini_app_debug";
const appId = "th_mini_app_debug_entry";
const leaseId = "lease_debug_entry";
const bridgeSessionId = "bridge_debug_entry";
const viewId = "view_debug_entry";

function bridgeRecords() {
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const session: ThMiniAppBridgeSession = {
    id: bridgeSessionId,
    instanceId,
    appId,
    viewId,
    revision: 1,
    frontendDigest: digest,
    bridge: { invoke: true, cancel: true, catalog: true },
    backend: { available: false, methods: [], capabilities: [] },
    expiresAt,
  };
  const binding: ThMiniAppBridgeBinding = {
    sessionId: bridgeSessionId,
    actorRef,
    appId,
    viewId,
    revision: 1,
    manifestDigest,
    frontendDigest: digest,
  };
  return { session, binding, expiresAtMs: Date.parse(expiresAt) };
}

test("Electron debug transport authorizes a Bridge session for a frontend-only TH App", async () => {
  const previous = process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED;
  process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED = "1";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-th-mini-app-debug-entry-"));
  const paths = controlPlaneStorePaths(root);
  const database = await createControlPlaneDatabase(paths);
  const secrets = new SecretEnvelopeService(paths.databaseEncryptionKeyPath);
  secrets.init();
  const service = new ControlPlaneService(paths, { database, secrets });
  const frontendSessions = (service as unknown as {
    thMiniAppFrontendRuntimeSessions: Map<string, {
      instanceId: string;
      appId: string;
      leaseId: string;
      revision: number;
      frontendDigest: string;
      entryPath: string;
      hasBackend: boolean;
      entryDocumentAuthorized: boolean;
      bridge?: { session: ThMiniAppBridgeSession; handshakeNonce: string };
      bridgeTransport: "message-port" | "electron-debug";
      expiresAtMs: number;
    }>;
  }).thMiniAppFrontendRuntimeSessions;
  const bridgeSessions = (service as unknown as {
    thMiniAppBridgeSessions: Map<string, {
      instanceId: string;
      session: ThMiniAppBridgeSession;
      binding: ThMiniAppBridgeBinding;
      expiresAtMs: number;
    }>;
  }).thMiniAppBridgeSessions;

  try {
    const records = bridgeRecords();
    frontendSessions.set("runtime_token", {
      instanceId,
      appId,
      leaseId,
      revision: 1,
      frontendDigest: digest,
      entryPath: "index.html",
      hasBackend: false,
      appName: "Panel",
      entryDocumentAuthorized: false,
      bridgeTransport: "message-port",
      expiresAtMs: Date.now() + 60_000,
    });
    bridgeSessions.set(bridgeSessionId, { instanceId, ...records });

    await service.authorizeThMiniAppEntryDocument(instanceId, appId, leaseId, actorRef, {
      bridgeSessionId,
      handshakeNonce: "n".repeat(32),
    });
    assert.equal(frontendSessions.get("runtime_token")?.bridgeTransport, "message-port");

    const authorization = await service.authorizeThMiniAppEntryDocument(instanceId, appId, leaseId, actorRef, {
      bridgeSessionId,
      handshakeNonce: "n".repeat(32),
      bridgeTransport: "electron-debug",
    });
    assert.equal(authorization.entryDocumentUrl, "/api/th-mini-app-runtime/runtime_token/index.html");
    assert.equal(frontendSessions.get("runtime_token")?.bridgeTransport, "electron-debug");

    service.thMiniAppFrontendFile = async () => ({
      bytes: Buffer.from("<!doctype html>"),
      contentType: "text/html",
      digest,
    });
    const entry = await service.thMiniAppFrontendRuntimeFile("runtime_token", "index.html");
    assert.equal(entry.entryDocument?.bridgeTransport, "electron-debug");
    assert.deepEqual(entry.entryDocument?.app, { id: appId, name: "Panel", revision: 1 });
    assert.equal(entry.entryDocument?.handshakeNonce, "n".repeat(32));
  } finally {
    service.dispose();
    await database.close();
    fs.rmSync(root, { recursive: true, force: true });
    if (previous === undefined) delete process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED;
    else process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED = previous;
  }
});
