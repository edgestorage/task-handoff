import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import writeFileAtomic from "write-file-atomic";
import { listExtractedFiles, safeRelativeArchivePath } from "@task-handoff/runtime-shared/archive-artifact";
import {
  AssistantProfileManifestSchema,
  InstalledAssistantProfileSchema,
  type AssistantProfileManifest,
  type InstalledAssistantProfile,
} from "./schema.ts";
import { composeAssistantPrompt, sha256, sha256File, skillDigest, skillFiles } from "./digest.ts";

export const ASSISTANT_PROFILE_META_DIR = ".th-assistant";
export const ASSISTANT_PROFILE_RECORD_FILE = "profile.json";
export const ASSISTANT_PROFILE_PROMPT_FILE = "prompt.md";
export const ASSISTANT_PROFILE_STAGING_DIR = "staging";
export const ASSISTANT_PROFILE_BACKUP_DIR = "backup";
export const ASSISTANT_SKILLS_DIR = ".agents/skills";

export type VerifiedAssistantProfileSource = {
  manifest: AssistantProfileManifest;
  root: string;
  source: "baseline" | "remote";
  sourceManifestSha256: string;
  bundleSha256: string;
  remoteEtag?: string;
};

export type LoadedAssistantProfile = {
  record: InstalledAssistantProfile;
  prompt: string;
};

export function assistantProfilePaths(workspacePath: string) {
  const workspace = path.resolve(workspacePath);
  const metaDir = path.join(workspace, ASSISTANT_PROFILE_META_DIR);
  return {
    workspace,
    metaDir,
    record: path.join(metaDir, ASSISTANT_PROFILE_RECORD_FILE),
    prompt: path.join(metaDir, ASSISTANT_PROFILE_PROMPT_FILE),
    staging: path.join(metaDir, ASSISTANT_PROFILE_STAGING_DIR),
    backup: path.join(metaDir, ASSISTANT_PROFILE_BACKUP_DIR),
    skills: path.join(workspace, ASSISTANT_SKILLS_DIR),
  };
}

function profileError(code: string, message: string, cause?: unknown) {
  return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), {
    code,
    statusCode: 503,
  });
}

function safeWorkspaceRelativePath(value: string) {
  const safe = safeRelativeArchivePath(value);
  return safe === value ? safe : undefined;
}

function assertRealDirectory(directory: string, code = "ASSISTANT_PROFILE_INVALID") {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(directory);
  } catch (cause) {
    throw profileError(code, `Assistant profile directory is missing: ${directory}.`, cause);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw profileError(code, `Assistant profile path must be a real directory: ${directory}.`);
  }
}

function verifyManifestContent(manifest: AssistantProfileManifest, root: string) {
  let prompt: string;
  try {
    for (const relativePath of manifest.promptFiles) {
      const absolutePath = path.resolve(root, ...relativePath.split("/"));
      const stat = fs.lstatSync(absolutePath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error(`Prompt file is not a real file: ${relativePath}`);
      }
    }
    prompt = composeAssistantPrompt(root, manifest.promptFiles);
  } catch (cause) {
    throw profileError("ASSISTANT_PROFILE_PROMPT_MISSING", "Assistant profile prompt files could not be read.", cause);
  }
  if (sha256(prompt) !== manifest.promptSha256) {
    throw profileError("ASSISTANT_PROFILE_PROMPT_DIGEST_MISMATCH", "Assistant profile prompt digest does not match the manifest.");
  }
  for (const skill of manifest.skills) {
    const skillRoot = path.resolve(root, ...skill.path.split("/"));
    assertRealDirectory(skillRoot);
    const files = skillFiles(root, skill);
    if (!files.some((file) => file.relativePath === "SKILL.md" && fs.lstatSync(file.absolutePath).isFile())) {
      throw profileError("ASSISTANT_PROFILE_SKILL_INVALID", `Assistant profile skill ${skill.name} has no SKILL.md.`);
    }
    if (skillDigest(root, skill) !== skill.sha256) {
      throw profileError("ASSISTANT_PROFILE_SKILL_DIGEST_MISMATCH", `Assistant profile skill ${skill.name} does not match the manifest.`);
    }
  }
  return prompt;
}

