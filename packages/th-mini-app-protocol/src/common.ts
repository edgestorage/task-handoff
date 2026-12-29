import { z } from "zod";

export const TH_MINI_APP_PROTOCOL_VERSION = "2026-11-28";
export const TH_MINI_APP_PACKAGE_SCHEMA_VERSION = 1;
export const TH_MINI_APP_BACKEND_ABI_VERSION = 1;
export const TH_MINI_APP_MANIFEST_FILE = "th-mini-app.json";
export const TH_MINI_APP_MAX_METHODS = 128;
export const TH_MINI_APP_MAX_FRONTEND_PAGES = 128;
export const TH_MINI_APP_DEFAULT_WIDGET_MIN_HEIGHT = 200;
export const TH_MINI_APP_DEFAULT_WIDGET_HEIGHT = 360;
export const TH_MINI_APP_DEFAULT_WIDGET_MAX_HEIGHT = 720;
export const TH_MINI_APP_MAX_WIDGET_HEIGHT = 1_200;
export const TH_MINI_APP_MAX_INPUT_BYTES = 1024 * 1024;
export const TH_MINI_APP_DEFAULT_TIMEOUT_MS = 30_000;
export const TH_MINI_APP_MAX_TIMEOUT_MS = 5 * 60_000;
export const TH_MINI_APP_DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
export const TH_MINI_APP_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
export const TH_MINI_APP_MAX_PACKAGE_FILES = 10_000;
export const TH_MINI_APP_MAX_PACKAGE_FILE_BYTES = 64 * 1024 * 1024;
export const TH_MINI_APP_MAX_PACKAGE_BYTES = 512 * 1024 * 1024;

export const ThMiniAppIdSchema = z.string().trim().min(1).max(160);
export const ThMiniAppRevisionSchema = z.number().int().positive();
export const ThMiniAppRequestIdSchema = z.string().trim().min(1).max(160);
export const ThMiniAppClientRequestIdSchema = z.string().trim().min(1).max(160);

/**
 * Canonical SemVer 2.0.0. The store uses SemVer only for identity, ordering
 * and downgrade checks; it does not implement ranges or dependency solving.
 */
export const TH_MINI_APP_SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
export const ThMiniAppSemVerSchema = z
  .string()
  .max(128)
  .regex(TH_MINI_APP_SEMVER_PATTERN, "Version must be a canonical SemVer 2.0.0 version.");
export type ThMiniAppSemVer = z.infer<typeof ThMiniAppSemVerSchema>;

export type ParsedThMiniAppSemVer = {
  major: bigint;
  minor: bigint;
  patch: bigint;
  prerelease: string[];
  build: string[];
};

export function parseThMiniAppSemVer(value: string): ParsedThMiniAppSemVer {
  const parsed = ThMiniAppSemVerSchema.parse(value);
  const match = TH_MINI_APP_SEMVER_PATTERN.exec(parsed);
  if (!match) throw new Error(`Invalid SemVer 2.0.0 version: ${value}`);
  return {
    major: BigInt(match[1]),
    minor: BigInt(match[2]),
    patch: BigInt(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
    build: match[5] ? match[5].split(".") : [],
  };
}

function compareSemVerIdentifiers(left: string, right: string): number {
  if (left === right) return 0;
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) {
    const leftValue = BigInt(left);
    const rightValue = BigInt(right);
    return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
  }
  if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
  return left < right ? -1 : 1;
}

/** Returns the SemVer 2.0.0 precedence comparison; build metadata is ignored. */
export function compareThMiniAppSemVer(left: string, right: string): number {
  const a = parseThMiniAppSemVer(left);
  const b = parseThMiniAppSemVer(right);
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  if (!a.prerelease.length && !b.prerelease.length) return 0;
  if (!a.prerelease.length) return 1;
  if (!b.prerelease.length) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftIdentifier = a.prerelease[index];
    const rightIdentifier = b.prerelease[index];
    if (leftIdentifier === undefined) return -1;
    if (rightIdentifier === undefined) return 1;
    const compared = compareSemVerIdentifiers(leftIdentifier, rightIdentifier);
    if (compared !== 0) return compared;
  }
  return 0;
}

export const ThMiniAppDigestSchema = z
  .string()
  .regex(/^sha256:[a-f0-9]{64}$/, "Digest must be sha256:<64 lowercase hex characters>.");
export const ThMiniAppProviderIdSchema = z.string().trim().min(1).max(120).regex(/^[a-z0-9][a-z0-9._-]*$/);
export const ThMiniAppMethodIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/, "Method IDs use lowercase letters, digits, dots, underscores, or dashes.");

