import { z } from "zod";
import {
  TH_MINI_APP_BACKEND_ABI_VERSION,
  TH_MINI_APP_DEFAULT_MAX_OUTPUT_BYTES,
  TH_MINI_APP_DEFAULT_TIMEOUT_MS,
  TH_MINI_APP_DEFAULT_WIDGET_HEIGHT,
  TH_MINI_APP_DEFAULT_WIDGET_MAX_HEIGHT,
  TH_MINI_APP_DEFAULT_WIDGET_MIN_HEIGHT,
  TH_MINI_APP_MANIFEST_FILE,
  TH_MINI_APP_MAX_FRONTEND_PAGES,
  TH_MINI_APP_MAX_METHODS,
  TH_MINI_APP_MAX_OUTPUT_BYTES,
  TH_MINI_APP_MAX_TIMEOUT_MS,
  TH_MINI_APP_PACKAGE_SCHEMA_VERSION,
  ThMiniAppCapabilitySchema,
  ThMiniAppAgentToolNameSchema,
  ThMiniAppDigestSchema,
  ThMiniAppEngineIdSchema,
  ThMiniAppIdSchema,
  ThMiniAppJsonSchemaSchema,
  ThMiniAppMethodEffectSchema,
  ThMiniAppMethodIdSchema,
  ThMiniAppPackagePathSchema,
  ThMiniAppRevisionSchema,
  ThMiniAppSemVerSchema,
  assertValidThMiniAppJsonSchema,
  isSafeThMiniAppPackagePath,
  type ThMiniAppCapability,
} from "./common.ts";
import type { ThMiniAppHostCallOperation } from "./executor.ts";

export const ThMiniAppHostRequirementsSchema = z
  .object({
    safeArea: z.boolean().optional(),
    minWidth: z.number().int().positive().max(16_384).optional(),
    minHeight: z.number().int().positive().max(16_384).optional(),
  })
  .strict();
export type ThMiniAppHostRequirements = z.infer<typeof ThMiniAppHostRequirementsSchema>;

export const ThMiniAppSurfaceSchema = z.enum(["tab", "widget"]);
export type ThMiniAppSurface = z.infer<typeof ThMiniAppSurfaceSchema>;

export const ThMiniAppWidgetPreferencesSchema = z
  .object({
    defaultHeight: z.number().int().positive().max(16_384).default(TH_MINI_APP_DEFAULT_WIDGET_HEIGHT),
    minHeight: z.number().int().positive().max(16_384).default(TH_MINI_APP_DEFAULT_WIDGET_MIN_HEIGHT),
    maxHeight: z.number().int().positive().max(16_384).default(TH_MINI_APP_DEFAULT_WIDGET_MAX_HEIGHT),
  })
  .strict()
  .superRefine((widget, context) => {
    if (widget.minHeight > widget.defaultHeight) {
      context.addIssue({
        code: "custom",
        message: "Widget defaultHeight must be greater than or equal to minHeight.",
        path: ["defaultHeight"],
      });
    }
    if (widget.defaultHeight > widget.maxHeight) {
      context.addIssue({
        code: "custom",
        message: "Widget defaultHeight must be less than or equal to maxHeight.",
        path: ["defaultHeight"],
      });
    }
  });
export type ThMiniAppWidgetPreferences = z.infer<typeof ThMiniAppWidgetPreferencesSchema>;

/**
 * Reserved page descriptor for a future host-managed multi-page frontend.
 * Current hosts still load only `entry` and ignore this catalog.
 */
export const ThMiniAppFrontendPageSchema = z
  .object({
    path: ThMiniAppPackagePathSchema,
  })
  .strict();
export type ThMiniAppFrontendPage = z.infer<typeof ThMiniAppFrontendPageSchema>;

/**
 * Frontend runtime configuration. It intentionally contains no backend
 * implementation contract.
 */