export function readVerifiedAssistantProfileDirectory(
  root: string,
  manifestPath = path.join(root, "profile.json"),
): VerifiedAssistantProfileSource {
  const resolvedRoot = path.resolve(root);
  assertRealDirectory(resolvedRoot, "ASSISTANT_PROFILE_BASELINE_MISSING");
  let manifestBytes: Buffer;
  let manifest: AssistantProfileManifest;
  try {
    manifestBytes = fs.readFileSync(manifestPath);
    manifest = AssistantProfileManifestSchema.parse(JSON.parse(manifestBytes.toString("utf8")));
  } catch (cause) {
    throw profileError("ASSISTANT_PROFILE_BASELINE_INVALID", "The bundled assistant profile manifest is invalid.", cause);
  }
  verifyManifestContent(manifest, resolvedRoot);
  const sourceFiles = [...manifest.promptFiles, ...manifest.skills.flatMap((skill) => skillFiles(resolvedRoot, skill).map((file) => `${skill.path}/${file.relativePath}`))];
  return {
    manifest,
    root: resolvedRoot,
    source: "baseline",
    sourceManifestSha256: sha256(manifestBytes),
    bundleSha256: sha256(JSON.stringify(sourceFiles.map((relativePath) => ({
      path: relativePath,
      sha256: sha256File(path.join(resolvedRoot, ...relativePath.split("/"))),
    })).sort((left, right) => left.path.localeCompare(right.path)))),
  };
}

export function verifyAssistantProfileBundle(
  root: string,
  manifest: AssistantProfileManifest,
  metadata: { sourceManifestSha256: string; bundleSha256: string; remoteEtag?: string },
): VerifiedAssistantProfileSource {
  const resolvedRoot = path.resolve(root);
  assertRealDirectory(resolvedRoot);
  verifyManifestContent(manifest, resolvedRoot);
  return {
    manifest,
    root: resolvedRoot,
    source: "remote",
    sourceManifestSha256: metadata.sourceManifestSha256,
    bundleSha256: metadata.bundleSha256,
    ...(metadata.remoteEtag ? { remoteEtag: metadata.remoteEtag } : {}),
  };
}

function readRecord(recordPath: string): InstalledAssistantProfile | undefined {
  try {
    return InstalledAssistantProfileSchema.parse(JSON.parse(fs.readFileSync(recordPath, "utf8")));
  } catch {
    return undefined;
  }
}

export function loadInstalledAssistantProfile(
  workspacePath: string,
  options: { allowPromptDrift?: boolean } = {},
): LoadedAssistantProfile | undefined {
  const paths = assistantProfilePaths(workspacePath);
  const record = readRecord(paths.record);
  if (!record) return undefined;
  try {
    const prompt = fs.readFileSync(paths.prompt, "utf8");
    if (!options.allowPromptDrift && sha256(prompt) !== record.promptSha256) return undefined;
    const promptRelativePath = `${ASSISTANT_PROFILE_META_DIR}/${ASSISTANT_PROFILE_PROMPT_FILE}`;
    const expected = new Map<string, string>();
    expected.set(promptRelativePath, record.promptSha256);
    for (const skill of record.skills) {
      const skillRoot = path.join(paths.skills, skill.name);
      assertRealDirectory(skillRoot);
      if (skillDigest(paths.workspace, { ...skill, path: `${ASSISTANT_SKILLS_DIR}/${skill.name}` }) !== skill.sha256) return undefined;
      for (const file of skillFiles(paths.workspace, { ...skill, path: `${ASSISTANT_SKILLS_DIR}/${skill.name}` })) {
        expected.set(`${ASSISTANT_SKILLS_DIR}/${skill.name}/${file.relativePath}`, sha256File(file.absolutePath));
      }
    }
    if (record.files.length !== expected.size) return undefined;
    for (const file of record.files) {
      if (safeWorkspaceRelativePath(file.path) !== file.path || expected.get(file.path) !== file.sha256) return undefined;
      const absolutePath = path.join(paths.workspace, ...file.path.split("/"));
      let stat: fs.Stats;
      try { stat = fs.lstatSync(absolutePath); } catch { return undefined; }
      if (!stat.isFile() || fs.realpathSync(absolutePath) !== path.join(fs.realpathSync(paths.workspace), ...file.path.split("/"))) return undefined;
      if (!(options.allowPromptDrift && file.path === promptRelativePath) && sha256File(absolutePath) !== file.sha256) return undefined;
    }
    return { record, prompt };
  } catch {
    return undefined;
  }
}

