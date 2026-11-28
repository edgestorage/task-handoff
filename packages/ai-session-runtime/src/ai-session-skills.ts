import fs from "node:fs";
import path from "node:path";
import {
  AI_SESSION_MENTION_DESCRIPTION_MAX_LENGTH,
  AiSessionMentionCatalogSchema,
  type AiSessionMentionCandidate,
  type AiSessionMentionCatalog,
  type AiSessionMentionDiagnostic,
  type AiSessionStatus,
} from "@task-handoff/protocol/ai-sessions";
import { aiSessionControlError } from "./ai-session-control";
import type { AiSessionStructuredMentionSource } from "./ai-session-mentions";
import {
  structuredAiSessionReferences,
  structuredReferenceKey,
  type AiSessionResolvedReference,
} from "./ai-session-references";

const MAX_SKILLS = 1000;
const MAX_SKILL_BYTES = 1024 * 1024;
const MAX_SKILL_SCAN_DEPTH = 12;
const SKILL_INVOCATION_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export function isSkillInvocationName(value: string) {
  return SKILL_INVOCATION_NAME.test(value);
}

export type SkillRoot = {
  path: string;
  /** Earlier roots win when two skills declare the same invocation name. */
  priority: number;
};

export function claudeSkillRoots(cwd: string, env: NodeJS.ProcessEnv = process.env): SkillRoot[] {
  const home = env.HOME?.trim();
  const configuredClaudeDir = env.CLAUDE_CONFIG_DIR?.trim();
  const roots: Array<{ path: string; priority: number }> = [
    { path: path.join(cwd, ".claude", "skills"), priority: 0 },
    { path: path.join(cwd, ".agents", "skills"), priority: 1 },
    { path: path.join(cwd, ".cursor", "skills"), priority: 2 },
  ];
  const userClaudeDir = configuredClaudeDir || (home ? path.join(home, ".claude") : undefined);
  if (userClaudeDir) roots.push({ path: path.join(userClaudeDir, "skills"), priority: 3 });
  if (home) {
    roots.push({ path: path.join(home, ".agents", "skills"), priority: 4 });
    roots.push({ path: path.join(home, ".cursor", "skills"), priority: 5 });
  }
  const seen = new Set<string>();
  return roots.filter((root) => {
    const resolved = path.resolve(root.path);
    if (seen.has(resolved)) return false;
    seen.add(resolved);
    return true;
  });
}

export class FilesystemSkillMentionSource implements AiSessionStructuredMentionSource {
  constructor(
    private readonly roots: (session: AiSessionStatus) => readonly SkillRoot[],
  ) {}

  async catalog(session: AiSessionStatus): Promise<AiSessionMentionCatalog> {
    const cwd = skillWorkspaceCwd(session);
    const result = await skillCandidatesFromRoots(this.roots(session));
    return AiSessionMentionCatalogSchema.parse({
      sessionId: session.id,
      providerSessionId: session.providerSessionId || session.id,
      cwd,
      candidates: result.candidates,
      diagnostics: result.diagnostics,
    });
  }
}

export function claudeSkillMentionSource() {
  return new FilesystemSkillMentionSource((session) => claudeSkillRoots(session.cwd || ""));
}

export async function skillCandidatesFromRoots(roots: readonly SkillRoot[]): Promise<{
  candidates: AiSessionMentionCandidate[];
  diagnostics: AiSessionMentionDiagnostic[];
}> {
  const byName = new Map<string, AiSessionMentionCandidate>();
  const diagnostics: AiSessionMentionDiagnostic[] = [];
  const orderedRoots = [...roots].sort((left, right) => left.priority - right.priority || left.path.localeCompare(right.path));
  for (const root of orderedRoots) {
    if (byName.size >= MAX_SKILLS || diagnostics.length >= 20) break;
    const scan = await scanSkillFiles(root.path);
    if (scan.diagnostic) diagnostics.push(scan.diagnostic);
    for (const file of scan.files) {
      if (byName.size >= MAX_SKILLS) break;
      const candidate = skillCandidateFromFile(file);
      if (!candidate || byName.has(candidate.name)) continue;
      byName.set(candidate.name, candidate);
    }
  }
  return {
    candidates: [...byName.values()].sort((left, right) => left.name.localeCompare(right.name)),
    diagnostics,
  };
}

export function skillCandidateFromMarkdown(markdown: string, absolutePath: string): AiSessionMentionCandidate | undefined {
  const frontmatter = parseSkillFrontmatter(markdown);
  const name = frontmatter.name?.trim();
  if (!name || !isSkillInvocationName(name) || !path.isAbsolute(absolutePath)) return undefined;
  const description = truncateDescription(frontmatter.description?.trim());
  return {
    kind: "skill",
    name,
    ...(description ? { description } : {}),
    path: absolutePath,
  };
}

