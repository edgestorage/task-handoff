import fs from "node:fs";
import path from "node:path";
import {
  AiSessionReferenceSchema,
  type AiSessionReference,
  type AiSessionStatus,
} from "@task-handoff/protocol/ai-sessions";

export type AiSessionWorkspaceReference = Extract<AiSessionReference, { kind: "file" | "directory" }>;
export type AiSessionStructuredReference = Exclude<AiSessionReference, AiSessionWorkspaceReference>;
export type AiSessionResolvedReference = AiSessionStructuredReference | (AiSessionWorkspaceReference & {
  /** Canonical target path used only for provider-native projections. */
  absolutePath: string;
});

export function isAiSessionWorkspaceReference(
  reference: AiSessionResolvedReference,
): reference is AiSessionWorkspaceReference & { absolutePath: string } {
  return reference.kind === "file" || reference.kind === "directory";
}

export function structuredAiSessionReferences(references: AiSessionResolvedReference[]) {
  return references.filter((reference): reference is AiSessionStructuredReference => !isAiSessionWorkspaceReference(reference));
}

export function workspaceAiSessionReferences(references: AiSessionResolvedReference[]) {
  return references.filter((reference): reference is AiSessionWorkspaceReference & { absolutePath: string } => isAiSessionWorkspaceReference(reference));
}

export function structuredReferenceKey(reference: Pick<AiSessionReference, "kind" | "path">) {
  return `${reference.kind}\u0000${reference.path}`;
}

export function assertStructuredReferenceKinds(
  agent: string,
  references: readonly AiSessionResolvedReference[],
  allowed: ReadonlySet<AiSessionStructuredReference["kind"]>,
) {
  for (const reference of structuredAiSessionReferences([...references])) {
    if (!allowed.has(reference.kind)) {
      throw referenceError(
        "AI_SESSION_REFERENCES_UNSUPPORTED",
        `${agent} sessions do not support ${reference.kind} references.`,
        400,
      );
    }
  }
}

export function assertStructuredReferencesAvailable(
  agent: string,
  references: readonly AiSessionResolvedReference[],
  catalog: { candidates: readonly Pick<AiSessionReference, "kind" | "path">[] },
) {
  const structured = structuredAiSessionReferences([...references]);
  if (!structured.length) return;
  const available = new Set(catalog.candidates.map((candidate) => structuredReferenceKey(candidate)));
  for (const reference of structured) {
    if (!available.has(structuredReferenceKey(reference))) {
      throw referenceError(
        "AI_SESSION_REFERENCE_UNAVAILABLE",
        `${reference.kind} reference is not available in the current ${agent} session: ${reference.name}`,
        409,
      );
    }
  }
}

export function resolveAiSessionReferences(
  session: Pick<AiSessionStatus, "agent" | "cwd">,
  references: readonly AiSessionReference[] = [],
  options: { allowStructured?: boolean } = {},
): AiSessionResolvedReference[] {
  const parsed = references.map((reference) => {
    const result = AiSessionReferenceSchema.safeParse(reference);
    if (!result.success) {
      throw referenceError(
        "AI_SESSION_REFERENCE_INVALID",
        result.error.issues[0]?.message || "AI session reference is invalid.",
        400,
      );
    }
    return result.data;
  });
  if (options.allowStructured === false && parsed.some((reference) => reference.kind === "skill" || reference.kind === "app" || reference.kind === "plugin")) {
    throw referenceError(
      "AI_SESSION_REFERENCES_UNSUPPORTED",
      `${session.agent} sessions do not support structured skill, app, or plugin references.`,
      400,
    );
  }

  const seen = new Set<string>();
  const resolved: AiSessionResolvedReference[] = [];
  for (const reference of parsed) {
    const key = `${reference.kind}\u0000${reference.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (reference.kind === "file" || reference.kind === "directory") {
      resolved.push({ ...reference, absolutePath: resolveWorkspaceReference(session, reference) });
    } else {
      resolved.push(reference);
    }
  }
  return resolved;
}

export function appendAiSessionReferencePaths(
  message: string,
  references: readonly AiSessionResolvedReference[],
) {
  const lines = workspaceAiSessionReferences([...references]).map((reference) =>
    `${reference.kind === "file" ? "文件" : "目录"}路径：${reference.path}`
  );
  if (!lines.length) return message;
  return [message.trim(), lines.join("\n")].filter(Boolean).join("\n\n");
}

function resolveWorkspaceReference(
  session: Pick<AiSessionStatus, "cwd">,
  reference: AiSessionWorkspaceReference,
) {
  if (!session.cwd || !path.isAbsolute(session.cwd)) {
      throw referenceError("AI_SESSION_CWD_NOT_FOUND", "AI session has no accessible working directory.", 409);
  }
  const root = canonicalPath(session.cwd, "AI_SESSION_CWD_NOT_FOUND", "AI session working directory does not exist.");
  if (!fs.statSync(root).isDirectory()) {
    throw referenceError("AI_SESSION_CWD_INVALID", "AI session working directory is not a directory.", 409);
  }
  const candidate = path.resolve(root, reference.path);
  const relative = path.relative(root, candidate);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw referenceError(
      "AI_SESSION_REFERENCE_PATH_INVALID",
      `Workspace reference is outside the AI session cwd: ${reference.path}`,
      400,
    );
  }
  const canonical = canonicalPath(candidate, "AI_SESSION_REFERENCE_UNAVAILABLE", `Workspace reference does not exist: ${reference.path}`);
  const canonicalRelative = path.relative(root, canonical);
  if (canonicalRelative === ".." || canonicalRelative.startsWith(`..${path.sep}`) || path.isAbsolute(canonicalRelative)) {
    throw referenceError(
      "AI_SESSION_REFERENCE_PATH_INVALID",
      `Workspace reference resolves outside the AI session cwd: ${reference.path}`,
      400,
    );
  }
  const stat = fs.statSync(canonical);
  const expected = reference.kind === "file" ? stat.isFile() : stat.isDirectory();
  if (!expected) {
    throw referenceError(
      "AI_SESSION_REFERENCE_UNAVAILABLE",
      `${reference.kind} reference points to the wrong workspace entry type: ${reference.name}`,
      409,
    );
  }
  return canonical;
}

function canonicalPath(value: string, code: string, message: string) {
  try {
    return fs.realpathSync(value);
  } catch {
    throw referenceError(code, `${message} ${value}`, 409);
  }
}

function referenceError(code: string, message: string, statusCode: number) {
  const error = new Error(message) as Error & { code: string; statusCode: number };
  error.code = code;
  error.statusCode = statusCode;
  return error;
}
