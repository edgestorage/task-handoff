import { z } from "zod";
import {
  TH_MINI_APP_BACKEND_ABI_VERSION,
  TH_MINI_APP_DEFAULT_MAX_OUTPUT_BYTES,
  TH_MINI_APP_DEFAULT_TIMEOUT_MS,
  TH_MINI_APP_MANIFEST_FILE,
  TH_MINI_APP_MAX_FRONTEND_PAGES,
  TH_MINI_APP_MAX_METHODS,
  TH_MINI_APP_MAX_OUTPUT_BYTES,
  TH_MINI_APP_MAX_TIMEOUT_MS,
  TH_MINI_APP_PACKAGE_SCHEMA_VERSION,
  ThMiniAppCapabilitySchema,
  ThMiniAppDigestSchema,
  ThMiniAppEngineIdSchema,
  ThMiniAppIdSchema,
  ThMiniAppJsonSchemaSchema,
  ThMiniAppMethodEffectSchema,
  ThMiniAppMethodIdSchema,
  ThMiniAppPackagePathSchema,
  ThMiniAppRevisionSchema,
  assertValidThMiniAppJsonSchema,
  isSafeThMiniAppPackagePath,
  type ThMiniAppCapability,
} from "./common.ts";

export const ThMiniAppHostRequirementsSchema = z
  .object({
    safeArea: z.boolean().optional(),
    minWidth: z.number().int().positive().max(16_384).optional(),
    minHeight: z.number().int().positive().max(16_384).optional(),
  })
  .strict();
export type ThMiniAppHostRequirements = z.infer<typeof ThMiniAppHostRequirementsSchema>;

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
  })
  .strict()
  .superRefine((manifest, context) => {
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

export const ThMiniAppBackendMethodSchema = z
  .object({
    id: ThMiniAppMethodIdSchema,
    inputSchema: ThMiniAppJsonSchemaSchema,
    outputSchema: ThMiniAppJsonSchemaSchema,
    effect: ThMiniAppMethodEffectSchema,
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
    if (capabilities.has("workspace.write") && !capabilities.has("workspace.read")) {
      context.addIssue({
        code: "custom",
        message: "workspace.write requires workspace.read because the method must inspect the files it changes.",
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

/** The only authoritative th-mini-app manifest; frontend and backend are file trees. */
export const ThMiniAppManifestSchema = z
  .object({
    schemaVersion: z.literal(TH_MINI_APP_PACKAGE_SCHEMA_VERSION),
    kind: z.literal("th-mini-app"),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    frontend: ThMiniAppFrontendConfigSchema,
    backend: ThMiniAppBackendConfigSchema.optional(),
  })
  .strict();
export type ThMiniAppManifest = z.infer<typeof ThMiniAppManifestSchema>;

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
    /** Project directory containing th-mini-app.json, frontend/, and optional backend/. */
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

export function backendMethodDirectory(backend: ThMiniAppBackendConfig) {
  return backend.methods.map((method) => ({ ...method, capabilities: [...method.capabilities] }));
}

export function isSupportedBackendAbi(abiVersion: number, supported: readonly number[] = [TH_MINI_APP_BACKEND_ABI_VERSION]) {
  return supported.includes(abiVersion);
}

export { TH_MINI_APP_MANIFEST_FILE };