export const ThMiniAppFrontendConfigSchema = z
  .object({
    entry: ThMiniAppPackagePathSchema,
    renderer: z.literal("web"),
    host: ThMiniAppHostRequirementsSchema.optional(),
    pages: z.array(ThMiniAppFrontendPageSchema).min(1).max(TH_MINI_APP_MAX_FRONTEND_PAGES).optional(),
    surfaces: z.array(ThMiniAppSurfaceSchema).min(1).max(2).default(["tab"]),
    widget: ThMiniAppWidgetPreferencesSchema.optional(),
  })
  .strict()
  .superRefine((manifest, context) => {
    const surfaces = new Set<ThMiniAppSurface>();
    for (const [index, surface] of manifest.surfaces.entries()) {
      if (surfaces.has(surface)) {
        context.addIssue({
          code: "custom",
          message: `Frontend surface ${surface} is declared more than once.`,
          path: ["surfaces", index],
        });
      }
      surfaces.add(surface);
    }
    if (manifest.widget && !surfaces.has("widget")) {
      context.addIssue({
        code: "custom",
        message: "frontend.widget requires the widget surface.",
        path: ["widget"],
      });
    }
    if (!manifest.pages) return;
    const paths = new Set<string>();
    for (const [index, page] of manifest.pages.entries()) {
      if (!/\.(?:html?|xhtml)$/i.test(page.path)) {
        context.addIssue({
          code: "custom",
          message: "Frontend pages must point to HTML documents.",
          path: ["pages", index, "path"],
        });
      }
      if (paths.has(page.path)) {
        context.addIssue({
          code: "custom",
          message: `Frontend page path ${page.path} is declared more than once.`,
          path: ["pages", index, "path"],
        });
      }
      paths.add(page.path);
    }
    if (!paths.has(manifest.entry)) {
      context.addIssue({
        code: "custom",
        message: "The frontend entry must be included in the page catalog.",
        path: ["pages"],
      });
    }
  });
export type ThMiniAppFrontendConfig = z.infer<typeof ThMiniAppFrontendConfigSchema>;

export const ThMiniAppNodeDependencySchema = z
  .object({
    /** The module specifier used by backend source, for diagnostics and validation. */
    specifier: z.string().trim().min(1).max(240),
    /** Package-relative directory containing the dependency. */
    path: ThMiniAppPackagePathSchema,
  })
  .strict();
export type ThMiniAppNodeDependency = z.infer<typeof ThMiniAppNodeDependencySchema>;

export const ThMiniAppNodeRuntimeSchema = z
  .object({
    /** A semver range evaluated against the host's fixed Node executable. */
    versionRange: z.string().trim().min(1).max(240),
    dependencies: z.array(ThMiniAppNodeDependencySchema).max(512).default([]),
  })
  .strict();
export type ThMiniAppNodeRuntime = z.infer<typeof ThMiniAppNodeRuntimeSchema>;

export const ThMiniAppBackendRuntimeSchema = z
  .object({
    engine: ThMiniAppEngineIdSchema,
    abiVersion: z.number().int().positive().max(1_000_000),
    entry: ThMiniAppPackagePathSchema,
    node: ThMiniAppNodeRuntimeSchema.optional(),
  })
  .strict()
  .superRefine((runtime, context) => {
    if (runtime.engine === "node" && !runtime.node) {
      context.addIssue({ code: "custom", message: "Node backends must declare a Node runtime range.", path: ["node"] });
    }
    if (runtime.engine !== "node" && runtime.node) {
      context.addIssue({ code: "custom", message: "The node runtime block is valid only for the node engine.", path: ["node"] });
    }
  });
export type ThMiniAppBackendRuntime = z.infer<typeof ThMiniAppBackendRuntimeSchema>;

export const ThMiniAppBackendPermissionSchema = z.enum(["storage", "fs.read", "fs.write", "ai.read", "ai.write", "http"]);
export type ThMiniAppBackendPermission = z.infer<typeof ThMiniAppBackendPermissionSchema>;

const backendPermissions: Record<ThMiniAppHostCallOperation, ThMiniAppBackendPermission> = {
  "storage.get": "storage",
  "storage.set": "storage",
  "storage.delete": "storage",
  "storage.keys": "storage",
  "fs.readFile": "fs.read",
  "fs.readdir": "fs.read",
  "fs.stat": "fs.read",
  "fs.writeFile": "fs.write",
  "fs.remove": "fs.write",
  "fs.mkdir": "fs.write",
  "fs.rename": "fs.write",
  "ai.sessions.list": "ai.read",
  "ai.sessions.read": "ai.read",
  "ai.sessions.turns.read": "ai.read",
  "ai.sessions.create": "ai.write",
  "http.fetch": "http",
};