/** MCP-compatible public tool name; backend tools use a valid method ID as their name. */
export const ThMiniAppAgentToolNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "Tool names use letters, digits, dots, underscores, or dashes.");

export const ThMiniAppCapabilitySchema = z.enum([
  "storage",
  "workspace.read",
  "workspace.write",
  "http.fetch",
  "ai",
]);
export type ThMiniAppCapability = z.infer<typeof ThMiniAppCapabilitySchema>;
export const TH_MINI_APP_CAPABILITIES = ThMiniAppCapabilitySchema.options;

export const ThMiniAppMethodEffectSchema = z.enum(["read", "write"]);
export type ThMiniAppMethodEffect = z.infer<typeof ThMiniAppMethodEffectSchema>;

export const ThMiniAppEngineIdSchema = z.string().trim().min(1).max(40).regex(/^[a-z][a-z0-9._-]*$/);
export type ThMiniAppEngineId = z.infer<typeof ThMiniAppEngineIdSchema>;

export const ThMiniAppJsonSchemaSchema = z.record(z.string(), z.unknown());
export type ThMiniAppJsonSchema = z.infer<typeof ThMiniAppJsonSchemaSchema>;

const compiledSchemaCache = new WeakMap<object, z.ZodType>();
const MAX_SCHEMA_DEPTH = 64;

function assertJsonCompatible(value: unknown, depth = 0): void {
  if (depth > MAX_SCHEMA_DEPTH) throw new Error("JSON Schema exceeds the supported nesting depth.");
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("JSON Schema contains a non-finite number.");
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) assertJsonCompatible(item, depth + 1);
    return;
  }
  if (typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) throw new Error(`JSON Schema field ${JSON.stringify(key)} is undefined.`);
      assertJsonCompatible(item, depth + 1);
    }
    return;
  }
  throw new Error("JSON Schema contains a non-JSON value.");
}

/** Compiles a JSON Schema once so callers cannot mutate runtime validation behavior. */
export function compileThMiniAppJsonSchema(input: ThMiniAppJsonSchema): z.ZodType {
  const cached = compiledSchemaCache.get(input);
  if (cached) return cached;
  assertJsonCompatible(input);
  let compiled: z.ZodType;
  try {
    compiled = z.fromJSONSchema(input as Parameters<typeof z.fromJSONSchema>[0]);
  } catch (error) {
    throw new Error(`Invalid JSON Schema: ${error instanceof Error ? error.message : String(error)}`);
  }
  compiledSchemaCache.set(input, compiled);
  return compiled;
}

export function assertValidThMiniAppJsonSchema(input: thMiniAppJsonSchemaInput): ThMiniAppJsonSchema {
  const parsed = ThMiniAppJsonSchemaSchema.parse(input);
  compileThMiniAppJsonSchema(parsed);
  return parsed;
}

type thMiniAppJsonSchemaInput = unknown;

/**
 * Paired comparison helper for capability lists. Input order is intentionally
 * ignored because manifest arrays are sets, not execution order.
 */
export function sameThMiniAppCapabilities(
  left: readonly ThMiniAppCapability[],
  right: readonly ThMiniAppCapability[],
): boolean {
  if (left.length !== right.length) return false;
  const values = new Set(left);
  return right.every((capability) => values.has(capability));
}

export function isSafeThMiniAppPackagePath(value: string): boolean {
  if (!value || value.length > 1024 || value.includes("\0") || value.includes("\\")) return false;
  if (value.startsWith("/") || /^[a-zA-Z]:/.test(value)) return false;
  return value.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

export const ThMiniAppPackagePathSchema = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .refine(isSafeThMiniAppPackagePath, "Path must be a package-relative POSIX path without . or .. segments.");

export function thMiniAppJsonByteLength(value: unknown): number {
  const serialized = JSON.stringify(value);
  return serialized === undefined ? 0 : new TextEncoder().encode(serialized).byteLength;
}

export function canonicalThMiniAppJson(value: unknown): string {
  const normalize = (candidate: unknown): unknown => {
    if (Array.isArray(candidate)) return candidate.map(normalize);
    if (candidate && typeof candidate === "object") {
      return Object.fromEntries(
        Object.entries(candidate as Record<string, unknown>)
          .filter(([, item]) => item !== undefined)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, item]) => [key, normalize(item)]),
      );
    }
    return candidate;
  };
  return JSON.stringify(normalize(value));
}
