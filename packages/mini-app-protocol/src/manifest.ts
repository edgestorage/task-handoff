import { z } from "zod";
import {
  MINI_APP_BACKEND_ABI_VERSION,
  MINI_APP_DEFAULT_MAX_OUTPUT_BYTES,
  MINI_APP_DEFAULT_TIMEOUT_MS,
  MINI_APP_MANIFEST_FILE,
  MINI_APP_MAX_FRONTEND_PAGES,
  MINI_APP_MAX_METHODS,
  MINI_APP_MAX_OUTPUT_BYTES,
  MINI_APP_MAX_TIMEOUT_MS,
  MINI_APP_PACKAGE_SCHEMA_VERSION,
  MiniAppCapabilitySchema,
  MiniAppDigestSchema,
  MiniAppEngineIdSchema,
  MiniAppIdSchema,
  MiniAppJsonSchemaSchema,
  MiniAppMethodEffectSchema,
  MiniAppMethodIdSchema,
  MiniAppPackagePathSchema,
  MiniAppRevisionSchema,
  assertValidMiniAppJsonSchema,
  isSafeMiniAppPackagePath,
  type MiniAppCapability,
} from "./common.ts";

export const MiniAppHostRequirementsSchema = z
  .object({
    safeArea: z.boolean().optional(),
    minWidth: z.number().int().positive().max(16_384).optional(),
    minHeight: z.number().int().positive().max(16_384).optional(),
  })
  .strict();
export type MiniAppHostRequirements = z.infer<typeof MiniAppHostRequirementsSchema>;

/**
 * Reserved page descriptor for a future host-managed multi-page frontend.
 * Current hosts still load only `entry` and ignore this catalog.
 */
export const MiniAppFrontendPageSchema = z
  .object({
    path: MiniAppPackagePathSchema,
  })
  .strict();
export type MiniAppFrontendPage = z.infer<typeof MiniAppFrontendPageSchema>;

/**
 * Frontend runtime configuration. It intentionally contains no backend
 * implementation contract.
 */