export function thMiniAppBackendPermission(operation: ThMiniAppHostCallOperation) {
  return backendPermissions[operation];
}

export const ThMiniAppBackendMethodSchema = z
  .object({
    id: ThMiniAppMethodIdSchema,
    inputSchema: ThMiniAppJsonSchemaSchema,
    outputSchema: ThMiniAppJsonSchemaSchema,
    effect: ThMiniAppMethodEffectSchema,
    operations: z.array(ThMiniAppBackendPermissionSchema).refine(
      (values) => new Set(values).size === values.length, "Duplicate backend operation.",
    ).optional(),
    // Compatibility for v0.0.85: existing packages declare coarse capabilities only.
    capabilities: z.array(ThMiniAppCapabilitySchema).max(16).default([]),
    idempotent: z.boolean().default(false),
    timeoutMs: z.number().int().positive().max(TH_MINI_APP_MAX_TIMEOUT_MS).default(TH_MINI_APP_DEFAULT_TIMEOUT_MS),
    maxOutputBytes: z.number().int().positive().max(TH_MINI_APP_MAX_OUTPUT_BYTES).default(TH_MINI_APP_DEFAULT_MAX_OUTPUT_BYTES),
  })
  .strict()
  .superRefine((method, context) => {
    const capabilities = new Set<ThMiniAppCapability>();
    for (const capability of method.capabilities) {
      if (capabilities.has(capability)) {
        context.addIssue({ code: "custom", message: `Capability ${capability} is declared more than once.`, path: ["capabilities"] });
      }
      capabilities.add(capability);
    }
    if (method.operations && capabilities.size) {
      context.addIssue({
        code: "custom",
        message: "Declare operations instead of legacy capabilities, not both.",
        path: ["capabilities"],
      });
    }
    try {
      assertValidThMiniAppJsonSchema(method.inputSchema);
      assertValidThMiniAppJsonSchema(method.outputSchema);
    } catch (error) {
      context.addIssue({
        code: "custom",
        message: error instanceof Error ? error.message : String(error),
        path: ["inputSchema"],
      });
    }
  });
export type ThMiniAppBackendMethod = z.infer<typeof ThMiniAppBackendMethodSchema>;

export const ThMiniAppToolAnnotationsSchema = z
  .object({
    readOnlyHint: z.boolean().default(false),
    destructiveHint: z.boolean().default(true),
    idempotentHint: z.boolean().default(false),
    openWorldHint: z.boolean().default(true),
  })
  .strict();
export type ThMiniAppToolAnnotations = z.infer<typeof ThMiniAppToolAnnotationsSchema>;

const ThMiniAppAgentToolCommonShape = {
  name: ThMiniAppAgentToolNameSchema,
  title: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().min(1).max(4_000),
};

export const ThMiniAppBackendAgentToolSchema = z
  .object({
    ...ThMiniAppAgentToolCommonShape,
    implementation: z.literal("backend"),
  })
  .strict();
export type ThMiniAppBackendAgentTool = z.infer<typeof ThMiniAppBackendAgentToolSchema>;

export const ThMiniAppFrontendAgentToolSchema = z
  .object({
    ...ThMiniAppAgentToolCommonShape,
    implementation: z.literal("frontend"),
    inputSchema: ThMiniAppJsonSchemaSchema,
    outputSchema: ThMiniAppJsonSchemaSchema,
    annotations: ThMiniAppToolAnnotationsSchema.optional(),
    timeoutMs: z.number().int().positive().max(TH_MINI_APP_MAX_TIMEOUT_MS).default(TH_MINI_APP_DEFAULT_TIMEOUT_MS),
    maxOutputBytes: z.number().int().positive().max(TH_MINI_APP_MAX_OUTPUT_BYTES).default(TH_MINI_APP_DEFAULT_MAX_OUTPUT_BYTES),
  })
  .strict()
  .superRefine((tool, context) => {
    for (const field of ["inputSchema", "outputSchema"] as const) {
      try {
        assertValidThMiniAppJsonSchema(tool[field]);
      } catch (error) {
        context.addIssue({
          code: "custom",
          message: error instanceof Error ? error.message : String(error),
          path: [field],
        });
      }
    }
  });
