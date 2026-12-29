import assert from "node:assert/strict";
import test from "node:test";
import {
  controlledInstanceThMiniAppCapabilities,
  normalizeControlledInstanceCapabilities,
  supportsControlledInstanceThMiniAppAgentTools,
  supportsControlledInstanceThMiniAppWidgets,
  supportsControlledInstanceThMiniApps,
} from "../src/control-plane.ts";
import {
  TH_MINI_APP_PROTOCOL_VERSION,
  supportedThMiniAppCapabilities,
  unsupportedThMiniAppCapabilities,
} from "../src/th-mini-app-public.ts";
import * as publicThMiniApps from "../src/th-mini-app-public.ts";
import * as internalThMiniApps from "../src/th-mini-app-internal.ts";

test("th-mini-app capability absence or malformed data disables only TH Mini Apps", () => {
  for (const capabilities of [
    { features: { tty: true } },
    { features: { tty: true, thMiniApps: "unsupported" } },
    { features: { tty: true, thMiniApps: { protocolVersion: "not-a-date", renderers: ["web"] } } },
  ]) {
    const normalized = normalizeControlledInstanceCapabilities(capabilities);
    assert.equal(normalized.features.tty, true);
    assert.deepEqual(normalized.features.thMiniApps, unsupportedThMiniAppCapabilities());
    assert.equal(supportsControlledInstanceThMiniApps(capabilities), false);
  }
});

test("th-mini-app capability keeps future renderer names without enabling the web host", () => {
  const nativeOnly = {
    features: { thMiniApps: { protocolVersion: TH_MINI_APP_PROTOCOL_VERSION, renderers: ["native"] } },
  };
  assert.equal(supportsControlledInstanceThMiniApps(nativeOnly), false);
  assert.deepEqual(controlledInstanceThMiniAppCapabilities(nativeOnly).renderers, ["native"]);

  const webAndFuture = {
    features: { thMiniApps: { protocolVersion: TH_MINI_APP_PROTOCOL_VERSION, renderers: ["web", "native"] } },
  };
  assert.equal(supportsControlledInstanceThMiniApps(webAndFuture), true);
  assert.deepEqual(controlledInstanceThMiniAppCapabilities(webAndFuture).renderers, ["web", "native"]);
});

test("th-mini-app capability accepts current bridge grants and unknown additive fields", () => {
  const capabilities = {
    features: {
      tty: true,
      thMiniApps: {
        protocolVersion: TH_MINI_APP_PROTOCOL_VERSION,
        renderers: ["web"],
        engines: [{ engine: "node", available: true, abiVersions: [1], isolation: { available: true, kind: "sandbox" } }],
        bridge: { invoke: true, futureBridge: true },
        future: true,
      },
    },
  };
  assert.equal(supportsControlledInstanceThMiniApps(capabilities), true);
  const thMiniApps = controlledInstanceThMiniAppCapabilities(capabilities);
  assert.equal(thMiniApps.protocolVersion, TH_MINI_APP_PROTOCOL_VERSION);
  assert.deepEqual(thMiniApps.renderers, ["web"]);
  assert.equal(thMiniApps.bridge.invoke, true);
  assert.equal(thMiniApps.bridge.cancel, false);
  assert.equal(thMiniApps.bridge.catalog, false);
  assert.equal((thMiniApps.bridge as Record<string, unknown>).futureBridge, true);
  assert.equal(thMiniApps.engines[0]?.engine, "node");
});

test("th-mini-app capability version mismatch closes the entry without mutating vendor data", () => {
  const capabilities = {
    features: {
      thMiniApps: {
        protocolVersion: "2026-11-25",
        renderers: ["web"],
        bridge: { invoke: true, cancel: true, catalog: true },
      },
    },
  };
  assert.equal(supportsControlledInstanceThMiniApps(capabilities), false);
  assert.equal(controlledInstanceThMiniAppCapabilities(capabilities).bridge.invoke, true);
});