export const MiniAppFrontendConfigSchema = z
  .object({
    entry: MiniAppPackagePathSchema,
    renderer: z.literal("web"),
    host: MiniAppHostRequirementsSchema.optional(),
    pages: z.array(MiniAppFrontendPageSchema).min(1).max(MINI_APP_MAX_FRONTEND_PAGES).optional(),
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
export type MiniAppFrontendConfig = z.infer<typeof MiniAppFrontendConfigSchema>;

export const MiniAppNodeDependencySchema = z
  .object({
    /** The module specifier used by backend source, for diagnostics and validation. */
    specifier: z.string().trim().min(1).max(240),
    /** Package-relative directory containing the dependency. */
    path: MiniAppPackagePathSchema,
  })
  .strict();
export type MiniAppNodeDependency = z.infer<typeof MiniAppNodeDependencySchema>;

export const MiniAppNodeRuntimeSchema = z
  .object({
    /** A semver range evaluated against the host's fixed Node executable. */
    versionRange: z.string().trim().min(1).max(240),
    dependencies: z.array(MiniAppNodeDependencySchema).max(512).default([]),
  })
  .strict();
export type MiniAppNodeRuntime = z.infer<typeof MiniAppNodeRuntimeSchema>;

export const MiniAppBackendRuntimeSchema = z
  .object({
    engine: MiniAppEngineIdSchema,
    abiVersion: z.number().int().positive().max(1_000_000),
    entry: MiniAppPackagePathSchema,
    node: MiniAppNodeRuntimeSchema.optional(),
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
export type MiniAppBackendRuntime = z.infer<typeof MiniAppBackendRuntimeSchema>;

export const MiniAppBackendMethodSchema = z
  .object({
    id: MiniAppMethodIdSchema,
    inputSchema: MiniAppJsonSchemaSchema,
    outputSchema: MiniAppJsonSchemaSchema,
    effect: MiniAppMethodEffectSchema,
    capabilities: z.array(MiniAppCapabilitySchema).max(16).default([]),
    idempotent: z.boolean().default(false),
    timeoutMs: z.number().int().positive().max(MINI_APP_MAX_TIMEOUT_MS).default(MINI_APP_DEFAULT_TIMEOUT_MS),
    maxOutputBytes: z.number().int().positive().max(MINI_APP_MAX_OUTPUT_BYTES).default(MINI_APP_DEFAULT_MAX_OUTPUT_BYTES),
  })
  .strict()
  .superRefine((method, context) => {
    const capabilities = new Set<MiniAppCapability>();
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
      assertValidMiniAppJsonSchema(method.inputSchema);
      assertValidMiniAppJsonSchema(method.outputSchema);
    } catch (error) {
      context.addIssue({
        code: "custom",
        message: error instanceof Error ? error.message : String(error),
        path: ["inputSchema"],
      });
    }
  });
export type MiniAppBackendMethod = z.infer<typeof MiniAppBackendMethodSchema>;

export const MiniAppBackendConfigSchema = z
  .object({
    runtime: MiniAppBackendRuntimeSchema,
    methods: z.array(MiniAppBackendMethodSchema).max(MINI_APP_MAX_METHODS),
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
export type MiniAppBackendConfig = z.infer<typeof MiniAppBackendConfigSchema>;

/** The only authoritative mini-app manifest; frontend and backend are file trees. */
export const MiniAppManifestSchema = z
  .object({
    schemaVersion: z.literal(MINI_APP_PACKAGE_SCHEMA_VERSION),
    kind: z.literal("mini-app"),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    frontend: MiniAppFrontendConfigSchema,
    backend: MiniAppBackendConfigSchema.optional(),
  })
  .strict();
export type MiniAppManifest = z.infer<typeof MiniAppManifestSchema>;

export const MiniAppArtifactKindSchema = z.enum(["frontend", "backend"]);
export type MiniAppArtifactKind = z.infer<typeof MiniAppArtifactKindSchema>;

export const MiniAppArtifactRefSchema = z
  .object({
    kind: MiniAppArtifactKindSchema,
    digest: MiniAppDigestSchema,
    sizeBytes: z.number().int().nonnegative(),
    fileCount: z.number().int().positive(),
  })
  .strict();
export type MiniAppArtifactRef = z.infer<typeof MiniAppArtifactRefSchema>;

export const MiniAppFrontendArtifactRefSchema = MiniAppArtifactRefSchema.extend({ kind: z.literal("frontend") }).strict();
export const MiniAppBackendArtifactRefSchema = MiniAppArtifactRefSchema.extend({ kind: z.literal("backend") }).strict();
export type MiniAppFrontendArtifactRef = z.infer<typeof MiniAppFrontendArtifactRefSchema>;
export type MiniAppBackendArtifactRef = z.infer<typeof MiniAppBackendArtifactRefSchema>;

export const MiniAppArtifactFileSchema = z
  .object({
    path: MiniAppPackagePathSchema,
    sizeBytes: z.number().int().nonnegative(),
    digest: MiniAppDigestSchema,
  })
  .strict();
export type MiniAppArtifactFile = z.infer<typeof MiniAppArtifactFileSchema>;

export const MiniAppFrontendDeliverySchema = z
  .object({
    ref: MiniAppFrontendArtifactRefSchema,
    entry: MiniAppPackagePathSchema,
    files: z.array(MiniAppArtifactFileSchema),
  })
  .strict();
export type MiniAppFrontendDelivery = z.infer<typeof MiniAppFrontendDeliverySchema>;

/** Public frontend expectation. Backend digests are resolved exclusively by the host. */
export const MiniAppFrontendFileExpectationSchema = z
  .object({
    revision: MiniAppRevisionSchema,
    digest: MiniAppDigestSchema,
  })
  .strict();
export type MiniAppFrontendFileExpectation = z.infer<typeof MiniAppFrontendFileExpectationSchema>;

/** Server-side revision binding. This object must never be projected to a client. */
export const MiniAppAppRevisionBindingSchema = z
  .object({
    revision: MiniAppRevisionSchema,
    manifestDigest: MiniAppDigestSchema,
    frontend: MiniAppFrontendArtifactRefSchema,
    backend: MiniAppBackendArtifactRefSchema.optional(),
  })
  .strict();
export type MiniAppAppRevisionBinding = z.infer<typeof MiniAppAppRevisionBindingSchema>;

export const MiniAppPackageErrorCodeSchema = z.enum([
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
export type MiniAppPackageErrorCode = z.infer<typeof MiniAppPackageErrorCodeSchema>;

export const MiniAppPackageErrorSchema = z
  .object({
    code: MiniAppPackageErrorCodeSchema,
    message: z.string().trim().min(1).max(4000),
    path: z.string().max(1024).optional(),
  })
  .strict();
export type MiniAppPackageError = z.infer<typeof MiniAppPackageErrorSchema>;

export const MiniAppPackageGcInputSchema = z
  .object({
    liveManifestDigests: z.array(MiniAppDigestSchema).max(100_000),
    liveFrontendDigests: z.array(MiniAppDigestSchema).max(100_000),
    liveBackendDigests: z.array(MiniAppDigestSchema).max(100_000),
    minimumAgeMs: z.number().int().nonnegative().max(7 * 24 * 60 * 60 * 1_000).default(10 * 60_000),
  })
  .strict();
export type MiniAppPackageGcInput = z.infer<typeof MiniAppPackageGcInputSchema>;

export const MiniAppPackageGcResultSchema = z
  .object({
    removedManifestDigests: z.array(MiniAppDigestSchema),
    removedFrontendDigests: z.array(MiniAppDigestSchema),
    removedBackendDigests: z.array(MiniAppDigestSchema),
    skippedRecent: z.number().int().nonnegative(),
  })
  .strict();
export type MiniAppPackageGcResult = z.infer<typeof MiniAppPackageGcResultSchema>;

export const MiniAppPackageSourceSchema = z
  .object({
    /** Project directory containing mini-app.json, frontend/, and optional backend/. */
    projectPath: z.string().trim().min(1).max(4096),
  })
  .strict();
export type MiniAppPackageSource = z.infer<typeof MiniAppPackageSourceSchema>;

export const MiniAppOpenInputSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(160),
    expectedRevision: MiniAppRevisionSchema,
    frontendDigest: MiniAppDigestSchema,
  })
  .strict();
export type MiniAppOpenInput = z.infer<typeof MiniAppOpenInputSchema>;

export const MiniAppAppIdSchema = MiniAppIdSchema;

export function parseMiniAppManifest(input: unknown): MiniAppManifest {
  return MiniAppManifestSchema.parse(input);
}

export function bindMiniAppRevision(input: {
  revision: number;
  manifestDigest: string;
  frontend: MiniAppArtifactRef;
  backend?: MiniAppArtifactRef;
}): MiniAppAppRevisionBinding {
  return MiniAppAppRevisionBindingSchema.parse(input);
}

export function backendMethodDirectory(backend: MiniAppBackendConfig) {
  return backend.methods.map((method) => ({ ...method, capabilities: [...method.capabilities] }));
}

export function isSupportedBackendAbi(abiVersion: number, supported: readonly number[] = [MINI_APP_BACKEND_ABI_VERSION]) {
  return supported.includes(abiVersion);
}

export { MINI_APP_MANIFEST_FILE };