export type ThMiniAppFrontendAgentTool = z.infer<typeof ThMiniAppFrontendAgentToolSchema>;

export const ThMiniAppAgentToolSchema = z.discriminatedUnion("implementation", [
  ThMiniAppBackendAgentToolSchema,
  ThMiniAppFrontendAgentToolSchema,
]);
export type ThMiniAppAgentTool = z.infer<typeof ThMiniAppAgentToolSchema>;

export const ThMiniAppHostPermissionSchema = z.enum(["session.read", "session.write"]);
export type ThMiniAppHostPermission = z.infer<typeof ThMiniAppHostPermissionSchema>;
export const ThMiniAppPermissionModeSchema = z.enum(["declarative", "enforced"]);
export type ThMiniAppPermissionMode = z.infer<typeof ThMiniAppPermissionModeSchema>;
export const TH_MINI_APP_PERMISSION_CATALOG = Object.freeze({
  host: Object.freeze([...ThMiniAppHostPermissionSchema.options]),
  backend: Object.freeze([...ThMiniAppBackendPermissionSchema.options]),
});

export const ThMiniAppBackendConfigSchema = z
  .object({
    runtime: ThMiniAppBackendRuntimeSchema,
    methods: z.array(ThMiniAppBackendMethodSchema).max(TH_MINI_APP_MAX_METHODS),
  })
  .strict()
  .superRefine((manifest, context) => {
    const ids = new Set<string>();
    for (const [index, method] of manifest.methods.entries()) {
      if (ids.has(method.id)) {
        context.addIssue({ code: "custom", message: `Duplicate backend method ID ${method.id}.`, path: ["methods", index, "id"] });
      }
      ids.add(method.id);
    }
    const dependencyPaths = new Set<string>();
    for (const [index, dependency] of (manifest.runtime.node?.dependencies || []).entries()) {
      if (dependencyPaths.has(dependency.path)) {
        context.addIssue({ code: "custom", message: `Duplicate Node dependency path ${dependency.path}.`, path: ["runtime", "node", "dependencies", index, "path"] });
      }
      dependencyPaths.add(dependency.path);
    }
  });
export type ThMiniAppBackendConfig = z.infer<typeof ThMiniAppBackendConfigSchema>;