export function readAssistantProfilePrompt(workspacePath: string): string | undefined {
  const paths = assistantProfilePaths(workspacePath);
  try {
    const stat = fs.lstatSync(paths.prompt);
    if (stat.isSymbolicLink() || !stat.isFile()) return undefined;
    if (fs.realpathSync(paths.prompt) !== path.join(fs.realpathSync(paths.workspace), ASSISTANT_PROFILE_META_DIR, ASSISTANT_PROFILE_PROMPT_FILE)) return undefined;
    return fs.readFileSync(paths.prompt, "utf8");
  } catch {
    return undefined;
  }
}

function copyRealDirectory(source: string, destination: string) {
  assertRealDirectory(source);
  for (const file of listExtractedFiles(source)) {
    const from = path.join(source, ...file.split("/"));
    const to = path.join(destination, ...file.split("/"));
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o755 });
    fs.copyFileSync(from, to);
  }
}

function existingDirectory(target: string) {
  let stat: fs.Stats;
  try { stat = fs.lstatSync(target); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw profileError("ASSISTANT_PROFILE_SKILL_CONFLICT", `Assistant skill target must be a real directory: ${target}.`);
  }
  return true;
}

function replaceOrRestoreDirectory(source: string, target: string) {
  const backup = `${target}.assistant-backup-${crypto.randomUUID()}`;
  const hadTarget = existingDirectory(target);
  if (hadTarget) fs.renameSync(target, backup);
  try {
    fs.renameSync(source, target);
  } catch (error) {
    if (hadTarget && !fs.existsSync(target)) fs.renameSync(backup, target);
    throw error;
  }
  if (hadTarget) fs.rmSync(backup, { recursive: true, force: true });
}

