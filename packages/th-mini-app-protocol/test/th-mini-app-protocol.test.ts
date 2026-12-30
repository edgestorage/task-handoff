import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  TH_MINI_APP_PERMISSION_CATALOG,
  ThMiniAppHostCallOperationSchema,
  thMiniAppBackendPermission,
  type ThMiniAppHostCallOperation,
  backendMethodDirectory,
  thMiniAppEffectiveHostPermissions,
  ThMiniAppClientInvokeInputSchema,
  ThMiniAppExecutionBindingSchema,
  ThMiniAppManifestSchema,
  ThMiniAppPackageGcInputSchema,
  thMiniAppAgentToolDirectory,
  thMiniAppWidgetPreferences,
  compileThMiniAppJsonSchema,
} from "../src/index.ts";

const manifestMatrix = JSON.parse(fs.readFileSync(
  new URL("../../../controlled-instance-rs/crates/instance/tests/fixtures/th-mini-app-manifest-matrix.json", import.meta.url),
  "utf8",
)) as {
  base: Record<string, unknown>;
  permissionCatalog: typeof TH_MINI_APP_PERMISSION_CATALOG;
  permissionCalls: Record<string, ThMiniAppHostCallOperation[]>;
  methodCases: Array<{ valid: boolean; declarations: Record<string, unknown> }>;
  cases: Array<{ name: string; valid: boolean; patch: Record<string, unknown> }>;
};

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
  assert.deepEqual(manifest.frontend.surfaces, ["tab"]);
  assert.deepEqual(thMiniAppAgentToolDirectory(manifest), []);
  const schema = compileThMiniAppJsonSchema(manifest.backend!.methods[0]!.inputSchema);
  assert.equal(schema.safeParse({ limit: 3 }).success, true);
  assert.equal(schema.safeParse({ limit: 0 }).success, false);
});

test("the shared manifest matrix distinguishes Widget and agent-tool declarations", () => {
  for (const fixture of manifestMatrix.cases) {
    const parsed = ThMiniAppManifestSchema.safeParse({ ...manifestMatrix.base, ...fixture.patch });
    assert.equal(parsed.success, fixture.valid, fixture.name);
  }
});

test("v0.0.85 packages default to declarative without rewriting the manifest; both modes validate the catalog", () => {
  assert.deepEqual(TH_MINI_APP_PERMISSION_CATALOG, manifestMatrix.permissionCatalog);
  const manifest = ThMiniAppManifestSchema.parse(manifestMatrix.base);
  assert.equal(Object.hasOwn(manifest, "permissionMode"), false);
  assert.deepEqual(new Set(Object.values(manifestMatrix.permissionCalls).flat()), new Set(ThMiniAppHostCallOperationSchema.options));
  for (const [permission, calls] of Object.entries(manifestMatrix.permissionCalls)) {
    for (const call of calls) assert.equal(thMiniAppBackendPermission(call), permission);
  }
  const legacy = ThMiniAppManifestSchema.parse({ ...manifestMatrix.base, host: { permissions: ["session.send", "session.steer"] } });
  const host = { permissions: ["session.write" as const] };
  assert.deepEqual(legacy.host, host);
  const writeActions = ["session.input", "session.send", "session.steer"];
  assert.deepEqual(thMiniAppEffectiveHostPermissions({ ...manifest, host }), ["session.read", ...writeActions]);
  assert.deepEqual(thMiniAppEffectiveHostPermissions({ ...manifest, host, permissionMode: "enforced" }), writeActions);
  assert.deepEqual(thMiniAppEffectiveHostPermissions({ ...manifest, permissionMode: "enforced" }), []);
  const backend = manifest.backend!;
  const { capabilities, ...method } = backend.methods[0]!;
  assert.deepEqual(capabilities, ["storage", "http.fetch"]);
  for (const permissionMode of ["declarative", "enforced"]) {
    for (const { declarations, valid } of manifestMatrix.methodCases) {
      const parsed = ThMiniAppManifestSchema.safeParse({
        ...manifest, permissionMode, backend: { ...backend, methods: [{ ...method, ...declarations }] },
      });
      assert.equal(parsed.success, valid, JSON.stringify(declarations));
    }
  }
  const updated = ThMiniAppManifestSchema.parse({
    ...manifest, backend: { ...backend, methods: [{ ...method, operations: TH_MINI_APP_PERMISSION_CATALOG.backend }] },
    tools: [{ name: method.id, implementation: "backend", description: "List items" }],
  });
  assert.equal(thMiniAppAgentToolDirectory(updated)[0]!.annotations.openWorldHint, true);
  const [descriptor] = backendMethodDirectory(updated.backend!);
  assert.equal(Object.hasOwn(descriptor!, "operations"), false);
  assert.deepEqual(descriptor!.capabilities, ["storage", "ai", "http.fetch"]);
});