export const ThMiniAppIconPathSchema = ThMiniAppPackagePathSchema.refine(
  (path) => path.startsWith("frontend/") && !/[?#%:]/.test(path) && /\.(?:png|jpe?g|webp|gif|svg|avif|ico)$/i.test(path),
  "Icon must be a project-relative image path inside frontend/.",
);

/** The only authoritative th-mini-app manifest; frontend and backend are file trees. */
const manifestSchema = z
  .object({
    schemaVersion: z.literal(TH_MINI_APP_PACKAGE_SCHEMA_VERSION),
    kind: z.literal("th-mini-app"),
    /** Stable publisher-owned identity required for store packages. */
    miniAppId: ThMiniAppIdSchema.optional(),
    /** Canonical SemVer 2.0.0 version required for store packages. */
    version: ThMiniAppSemVerSchema.optional(),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    icon: ThMiniAppIconPathSchema.optional(),
    permissionMode: ThMiniAppPermissionModeSchema.optional(),
    frontend: ThMiniAppFrontendConfigSchema,
    backend: ThMiniAppBackendConfigSchema.optional(),
    tools: z.array(ThMiniAppAgentToolSchema).max(TH_MINI_APP_MAX_METHODS).optional(),
    host: z.object({
      permissions: z.array(ThMiniAppHostPermissionSchema).refine(
        (values) => new Set(values).size === values.length, "Duplicate host permission.",
      ),
    }).optional(),
  })
  .strict()
  .superRefine((manifest, context) => {
    const tools = manifest.tools;
    if (!tools?.length) return;
    const names = new Set<string>();
    const methodIds = new Set(manifest.backend?.methods.map((method) => method.id) ?? []);
    const hasWidgetSurface = manifest.frontend.surfaces.includes("widget");
    for (const [index, tool] of tools.entries()) {
      if (names.has(tool.name)) {
        context.addIssue({
          code: "custom",
          message: `Agent tool name ${tool.name} is declared more than once.`,
          path: ["tools", index, "name"],
        });
      }
      names.add(tool.name);
      if (tool.implementation === "backend" && !methodIds.has(tool.name)) {
        context.addIssue({
          code: "custom",
          message: `Backend agent tool ${tool.name} must reference an existing backend method ID.`,
          path: ["tools", index, "name"],
        });
      }
      if (tool.implementation === "frontend" && !hasWidgetSurface) {
        context.addIssue({
          code: "custom",
          message: `Frontend agent tool ${tool.name} requires the widget surface.`,
          path: ["tools", index, "implementation"],
        });
      }
    }
  });
// Compatibility for v0.0.85: packages predating permissionMode declared send and steer separately.
const legacyHost = z.object({
  host: z.object({ permissions: z.array(z.enum(["session.read", "session.send", "session.steer"])) }),
});
export const ThMiniAppManifestSchema = z.preprocess((input) => {
  if (!input || typeof input !== "object" || !("host" in input) || "permissionMode" in input) return input;
  const legacy = legacyHost.safeParse(input);
  if (!legacy.success) return input;
  const { permissions } = legacy.data.host;
  if (new Set(permissions).size !== permissions.length || !permissions.some((name) => name !== "session.read")) return input;
  const normalized = permissions.includes("session.read") ? ["session.read", "session.write"] : ["session.write"];
  return { ...input, host: { permissions: normalized } };
}, manifestSchema);
export type ThMiniAppManifest = z.infer<typeof ThMiniAppManifestSchema>;

/** MCP-shaped, revision-bound descriptor exposed to the agent. */
export const ThMiniAppAgentToolDescriptorSchema = z
  .object({
    name: ThMiniAppAgentToolNameSchema,
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(4_000),
    inputSchema: ThMiniAppJsonSchemaSchema,
    outputSchema: ThMiniAppJsonSchemaSchema,
    annotations: ThMiniAppToolAnnotationsSchema,
    implementation: z.enum(["backend", "frontend"]),
    timeoutMs: z.number().int().positive().max(TH_MINI_APP_MAX_TIMEOUT_MS),
    maxOutputBytes: z.number().int().positive().max(TH_MINI_APP_MAX_OUTPUT_BYTES),
  })
  .strict();
export type ThMiniAppAgentToolDescriptor = z.infer<typeof ThMiniAppAgentToolDescriptorSchema>;

export const ThMiniAppArtifactKindSchema = z.enum(["frontend", "backend"]);
export type ThMiniAppArtifactKind = z.infer<typeof ThMiniAppArtifactKindSchema>;

export const ThMiniAppArtifactRefSchema = z
  .object({
    kind: ThMiniAppArtifactKindSchema,
    digest: ThMiniAppDigestSchema,
    sizeBytes: z.number().int().nonnegative(),
    fileCount: z.number().int().positive(),
  })
  .strict();
export type ThMiniAppArtifactRef = z.infer<typeof ThMiniAppArtifactRefSchema>;

export const ThMiniAppFrontendArtifactRefSchema = ThMiniAppArtifactRefSchema.extend({ kind: z.literal("frontend") }).strict();
export const ThMiniAppBackendArtifactRefSchema = ThMiniAppArtifactRefSchema.extend({ kind: z.literal("backend") }).strict();
export type ThMiniAppFrontendArtifactRef = z.infer<typeof ThMiniAppFrontendArtifactRefSchema>;
export type ThMiniAppBackendArtifactRef = z.infer<typeof ThMiniAppBackendArtifactRefSchema>;

export const ThMiniAppArtifactFileSchema = z
  .object({
    path: ThMiniAppPackagePathSchema,
    sizeBytes: z.number().int().nonnegative(),
    digest: ThMiniAppDigestSchema,
  })
  .strict();
export type ThMiniAppArtifactFile = z.infer<typeof ThMiniAppArtifactFileSchema>;

export const ThMiniAppFrontendDeliverySchema = z
  .object({
    ref: ThMiniAppFrontendArtifactRefSchema,
    entry: ThMiniAppPackagePathSchema,
    files: z.array(ThMiniAppArtifactFileSchema),
  })
  .strict();
export type ThMiniAppFrontendDelivery = z.infer<typeof ThMiniAppFrontendDeliverySchema>;

/** Public frontend expectation. Backend digests are resolved exclusively by the host. */
export const ThMiniAppFrontendFileExpectationSchema = z
  .object({
    revision: ThMiniAppRevisionSchema,
    digest: ThMiniAppDigestSchema,
  })
  .strict();
export type ThMiniAppFrontendFileExpectation = z.infer<typeof ThMiniAppFrontendFileExpectationSchema>;

/** Server-side revision binding. This object must never be projected to a client. */
export const ThMiniAppAppRevisionBindingSchema = z
  .object({
    revision: ThMiniAppRevisionSchema,
    manifestDigest: ThMiniAppDigestSchema,
    frontend: ThMiniAppFrontendArtifactRefSchema,
    backend: ThMiniAppBackendArtifactRefSchema.optional(),
  })
  .strict();
export type ThMiniAppAppRevisionBinding = z.infer<typeof ThMiniAppAppRevisionBindingSchema>;

export const ThMiniAppPackageErrorCodeSchema = z.enum([
  "invalid_package",
  "invalid_manifest",
  "invalid_schema",
  "wrong_package_kind",
  "unsafe_path",
  "symlink",
  "non_regular_file",
  "missing_entry",
  "too_many_files",
  "file_too_large",
  "package_too_large",
  "duplicate_method",
  "missing_dependency",
  "unsupported_engine",
  "unsupported_abi",
  "runtime_incompatible",
]);
export type ThMiniAppPackageErrorCode = z.infer<typeof ThMiniAppPackageErrorCodeSchema>;

export const ThMiniAppPackageErrorSchema = z
  .object({
    code: ThMiniAppPackageErrorCodeSchema,
    message: z.string().trim().min(1).max(4000),
    path: z.string().max(1024).optional(),
  })
  .strict();
export type ThMiniAppPackageError = z.infer<typeof ThMiniAppPackageErrorSchema>;

export const ThMiniAppPackageGcInputSchema = z
  .object({
    deletedAppIds: z.array(z.string().min(1)).max(1000),
    liveProjectDigests: z.array(ThMiniAppDigestSchema).max(100_000),
    liveManifestDigests: z.array(ThMiniAppDigestSchema).max(100_000),
    liveFrontendDigests: z.array(ThMiniAppDigestSchema).max(100_000),
    liveBackendDigests: z.array(ThMiniAppDigestSchema).max(100_000),
    minimumAgeMs: z.number().int().nonnegative().max(7 * 24 * 60 * 60 * 1_000).default(10 * 60_000),
  })
  .strict();
export type ThMiniAppPackageGcInput = z.infer<typeof ThMiniAppPackageGcInputSchema>;

export const ThMiniAppPackageGcResultSchema = z
  .object({
    removedManifestDigests: z.array(ThMiniAppDigestSchema),
    removedFrontendDigests: z.array(ThMiniAppDigestSchema),
    removedBackendDigests: z.array(ThMiniAppDigestSchema),
    skippedRecent: z.number().int().nonnegative(),
  })
  .strict();
export type ThMiniAppPackageGcResult = z.infer<typeof ThMiniAppPackageGcResultSchema>;

export const ThMiniAppPackageSourceSchema = z
  .object({
    /** Project directory containing thapp.json, frontend/, and optional backend/. */
    projectPath: z.string().trim().min(1).max(4096),
  })
  .strict();
export type ThMiniAppPackageSource = z.infer<typeof ThMiniAppPackageSourceSchema>;

export const ThMiniAppOpenInputSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(160),
    expectedRevision: ThMiniAppRevisionSchema,
    frontendDigest: ThMiniAppDigestSchema,
  })
  .strict();