export function installAssistantProfile(
  workspacePath: string,
  source: VerifiedAssistantProfileSource,
  current?: InstalledAssistantProfile,
): LoadedAssistantProfile {
  const paths = assistantProfilePaths(workspacePath);
  fs.mkdirSync(paths.metaDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(paths.skills, { recursive: true, mode: 0o755 });
  fs.mkdirSync(paths.staging, { recursive: true, mode: 0o700 });
  fs.chmodSync(paths.metaDir, 0o700);
  const stagingRoot = fs.mkdtempSync(path.join(paths.staging.endsWith(path.sep) ? paths.staging : `${paths.staging}${path.sep}`, "install-"));
  const stagingSkills = path.join(stagingRoot, "skills");
  const stagingPrompt = path.join(stagingRoot, ASSISTANT_PROFILE_PROMPT_FILE);
  const stagingRecord = path.join(stagingRoot, ASSISTANT_PROFILE_RECORD_FILE);
  const rollback = path.join(stagingRoot, "rollback");
  fs.mkdirSync(stagingSkills, { recursive: true, mode: 0o755 });
  fs.mkdirSync(rollback, { recursive: true, mode: 0o700 });

  const installedTargets = new Set<string>();
  const backups = new Map<string, string>();
  let promptBackup: string | undefined;
  let recordBackup: string | undefined;
  try {
    const prompt = composeAssistantPrompt(source.root, source.manifest.promptFiles);
    if (sha256(prompt) !== source.manifest.promptSha256) {
      throw profileError("ASSISTANT_PROFILE_PROMPT_DIGEST_MISMATCH", "Assistant profile prompt digest does not match the manifest.");
    }
    for (const skill of source.manifest.skills) {
      copyRealDirectory(path.join(source.root, ...skill.path.split("/")), path.join(stagingSkills, skill.name));
    }
    fs.writeFileSync(stagingPrompt, prompt, { mode: 0o600 });

    const files: Array<{ path: string; sha256: string }> = [{
      path: `${ASSISTANT_PROFILE_META_DIR}/${ASSISTANT_PROFILE_PROMPT_FILE}`,
      sha256: sha256(prompt),
    }];
    for (const skill of source.manifest.skills) {
      for (const file of skillFiles(stagingRoot, { ...skill, path: `skills/${skill.name}` })) {
        files.push({
          path: `${ASSISTANT_SKILLS_DIR}/${skill.name}/${file.relativePath}`,
          sha256: sha256File(file.absolutePath),
        });
      }
    }
    files.sort((left, right) => left.path.localeCompare(right.path));
    const record = InstalledAssistantProfileSchema.parse({
      ...source.manifest,
      source: source.source,
      sourceManifestSha256: source.sourceManifestSha256,
      bundleSha256: source.bundleSha256,
      installedAt: new Date().toISOString(),
      ...(source.remoteEtag ? { remoteEtag: source.remoteEtag } : {}),
      files,
    });
    fs.writeFileSync(stagingRecord, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });

    const previousSkills = new Set(current?.skills.map((skill) => skill.name) || []);
    const nextSkills = new Set(source.manifest.skills.map((skill) => skill.name));
    for (const skill of current?.skills || []) {
      if (nextSkills.has(skill.name)) continue;
      const target = path.join(paths.skills, skill.name);
      if (!existingDirectory(target)) continue;
      const backup = path.join(rollback, `removed-${skill.name}`);
      fs.renameSync(target, backup);
      backups.set(target, backup);
    }
    for (const skill of source.manifest.skills) {
      const target = path.join(paths.skills, skill.name);
      if (existingDirectory(target)) {
        if (!previousSkills.has(skill.name)) {
          throw profileError("ASSISTANT_PROFILE_SKILL_CONFLICT", `Assistant skill ${skill.name} already exists and is not owned by the current profile.`);
        }
        const backup = path.join(rollback, `previous-${skill.name}`);
        fs.renameSync(target, backup);
        backups.set(target, backup);
      }
      fs.renameSync(path.join(stagingSkills, skill.name), target);
      installedTargets.add(target);
    }

    if (fs.existsSync(paths.prompt)) {
      promptBackup = path.join(rollback, "old-prompt.md");
      fs.copyFileSync(paths.prompt, promptBackup);
    }
    if (fs.existsSync(paths.record)) {
      recordBackup = path.join(rollback, "old-profile.json");
      fs.copyFileSync(paths.record, recordBackup);
    }
    writeFileAtomic.sync(paths.prompt, prompt, { encoding: "utf8", mode: 0o600 });
    writeFileAtomic.sync(paths.record, `${JSON.stringify(record, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    for (const backup of backups.values()) fs.rmSync(backup, { recursive: true, force: true });
    return { record, prompt };
  } catch (error) {
    for (const target of installedTargets) fs.rmSync(target, { recursive: true, force: true });
    for (const [target, backup] of backups) {
      if (!fs.existsSync(target) && fs.existsSync(backup)) fs.renameSync(backup, target);
    }
    if (promptBackup && fs.existsSync(promptBackup)) fs.copyFileSync(promptBackup, paths.prompt);
    else if (!current) fs.rmSync(paths.prompt, { force: true });
    if (recordBackup && fs.existsSync(recordBackup)) fs.copyFileSync(recordBackup, paths.record);
    else if (!current) fs.rmSync(paths.record, { force: true });
    throw error;
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}
