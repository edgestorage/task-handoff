import fs from "node:fs";
import path from "node:path";
import {
  InstanceFileAccessScopeSchema,
  type InstanceFileAccessScope,
} from "@task-handoff/protocol/control-plane";

export const DEFAULT_RUNTIME_FILE_ACCESS_SCOPE: InstanceFileAccessScope = { mode: "unrestricted" };

export class RuntimePathError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = "RuntimePathError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function privateConfigFilePath(env: NodeJS.ProcessEnv) {
  return env.TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH?.trim() || "";
}

function readPrivateConfigScope(env: NodeJS.ProcessEnv): InstanceFileAccessScope | undefined {
  // The private config file is the live authority: node-agent rewrites it when
  // the instance setting changes, so long-running instances pick up the new
  // scope without a restart. The projected environment remains the fallback.
  const filePath = privateConfigFilePath(env);
  if (filePath && fs.existsSync(filePath)) {
    try {
      const root = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
      const parsed = InstanceFileAccessScopeSchema.safeParse(root.fileAccessScope);
      if (parsed.success) return parsed.data;
    } catch {
      // Fall through to the environment projection.
    }
  }
  const projected = env.TASK_HANDOFF_PRIVATE_FILE_ACCESS_SCOPE_JSON;
  if (projected !== undefined) {
    try {
      return InstanceFileAccessScopeSchema.parse(JSON.parse(projected));
    } catch {
      return DEFAULT_RUNTIME_FILE_ACCESS_SCOPE;
    }
  }
  return undefined;
}

export function instanceFileAccessScope(env: NodeJS.ProcessEnv = process.env): InstanceFileAccessScope {
  // The option is hidden until its settings surface and runtime behavior are
  // ready. A stale private config must not activate it in the meantime.
  if (env.TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED !== "1") return DEFAULT_RUNTIME_FILE_ACCESS_SCOPE;
  return readPrivateConfigScope(env) ?? DEFAULT_RUNTIME_FILE_ACCESS_SCOPE;
}

export function instanceWorkspaceRoot(env: NodeJS.ProcessEnv = process.env) {
  return path.resolve(env.TASK_HANDOFF_WORKSPACE || env.WORKSPACE || "/workspace");
}

/** The roots a product file surface may read and write. Empty means the whole instance runtime filesystem. */
export function instanceFileAccessRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const scope = instanceFileAccessScope(env);
  if (scope.mode === "instance-directory") return [realPathOrSelf(instanceWorkspaceRoot(env))];
  return [];
}

export function instanceFileAccessBoundaryRoot(env: NodeJS.ProcessEnv = process.env) {
  const roots = instanceFileAccessRoots(env);
  if (roots.length) return roots[0];
  const workspace = path.parse(path.resolve(instanceWorkspaceRoot(env))).root;
  return workspace || path.sep;
}

export function assertRuntimePathInput(input: string) {
  if (typeof input !== "string" || !input.trim()) {
    throw new RuntimePathError("RUNTIME_PATH_REQUIRED", "A runtime path is required.", 400);
  }
  if (input.length > 4_096) {
    throw new RuntimePathError("RUNTIME_PATH_TOO_LONG", "The runtime path is too long.", 400);
  }
  if (input.includes("\0")) {
    throw new RuntimePathError("RUNTIME_PATH_INVALID", "The runtime path contains an invalid character.", 400);
  }
  return input;
}

/** Accept POSIX-style Windows drive aliases such as `/C:/Users/me` on Windows runtimes. */
export function normalizeRuntimePathInput(input: string, platform: NodeJS.Platform = process.platform) {
  if (platform !== "win32") return input;
  const driveAlias = /^\/([a-z]:)(?=[\\/]|$)/i.exec(input);
  if (driveAlias) {
    const rest = input.slice(driveAlias[0].length);
    return `${driveAlias[1]}${rest || "/"}`;
  }
  if (/^[a-z]:$/i.test(input)) return `${input}/`;
  return input;
}

/**
 * Resolve a product runtime path against the caller's authoritative base.
 * Existing targets are canonicalized; missing targets canonicalize the nearest
 * existing ancestor so symlinked parent directories cannot escape the scope.
 */
export function resolveRuntimePath(
  input: string,
  options: {
    base?: string;
    scope?: InstanceFileAccessScope;
    mustExist?: boolean;
    env?: NodeJS.ProcessEnv;
  } = {},
) {
  const raw = normalizeRuntimePathInput(assertRuntimePathInput(input));
  const env = options.env ?? process.env;
  const base = realPathOrSelf(path.resolve(options.base ?? instanceWorkspaceRoot(env)));
  const lexical = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(base, raw);
  const canonical = canonicalizeTarget(lexical, options.mustExist === true);
  const scope = options.scope ?? instanceFileAccessScope(env);
  if (scope.mode === "instance-directory") {
    const root = realPathOrSelf(instanceWorkspaceRoot(env));
    if (!pathWithin(root, canonical)) {
      throw new RuntimePathError(
        "RUNTIME_PATH_SCOPE_DENIED",
        "Runtime path is outside the permitted instance file access scope.",
        403,
      );
    }
  }
  return canonical;
}

export function canonicalizeTarget(lexical: string, mustExist = false) {
  if (mustExist) {
    try {
      return fs.realpathSync(lexical);
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
      if (code === "ENOENT") throw new RuntimePathError("RUNTIME_PATH_NOT_FOUND", "Runtime path does not exist.", 404);
      throw new RuntimePathError("RUNTIME_PATH_INACCESSIBLE", "Runtime path is not accessible.", 403);
    }
  }
  if (fs.existsSync(lexical)) return realPathOrSelf(lexical);
  const segments: string[] = [];
  let current = lexical;
  for (;;) {
    const parent = path.dirname(current);
    if (parent === current) return lexical;
    segments.unshift(path.basename(current));
    current = parent;
    if (fs.existsSync(current)) return path.join(realPathOrSelf(current), ...segments);
  }
}

export function realPathOrSelf(candidate: string) {
  try {
    return fs.realpathSync(candidate);
  } catch {
    return candidate;
  }
}

export function pathWithin(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}