test("legacy and Widget manifests normalize one revision-bound presentation contract", () => {
  const legacy = ThMiniAppManifestSchema.parse(manifestMatrix.base);
  assert.deepEqual(legacy.frontend.surfaces, ["tab"]);
  assert.equal(thMiniAppWidgetPreferences(legacy), undefined);
  assert.deepEqual(thMiniAppAgentToolDirectory(legacy), []);

  const widgetFixture = manifestMatrix.cases.find((entry) => entry.name === "tab-and-widget")!;
  const widget = ThMiniAppManifestSchema.parse({ ...manifestMatrix.base, ...widgetFixture.patch });
  assert.deepEqual(widget.frontend.surfaces, ["tab", "widget"]);
  assert.deepEqual(thMiniAppWidgetPreferences(widget), {
    defaultHeight: 420,
    minHeight: 240,
    maxHeight: 760,
  });

  const widgetOnlyFixture = manifestMatrix.cases.find((entry) => entry.name === "widget-only")!;
  const widgetOnly = ThMiniAppManifestSchema.parse({ ...manifestMatrix.base, ...widgetOnlyFixture.patch });
  assert.deepEqual(widgetOnly.frontend.surfaces, ["widget"]);
  assert.deepEqual(thMiniAppWidgetPreferences(widgetOnly), {
    defaultHeight: 360,
    minHeight: 200,
    maxHeight: 720,
  });
});

test("backend agent tools inherit schemas and MCP annotations from backend methods", () => {
  const fixture = manifestMatrix.cases.find((entry) => entry.name === "backend-agent-tools")!;
  const manifest = ThMiniAppManifestSchema.parse({ ...manifestMatrix.base, ...fixture.patch });
  const tools = thMiniAppAgentToolDirectory(manifest);
  assert.equal(tools.length, 2);
  assert.deepEqual(tools[0], {
    name: "items.list",
    title: "List items",
    description: "List items from storage.",
    inputSchema: manifest.backend!.methods[0]!.inputSchema,
    outputSchema: manifest.backend!.methods[0]!.outputSchema,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    implementation: "backend",
    timeoutMs: 5000,
    maxOutputBytes: 1_048_576,
  });
  assert.deepEqual(tools[1]?.annotations, {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  });
});

test("frontend agent tools use MCP defaults when annotations are omitted", () => {
  const manifest = ThMiniAppManifestSchema.parse({
    ...projectManifest,
    frontend: { ...projectManifest.frontend, surfaces: ["widget"] },
    tools: [{
      name: "planner.selectDay",
      description: "Select a day.",
      implementation: "frontend",
      inputSchema: { type: "object" },
      outputSchema: { type: "object" },
    }],
  });
  assert.deepEqual(thMiniAppAgentToolDirectory(manifest)[0], {
    name: "planner.selectDay",
    title: "planner.selectDay",
    description: "Select a day.",
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    implementation: "frontend",
    timeoutMs: 30_000,
    maxOutputBytes: 1_048_576,
  });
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
