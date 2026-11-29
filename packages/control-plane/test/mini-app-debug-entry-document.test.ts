import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { MiniAppBridgeBinding, MiniAppBridgeSession } from "@task-handoff/protocol/mini-app-internal";
import { ControlPlaneService } from "../src/control-plane/application/service.ts";
import { createControlPlaneDatabase } from "../src/control-plane/persistence/database/index.ts";
import { controlPlaneStorePaths } from "../src/control-plane/persistence/paths.ts";
import { SecretEnvelopeService } from "../src/control-plane/persistence/secret-envelope.ts";

const digest = `sha256:${"d".repeat(64)}`;
const manifestDigest = `sha256:${"e".repeat(64)}`;
const actorRef = "actor_mini_app_debug_entry";
const instanceId = "instance_mini_app_debug";
const appId = "mini_app_debug_entry";
const leaseId = "lease_debug_entry";
const bridgeSessionId = "bridge_debug_entry";
const viewId = "view_debug_entry";

function bridgeRecords() {
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const session: MiniAppBridgeSession = {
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
  const binding: MiniAppBridgeBinding = {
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

test("Electron debug transport authorizes a Bridge session for a frontend-only mini app", async () => {
  const previous = process.env.TASK_HANDOFF_MINI_APPS_ENABLED;
  process.env.TASK_HANDOFF_MINI_APPS_ENABLED = "1";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-mini-app-debug-entry-"));
  const paths = controlPlaneStorePaths(root);
  const database = await createControlPlaneDatabase(paths);
  const secrets = new SecretEnvelopeService(paths.databaseEncryptionKeyPath);
  secrets.init();
  const service = new ControlPlaneService(paths, { database, secrets });
  const frontendSessions = (service as unknown as {
    miniAppFrontendRuntimeSessions: Map<string, {
      instanceId: string;
      appId: string;
      leaseId: string;
      revision: number;
      frontendDigest: string;
      entryPath: string;
      hasBackend: boolean;
      entryDocumentAuthorized: boolean;
      bridge?: { session: MiniAppBridgeSession; handshakeNonce: string };
      bridgeTransport: "message-port" | "electron-debug";
      expiresAtMs: number;
    }>;
  }).miniAppFrontendRuntimeSessions;
  const bridgeSessions = (service as unknown as {
    miniAppBridgeSessions: Map<string, {
      instanceId: string;
      session: MiniAppBridgeSession;
      binding: MiniAppBridgeBinding;
      expiresAtMs: number;
    }>;
  }).miniAppBridgeSessions;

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
      entryDocumentAuthorized: false,
      bridgeTransport: "message-port",
      expiresAtMs: Date.now() + 60_000,
    });
    bridgeSessions.set(bridgeSessionId, { instanceId, ...records });

    await assert.rejects(
      () => service.authorizeMiniAppEntryDocument(instanceId, appId, leaseId, actorRef, {
        bridgeSessionId,
        handshakeNonce: "n".repeat(32),
      }),
      (error: unknown) => (error as { code?: string }).code === "MINI_APP_BRIDGE_NOT_SUPPORTED",
    );

    const authorization = await service.authorizeMiniAppEntryDocument(instanceId, appId, leaseId, actorRef, {
      bridgeSessionId,
      handshakeNonce: "n".repeat(32),
      bridgeTransport: "electron-debug",
    });
    assert.equal(authorization.entryDocumentUrl, "/api/mini-app-runtime/runtime_token/index.html");
    assert.equal(frontendSessions.get("runtime_token")?.bridgeTransport, "electron-debug");

    service.miniAppFrontendFile = async () => ({
      bytes: Buffer.from("<!doctype html>"),
      contentType: "text/html",
      digest,
    });
    const entry = await service.miniAppFrontendRuntimeFile("runtime_token", "index.html");
    assert.equal(entry.entryDocument?.bridgeTransport, "electron-debug");
    assert.equal(entry.entryDocument?.handshakeNonce, "n".repeat(32));
  } finally {
    service.dispose();
    await database.close();
    fs.rmSync(root, { recursive: true, force: true });
    if (previous === undefined) delete process.env.TASK_HANDOFF_MINI_APPS_ENABLED;
    else process.env.TASK_HANDOFF_MINI_APPS_ENABLED = previous;
  }
});