export type ThMiniAppOpenInput = z.infer<typeof ThMiniAppOpenInputSchema>;

export const ThMiniAppAppIdSchema = ThMiniAppIdSchema;

export function parseThMiniAppManifest(input: unknown): ThMiniAppManifest {
  return ThMiniAppManifestSchema.parse(input);
}

export function bindThMiniAppRevision(input: {
  revision: number;
  manifestDigest: string;
  frontend: ThMiniAppArtifactRef;
  backend?: ThMiniAppArtifactRef;
}): ThMiniAppAppRevisionBinding {
  return ThMiniAppAppRevisionBindingSchema.parse(input);
}

export function thMiniAppEffectiveHostPermissions(manifest: ThMiniAppManifest) {
  const permissions = TH_MINI_APP_PERMISSION_CATALOG.host.filter((name) =>
    manifest.permissionMode !== "enforced" || manifest.host?.permissions.includes(name),
  );
  // Compatibility for v0.0.85: Bridge clients consume individual action grants.
  return permissions.flatMap((name) => name === "session.write" ? ["session.input", "session.send", "session.steer"] : [name]);
}

export function backendMethodDirectory(backend: ThMiniAppBackendConfig) {
  // Compatibility for v0.0.85: descriptors reject extra fields. File capabilities depend on the runtime path.
  return backend.methods.map(({ operations, ...method }) => {
    const capabilities = new Set(method.capabilities);
    for (const operation of operations ?? []) {
      if (operation === "storage") capabilities.add("storage");
      if (operation.startsWith("ai.")) capabilities.add("ai");
      if (operation === "http") capabilities.add("http.fetch");
    }
    return { ...method, capabilities: [...capabilities] };
  });
}

