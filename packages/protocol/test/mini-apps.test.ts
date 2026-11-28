import assert from "node:assert/strict";
import test from "node:test";
import {
  controlledInstanceMiniAppCapabilities,
  normalizeControlledInstanceCapabilities,
  supportsControlledInstanceMiniApps,
} from "../src/control-plane.ts";
import {
  MINI_APP_PROTOCOL_VERSION,
  supportedMiniAppCapabilities,
  unsupportedMiniAppCapabilities,
} from "../src/mini-app-public.ts";
import * as publicMiniApps from "../src/mini-app-public.ts";
import * as internalMiniApps from "../src/mini-app-internal.ts";

test("mini-app capability absence or malformed data disables only mini apps", () => {
  for (const capabilities of [
    { features: { tty: true } },
    { features: { tty: true, miniApps: "unsupported" } },
    { features: { tty: true, miniApps: { protocolVersion: "not-a-date", renderers: ["web"] } } },
  ]) {
    const normalized = normalizeControlledInstanceCapabilities(capabilities);
    assert.equal(normalized.features.tty, true);
    assert.deepEqual(normalized.features.miniApps, unsupportedMiniAppCapabilities());
    assert.equal(supportsControlledInstanceMiniApps(capabilities), false);
  }
});

test("mini-app capability keeps future renderer names without enabling the web host", () => {
  const nativeOnly = {
    features: { miniApps: { protocolVersion: MINI_APP_PROTOCOL_VERSION, renderers: ["native"] } },
  };
  assert.equal(supportsControlledInstanceMiniApps(nativeOnly), false);
  assert.deepEqual(controlledInstanceMiniAppCapabilities(nativeOnly).renderers, ["native"]);

  const webAndFuture = {
    features: { miniApps: { protocolVersion: MINI_APP_PROTOCOL_VERSION, renderers: ["web", "native"] } },
  };
  assert.equal(supportsControlledInstanceMiniApps(webAndFuture), true);
  assert.deepEqual(controlledInstanceMiniAppCapabilities(webAndFuture).renderers, ["web", "native"]);
});

test("mini-app capability accepts current bridge grants and unknown additive fields", () => {
  const capabilities = {
    features: {
      tty: true,
      miniApps: {
        protocolVersion: MINI_APP_PROTOCOL_VERSION,
        renderers: ["web"],
        engines: [{ engine: "node", available: true, abiVersions: [1], isolation: { available: true, kind: "sandbox" } }],
        bridge: { invoke: true, futureBridge: true },
        future: true,
      },
    },
  };
  assert.equal(supportsControlledInstanceMiniApps(capabilities), true);
  const miniApps = controlledInstanceMiniAppCapabilities(capabilities);
  assert.equal(miniApps.protocolVersion, MINI_APP_PROTOCOL_VERSION);
  assert.deepEqual(miniApps.renderers, ["web"]);
  assert.equal(miniApps.bridge.invoke, true);
  assert.equal(miniApps.bridge.cancel, false);
  assert.equal(miniApps.bridge.catalog, false);
  assert.equal((miniApps.bridge as Record<string, unknown>).futureBridge, true);
  assert.equal(miniApps.engines[0]?.engine, "node");
});

test("mini-app capability version mismatch closes the entry without mutating vendor data", () => {
  const capabilities = {
    features: {
      miniApps: {
        protocolVersion: "2026-11-25",
        renderers: ["web"],
        bridge: { invoke: true, cancel: true, catalog: true },
      },
    },
  };
  assert.equal(supportsControlledInstanceMiniApps(capabilities), false);
  assert.equal(controlledInstanceMiniAppCapabilities(capabilities).bridge.invoke, true);
});

test("supported mini-app capability declares the isolated web renderer and method bridge", () => {
  assert.deepEqual(supportedMiniAppCapabilities(), {
    protocolVersion: MINI_APP_PROTOCOL_VERSION,
    renderers: ["web"],
    engines: [],
    bridge: { invoke: true, cancel: true, catalog: true },
  });
});

test("supported mini-app capability publishes only probed engine capabilities", () => {
  const node = {
    engine: "node" as const,
    available: true,
    abiVersions: [1],
    isolation: { available: true, kind: "sandbox-exec" },
  };
  assert.deepEqual(supportedMiniAppCapabilities({ engines: [node] }).engines, [node]);
});

test("mini-app public contract exposes frontend and SDK wire while hiding execution bindings", () => {
  for (const name of [
    "MiniAppBridgeBindingSchema",
    "MiniAppAppRevisionSchema",
    "MiniAppPackageGcInputSchema",
    "MiniAppPackageGcResultSchema",
  ]) {
    assert.equal(name in internalMiniApps, true, `${name} should exist internally`);
    assert.equal(name in publicMiniApps, false, `${name} must not be public`);
  }
  for (const name of [
    "MiniAppRecordSchema",
    "MiniAppFrontendDeliverySchema",
    "MiniAppSdkRequestSchema",
    "MiniAppSdkResponseSchema",
  ]) {
    assert.equal(name in publicMiniApps, true, `${name} should be public`);
  }
});

test("client App records expose hasBackend but never backend artifact internals", () => {
  const base = {
    id: "mini_app_1",
    instanceId: "ins_1",
    name: "Checks",
    revision: 1,
    stateRevision: 1,
    status: "active" as const,
    frontend: { kind: "frontend" as const, digest: `sha256:${"a".repeat(64)}`, sizeBytes: 10, fileCount: 1 },
    hasBackend: true,
    idleSinceAt: "2026-11-26T00:00:00.000Z",
    createdAt: "2026-11-26T00:00:00.000Z",
    updatedAt: "2026-11-26T00:00:00.000Z",
  };
  assert.equal(publicMiniApps.MiniAppRecordSchema.safeParse(base).success, true);
  assert.equal(publicMiniApps.MiniAppRecordSchema.safeParse({ ...base, hasBackend: undefined }).success, false);
  assert.equal(publicMiniApps.MiniAppRecordSchema.safeParse({
    ...base,
    backend: { kind: "backend", digest: `sha256:${"c".repeat(64)}`, sizeBytes: 1, fileCount: 1 },
  }).success, false);
  assert.equal(publicMiniApps.MiniAppRecordSchema.safeParse({ ...base, instance: {} }).success, false);
});