export function parseSkillFrontmatter(markdown: string) {
  const separator = /^---[ \t]*\r?\n/.exec(markdown);
  if (!separator) return {};
  const bodyStart = separator[0].length;
  const end = /^---[ \t]*$/m.exec(markdown.slice(bodyStart));
  if (!end) return {};
  const lines = markdown.slice(bodyStart, bodyStart + end.index).split(/\r?\n/);
  const values: Record<string, string> = {};
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^([A-Za-z0-9_-]+):(?:[ \t]*(.*))?$/.exec(lines[index]!);
    if (!match) continue;
    const key = match[1]!;
    if (key !== "name" && key !== "description") continue;
    let value = match[2] || "";
    if (/^[>|][+-]?$/.test(value.trim())) {
      const folded = value.trim().startsWith(">");
      const collected: string[] = [];
      while (index + 1 < lines.length) {
        const next = lines[index + 1]!;
        if (next.trim() && !/^[ \t]/.test(next)) break;
        index += 1;
        collected.push(next.replace(/^[ \t]{1,}/, ""));
      }
      value = folded ? collected.join(" ").replace(/\s+/g, " ") : collected.join("\n");
    } else {
      value = parseYamlScalar(value);
    }
    values[key] = value.trim();
  }
  return values;
}

export function skillInvocationNames(
  references: readonly AiSessionResolvedReference[],
  catalog: AiSessionMentionCatalog,
) {
  const names = new Map(catalog.candidates
    .filter((candidate) => candidate.kind === "skill")
    .map((candidate) => [structuredReferenceKey(candidate), candidate.name]));
  return structuredAiSessionReferences([...references])
    .filter((reference) => reference.kind === "skill")
    .map((reference) => names.get(structuredReferenceKey(reference)))
    .filter((name): name is string => Boolean(name && isSkillInvocationName(name)));
}

export function appendSkillInvocations(message: string, names: readonly string[]) {
  if (!names.length) return message;
  const commands = names.map((name) => `/${name}`).join("\n");
  return [commands, message.trim()].filter(Boolean).join("\n\n");
}

function skillWorkspaceCwd(session: AiSessionStatus) {
  if (!session.cwd || !path.isAbsolute(session.cwd)) {
    throw aiSessionControlError("AI_SESSION_CWD_NOT_FOUND", "AI session has no accessible working directory.", 409);
  }
  try {
    const cwd = fs.realpathSync(session.cwd);
    if (fs.statSync(cwd).isDirectory()) return cwd;
  } catch {}
  throw aiSessionControlError("AI_SESSION_CWD_NOT_FOUND", "AI session working directory does not exist.", 409);
}

async function scanSkillFiles(root: string): Promise<{ files: string[]; diagnostic?: AiSessionMentionDiagnostic }> {
  let rootStat: fs.Stats;
  try {
    rootStat = await fs.promises.stat(root);
  } catch (error) {
    return { files: [], ...(isMissingPathError(error) ? {} : { diagnostic: scanDiagnostic(root, error) }) };
  }
  if (!rootStat.isDirectory()) return { files: [] };
  const files: string[] = [];
  const pending = [{ directory: root, depth: 0 }];
  while (pending.length && files.length < MAX_SKILLS) {
    const current = pending.shift()!;
    let children: fs.Dirent[];
    try {
      children = await fs.promises.readdir(current.directory, { withFileTypes: true });
    } catch (error) {
      return { files, diagnostic: scanDiagnostic(current.directory, error) };
    }
    children.sort((left, right) => left.name.localeCompare(right.name));
    for (const child of children) {
      if (child.isSymbolicLink()) continue;
      const absolute = path.join(current.directory, child.name);
      if (child.isDirectory()) {
        if (current.depth < MAX_SKILL_SCAN_DEPTH) pending.push({ directory: absolute, depth: current.depth + 1 });
        continue;
      }
      if (child.isFile() && child.name === "SKILL.md") files.push(absolute);
      if (files.length >= MAX_SKILLS) break;
    }
  }
  return { files };
}

function skillCandidateFromFile(file: string): AiSessionMentionCandidate | undefined {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SKILL_BYTES) return undefined;
    const absolutePath = fs.realpathSync(file);
    return skillCandidateFromMarkdown(fs.readFileSync(absolutePath, "utf8"), absolutePath);
  } catch {
    return undefined;
  }
}

function parseYamlScalar(value: string) {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch {}
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function truncateDescription(description: string | undefined) {
  if (!description) return undefined;
  if (description.length <= AI_SESSION_MENTION_DESCRIPTION_MAX_LENGTH) return description;
  return description.slice(0, AI_SESSION_MENTION_DESCRIPTION_MAX_LENGTH).replace(/[\uD800-\uDBFF]$/u, "").trimEnd();
}

function scanDiagnostic(root: string, error: unknown): AiSessionMentionDiagnostic {
  return {
    category: "skills",
    code: "SKILL_SCAN_FAILED",
    message: `${root}: ${error instanceof Error ? error.message : String(error)}`.slice(0, 2000),
  };
}

function isMissingPathError(error: unknown) {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}
