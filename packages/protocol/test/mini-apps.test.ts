import assert from "node:assert/strict";
import test from "node:test";
import {
  controlledInstanceMiniAppCapabilities,
  normalizeControlledInstanceCapabilities,
  supportsControlledInstanceMiniApps,
} from "../src/control-plane.ts";
import {
  MiniAppBridgeAiSessionCreateInputSchema,
  MINI_APP_PROTOCOL_VERSION,
  supportedMiniAppCapabilities,
  unsupportedMiniAppCapabilities,
} from "../src/mini-apps.ts";
import * as publicMiniApps from "../src/mini-app-public.ts";
import * as internalMiniApps from "../src/mini-apps.ts";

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

test("mini-app capability keeps future renderer names without disabling web", () => {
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

test("mini-app capability accepts the current web renderer and unknown additive fields", () => {
  const capabilities = {
    features: {
      tty: true,
      miniApps: {
        protocolVersion: MINI_APP_PROTOCOL_VERSION,
        renderers: ["web"],
        bridge: { fileRead: true, futureBridge: true },
        future: true,
      },
    },
  };
  assert.equal(supportsControlledInstanceMiniApps(capabilities), true);
  const miniApps = controlledInstanceMiniAppCapabilities(capabilities);
  assert.equal(miniApps.protocolVersion, MINI_APP_PROTOCOL_VERSION);
  assert.deepEqual(miniApps.renderers, ["web"]);
  assert.equal(miniApps.bridge.fileRead, true);
  assert.equal(miniApps.bridge.aiSessionRead, false);
  assert.equal(miniApps.bridge.aiSessionCreate, false);
  assert.equal(miniApps.bridge.scriptExecute, false);
});

test("mini-app capability version mismatch closes the entry without invalidating capability data", () => {
  const capabilities = {
    features: {
      miniApps: {
        protocolVersion: "2026-11-25",
        renderers: ["web"],
        bridge: { fileRead: true, aiSessionRead: true, aiSessionCreate: true, scriptExecute: true },
      },
    },
  };
  assert.equal(supportsControlledInstanceMiniApps(capabilities), false);
  assert.equal(controlledInstanceMiniAppCapabilities(capabilities).bridge.scriptExecute, true);
});

test("supported mini-app capability declares the isolated web renderer and Bridge reads", () => {
  assert.deepEqual(supportedMiniAppCapabilities(), {
    protocolVersion: MINI_APP_PROTOCOL_VERSION,
    renderers: ["web"],
    bridge: {
      fileRead: true,
      aiSessionRead: true,
      aiSessionCreate: true,
      scriptExecute: false,
    },
  });
});

test("supported mini-app capability publishes script execution only when the executor is available", () => {
  assert.deepEqual(supportedMiniAppCapabilities({ scriptExecute: true }), {
    protocolVersion: MINI_APP_PROTOCOL_VERSION,
    renderers: ["web"],
    bridge: {
      fileRead: true,
      aiSessionRead: true,
      aiSessionCreate: true,
      scriptExecute: true,
    },
  });
  assert.equal(supportedMiniAppCapabilities({ scriptExecute: false }).bridge.scriptExecute, false);
});

test("mini-app Bridge session creation accepts only approval-gated permission", () => {
  const input = { clientRequestId: "create_one", message: "Create a session" };
  assert.equal(MiniAppBridgeAiSessionCreateInputSchema.parse(input).permissionMode, "ask");
  assert.equal(MiniAppBridgeAiSessionCreateInputSchema.parse({ ...input, permissionMode: "ask" }).permissionMode, "ask");
  for (const permissionMode of ["auto-review", "full-access"]) {
    assert.equal(MiniAppBridgeAiSessionCreateInputSchema.safeParse({ ...input, permissionMode }).success, false);
  }
});

test("mini-app public contract excludes package and Bridge internals", () => {
  for (const name of [
    "MiniAppBridgeBindingSchema",
    "MiniAppAppRevisionSchema",
    "MiniAppFrontendManifestSchema",
    "MiniAppInstanceManifestSchema",
    "MiniAppPackageGcInputSchema",
    "MiniAppPackageGcResultSchema",
    "bindMiniAppRevision",
    "canonicalMiniAppJson",
  ]) {
    assert.equal(name in internalMiniApps, true, `${name} should exist internally`);
    assert.equal(name in publicMiniApps, false, `${name} must not be public`);
  }
});