test("supported th-mini-app capability declares the isolated web renderer and method bridge", () => {
  assert.deepEqual(supportedThMiniAppCapabilities(), {
    protocolVersion: TH_MINI_APP_PROTOCOL_VERSION,
    renderers: ["web"],
    engines: [],
    bridge: { invoke: true, cancel: true, catalog: true },
    surfaces: { widget: true },
    agentTools: true,
  });
});

test("Widget and agent-tool capabilities are additive without disabling existing tabs", () => {
  const released = {
    features: {
      thMiniApps: {
        protocolVersion: TH_MINI_APP_PROTOCOL_VERSION,
        renderers: ["web"],
        bridge: { invoke: true, cancel: true, catalog: true },
      },
    },
  };
  assert.equal(supportsControlledInstanceThMiniApps(released), true);
  assert.equal(supportsControlledInstanceThMiniAppWidgets(released), false);
  assert.equal(supportsControlledInstanceThMiniAppAgentTools(released), false);

  const widgetOnly = {
    features: {
      thMiniApps: {
        protocolVersion: TH_MINI_APP_PROTOCOL_VERSION,
        renderers: ["web"],
        surfaces: { widget: true },
      },
    },
  };
  assert.equal(supportsControlledInstanceThMiniApps(widgetOnly), true);
  assert.equal(supportsControlledInstanceThMiniAppWidgets(widgetOnly), true);
  assert.equal(supportsControlledInstanceThMiniAppAgentTools(widgetOnly), false);

  const full = { features: { thMiniApps: supportedThMiniAppCapabilities() } };
  assert.equal(supportsControlledInstanceThMiniAppWidgets(full), true);
  assert.equal(supportsControlledInstanceThMiniAppAgentTools(full), true);
});

test("supported th-mini-app capability publishes only probed engine capabilities", () => {
  const node = {
    engine: "node" as const,
    available: true,
    abiVersions: [1],
    isolation: { available: true, kind: "sandbox-exec" },
  };
  assert.deepEqual(supportedThMiniAppCapabilities({ engines: [node] }).engines, [node]);
});

test("th-mini-app public contract exposes frontend and SDK wire while hiding execution bindings", () => {
  for (const name of [
    "ThMiniAppBridgeBindingSchema",
    "ThMiniAppAppRevisionSchema",
    "ThMiniAppPackageGcInputSchema",
    "ThMiniAppPackageGcResultSchema",
  ]) {
    assert.equal(name in internalThMiniApps, true, `${name} should exist internally`);
    assert.equal(name in publicThMiniApps, false, `${name} must not be public`);
  }
  for (const name of [
    "ThMiniAppRecordSchema",
    "ThMiniAppFrontendDeliverySchema",
    "ThMiniAppSdkRequestSchema",
    "ThMiniAppSdkResponseSchema",
  ]) {
    assert.equal(name in publicThMiniApps, true, `${name} should be public`);
  }
});

test("client App records expose hasBackend but never backend artifact internals", () => {
  const base = {
    id: "th_mini_app_1",
    instanceId: "ins_1",
    name: "Checks",
    revision: 1,
    stateRevision: 1,
    retention: "temporary" as const,
    status: "active" as const,
    frontend: { kind: "frontend" as const, digest: `sha256:${"a".repeat(64)}`, sizeBytes: 10, fileCount: 1 },
    hasBackend: true,
    idleSinceAt: "2026-11-26T00:00:00.000Z",
    createdAt: "2026-11-26T00:00:00.000Z",
    updatedAt: "2026-11-26T00:00:00.000Z",
  };
  assert.equal(publicThMiniApps.ThMiniAppRecordSchema.safeParse(base).success, true);
  assert.equal(publicThMiniApps.ThMiniAppRecordSchema.safeParse({ ...base, hasBackend: undefined }).success, false);
  assert.equal("backend" in publicThMiniApps.ThMiniAppRecordSchema.parse({
    ...base,
    backend: { kind: "backend", digest: `sha256:${"c".repeat(64)}`, sizeBytes: 1, fileCount: 1 },
  }), false);
  assert.equal("instance" in publicThMiniApps.ThMiniAppRecordSchema.parse({ ...base, instance: {} }), false);
});
