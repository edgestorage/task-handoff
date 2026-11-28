import { z } from "zod";

export const MINI_APP_PROTOCOL_VERSION = "2026-11-28";
export const MINI_APP_PACKAGE_SCHEMA_VERSION = 1;
export const MINI_APP_BACKEND_ABI_VERSION = 1;
export const MINI_APP_MANIFEST_FILE = "mini-app.json";
export const MINI_APP_MAX_METHODS = 128;
export const MINI_APP_MAX_FRONTEND_PAGES = 128;
export const MINI_APP_MAX_INPUT_BYTES = 1024 * 1024;
export const MINI_APP_DEFAULT_TIMEOUT_MS = 30_000;
export const MINI_APP_MAX_TIMEOUT_MS = 5 * 60_000;
export const MINI_APP_DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
export const MINI_APP_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
export const MINI_APP_MAX_PACKAGE_FILES = 10_000;
export const MINI_APP_MAX_PACKAGE_FILE_BYTES = 64 * 1024 * 1024;
export const MINI_APP_MAX_PACKAGE_BYTES = 512 * 1024 * 1024;

export const MiniAppIdSchema = z.string().trim().min(1).max(160);
export const MiniAppRevisionSchema = z.number().int().positive();
export const MiniAppRequestIdSchema = z.string().trim().min(1).max(160);
export const MiniAppClientRequestIdSchema = z.string().trim().min(1).max(160);
export const MiniAppDigestSchema = z
  .string()
  .regex(/^sha256:[a-f0-9]{64}$/, "Digest must be sha256:<64 lowercase hex characters>.");
export const MiniAppProviderIdSchema = z.string().trim().min(1).max(120).regex(/^[a-z0-9][a-z0-9._-]*$/);
export const MiniAppMethodIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/, "Method IDs use lowercase letters, digits, dots, underscores, or dashes.");

export const MiniAppCapabilitySchema = z.enum([
  "storage",
  "workspace.read",
  "workspace.write",
  "http.fetch",
  "ai",
]);
export type MiniAppCapability = z.infer<typeof MiniAppCapabilitySchema>;
export const MINI_APP_CAPABILITIES = MiniAppCapabilitySchema.options;

export const MiniAppMethodEffectSchema = z.enum(["read", "write"]);
export type MiniAppMethodEffect = z.infer<typeof MiniAppMethodEffectSchema>;

export const MiniAppEngineIdSchema = z.string().trim().min(1).max(40).regex(/^[a-z][a-z0-9._-]*$/);
export type MiniAppEngineId = z.infer<typeof MiniAppEngineIdSchema>;

export const MiniAppJsonSchemaSchema = z.record(z.string(), z.unknown());
export type MiniAppJsonSchema = z.infer<typeof MiniAppJsonSchemaSchema>;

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
export function compileMiniAppJsonSchema(input: MiniAppJsonSchema): z.ZodType {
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

export function assertValidMiniAppJsonSchema(input: miniAppJsonSchemaInput): MiniAppJsonSchema {
  const parsed = MiniAppJsonSchemaSchema.parse(input);
  compileMiniAppJsonSchema(parsed);
  return parsed;
}

type miniAppJsonSchemaInput = unknown;

/**
 * Paired comparison helper for capability lists. Input order is intentionally
 * ignored because manifest arrays are sets, not execution order.
 */
export function sameMiniAppCapabilities(
  left: readonly MiniAppCapability[],
  right: readonly MiniAppCapability[],
): boolean {
  if (left.length !== right.length) return false;
  const values = new Set(left);
  return right.every((capability) => values.has(capability));
}

export function isSafeMiniAppPackagePath(value: string): boolean {
  if (!value || value.length > 1024 || value.includes("\0") || value.includes("\\")) return false;
  if (value.startsWith("/") || /^[a-zA-Z]:/.test(value)) return false;
  return value.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

export const MiniAppPackagePathSchema = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .refine(isSafeMiniAppPackagePath, "Path must be a package-relative POSIX path without . or .. segments.");

export function miniAppJsonByteLength(value: unknown): number {
  const serialized = JSON.stringify(value);
  return serialized === undefined ? 0 : new TextEncoder().encode(serialized).byteLength;
}

export function canonicalMiniAppJson(value: unknown): string {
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