/** Normalized Widget presentation constraints; defaults apply when the manifest omits the block. */
export function thMiniAppWidgetPreferences(manifest: ThMiniAppManifest): ThMiniAppWidgetPreferences | undefined {
  if (!manifest.frontend.surfaces.includes("widget")) return undefined;
  return ThMiniAppWidgetPreferencesSchema.parse(manifest.frontend.widget ?? {});
}

function normalizedAnnotations(annotations: ThMiniAppFrontendAgentTool["annotations"]): ThMiniAppToolAnnotations {
  return ThMiniAppToolAnnotationsSchema.parse(annotations ?? {});
}

/**
 * Expands the compact manifest declarations into the immutable MCP-shaped
 * catalog used for discovery and host-side routing. Backend entries inherit
 * their execution contract rather than duplicating it in the manifest.
 */
export function thMiniAppAgentToolDirectory(manifest: ThMiniAppManifest): ThMiniAppAgentToolDescriptor[] {
  return (manifest.tools ?? []).map((tool) => {
    if (tool.implementation === "backend") {
      const method = manifest.backend?.methods.find((candidate) => candidate.id === tool.name);
      if (!method) {
        throw new Error(`Backend agent tool ${tool.name} has no matching backend method.`);
      }
      return ThMiniAppAgentToolDescriptorSchema.parse({
        name: tool.name,
        title: tool.title ?? tool.name,
        description: tool.description,
        inputSchema: method.inputSchema,
        outputSchema: method.outputSchema,
        annotations: {
          readOnlyHint: method.effect === "read",
          destructiveHint: method.effect === "write",
          idempotentHint: method.idempotent,
          openWorldHint: method.operations?.includes("http") ?? method.capabilities.includes("http.fetch"),
        },
        implementation: "backend",
        timeoutMs: method.timeoutMs,
        maxOutputBytes: method.maxOutputBytes,
      });
    }
    return ThMiniAppAgentToolDescriptorSchema.parse({
      name: tool.name,
      title: tool.title ?? tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
      annotations: normalizedAnnotations(tool.annotations),
      implementation: "frontend",
      timeoutMs: tool.timeoutMs,
      maxOutputBytes: tool.maxOutputBytes,
    });
  });
}

export function isSupportedBackendAbi(abiVersion: number, supported: readonly number[] = [TH_MINI_APP_BACKEND_ABI_VERSION]) {
  return supported.includes(abiVersion);
}

export { TH_MINI_APP_MANIFEST_FILE };
