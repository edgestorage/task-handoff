import assert from "node:assert/strict";
import test from "node:test";
import {
  ThMiniAppClientInvokeInputSchema,
  ThMiniAppExecutionBindingSchema,
  ThMiniAppManifestSchema,
  ThMiniAppPackageGcInputSchema,
  compileThMiniAppJsonSchema,
} from "../src/index.ts";

const projectManifest = {
  schemaVersion: 1 as const,
  kind: "th-mini-app" as const,
  name: "Items",
  frontend: {
    entry: "index.html",
    renderer: "web" as const,
  },
  backend: {
    runtime: {
      engine: "node",
      abiVersion: 1,
      entry: "index.js",
      node: { versionRange: ">=24.0.0 <25", dependencies: [] },
    },
    methods: [
      {
        id: "items.list",
        inputSchema: {
          type: "object",
          properties: { limit: { type: "integer", minimum: 1, maximum: 100 } },
          required: ["limit"],
          additionalProperties: false,
        },
        outputSchema: {
          type: "object",
          properties: { items: { type: "array", items: { type: "string" } } },
          required: ["items"],
          additionalProperties: false,
        },
        effect: "read" as const,
        capabilities: ["storage"] as const,
        idempotent: true,
        timeoutMs: 5_000,
        maxOutputBytes: 1_048_576,
      },
    ],
  },
};

test("the unified manifest is the method authority and compiles JSON Schemas", () => {
  const manifest = ThMiniAppManifestSchema.parse(projectManifest);
  assert.equal(manifest.backend?.methods[0]?.id, "items.list");
  const schema = compileThMiniAppJsonSchema(manifest.backend!.methods[0]!.inputSchema);
  assert.equal(schema.safeParse({ limit: 3 }).success, true);
  assert.equal(schema.safeParse({ limit: 0 }).success, false);
});

test("the unified manifest rejects duplicate methods, unsafe entries, and invalid schemas", () => {
  const methods = projectManifest.backend.methods;
  assert.equal(ThMiniAppManifestSchema.safeParse({
    ...projectManifest,
    backend: { ...projectManifest.backend, methods: [methods[0], methods[0]] },
  }).success, false);
  assert.equal(ThMiniAppManifestSchema.safeParse({
    ...projectManifest,
    backend: { ...projectManifest.backend, runtime: { ...projectManifest.backend.runtime, entry: "../index.js" } },
  }).success, false);
  assert.equal(ThMiniAppManifestSchema.safeParse({
    ...projectManifest,
    backend: { ...projectManifest.backend, methods: [{ ...methods[0], inputSchema: { type: "not-a-real-json-schema-type" } }] },
  }).success, false);
});

test("legacy instance and script package fields are not part of the public model", () => {
  assert.equal(ThMiniAppManifestSchema.safeParse({
    ...projectManifest,
    frontend: { ...projectManifest.frontend, scripts: [{ id: "legacy" }] },
  }).success, false);
  assert.equal(ThMiniAppManifestSchema.safeParse({
    schemaVersion: 1,
    kind: "instance",
    name: "Legacy",
    scripts: [],
  }).success, false);
  assert.equal(ThMiniAppPackageGcInputSchema.safeParse({
    liveManifestDigests: [],
    liveFrontendDigests: [],
    liveBackendDigests: [],
    liveInstanceDigests: [],
  }).success, false);
});

test("frontend manifest reserves a navigable page catalog without changing the entry contract", () => {
  const manifest = ThMiniAppManifestSchema.parse({
    ...projectManifest,
    frontend: {
      ...projectManifest.frontend,
      pages: [
        { path: "index.html" },
        { path: "settings/index.html" },
      ],
    },
  });
  assert.deepEqual(manifest.frontend.pages, [
    { path: "index.html" },
    { path: "settings/index.html" },
  ]);
  assert.equal(manifest.frontend.entry, "index.html");

  const base = projectManifest;
  assert.equal(ThMiniAppManifestSchema.safeParse(base).success, true);
  assert.equal(ThMiniAppManifestSchema.safeParse({
    ...base,
    frontend: { ...base.frontend, pages: [{ path: "index.html" }, { path: "index.html" }] },
  }).success, false);
  assert.equal(ThMiniAppManifestSchema.safeParse({
    ...base,
    frontend: { ...base.frontend, pages: [{ path: "settings.html" }] },
  }).success, false);
  assert.equal(ThMiniAppManifestSchema.safeParse({
    ...base,
    frontend: { ...base.frontend, pages: [{ path: "index.html" }, { path: "settings.txt" }] },
  }).success, false);
  assert.equal(ThMiniAppManifestSchema.safeParse({
    ...base,
    frontend: { ...base.frontend, pages: [{ path: "../index.html" }] },
  }).success, false);
});

test("frontend invoke requests cannot choose execution or filesystem context", () => {
  assert.equal(ThMiniAppClientInvokeInputSchema.safeParse({
    method: "items.list",
    input: { limit: 1 },
    options: { clientRequestId: "call-1" },
  }).success, true);
  for (const forbidden of [
    { providerId: "remote" },
    { providerRef: "service-code" },
    { serviceCode: "cloud" },
    { contextId: "other-app" },
    { workspaceRoot: "/host/workspace" },
    { executor: "node" },
  ]) {
    assert.equal(ThMiniAppClientInvokeInputSchema.safeParse({
      method: "items.list",
      input: { limit: 1 },
      ...forbidden,
    }).success, false);
    assert.equal(ThMiniAppClientInvokeInputSchema.safeParse({
      method: "items.list",
      input: { limit: 1 },
      options: forbidden,
    }).success, false);
  }
});

test("execution bindings remain a host-only wire model", () => {
  assert.equal(ThMiniAppExecutionBindingSchema.safeParse({
    appId: "app_1",
    revision: 1,
    backendDigest: `sha256:${"a".repeat(64)}`,
    providerId: "local",
    providerRef: "internal-only",
  }).success, true);
  assert.equal(ThMiniAppExecutionBindingSchema.safeParse({
    appId: "app_1",
    revision: 1,
    providerId: "local",
  }).success, false);
});
