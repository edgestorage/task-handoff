import { z } from "zod";
import { safeRelativeArchivePath } from "@task-handoff/runtime-shared/archive-artifact";

export const ASSISTANT_PROFILE_SCHEMA_VERSION = 1;
export const ASSISTANT_PROFILE_ID = "th-assistant";
export const DEFAULT_ASSISTANT_PROFILE_URL = "https://images.thandoff.com/assistant-skills/v1/manifest.json";
export const DEFAULT_ASSISTANT_PROFILE_KEY_ID = "assistant-profile-v1";
export const DEFAULT_ASSISTANT_PROFILE_PUBLIC_KEY = "MCowBQYDK2VwAyEAhjHg1dW8d59qRjsXQFEa0TFPqsRfRRc1zlep+CGoSnA=";

const SemverSchema = z.string().trim().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const SkillNameSchema = z.string().trim().min(1).max(120).regex(/^[a-z0-9][a-z0-9._-]*$/);

function safePromptPath(value: string) {
  const safe = safeRelativeArchivePath(value);
  return safe && safe === value && safe.startsWith("prompt/") ? safe : undefined;
}

function safeSkillPath(value: string, name: string) {
  const safe = safeRelativeArchivePath(value);
  return safe && safe === value && safe === `skills/${name}` ? safe : undefined;
}

export const AssistantProfileSkillSchema = z.object({
  name: SkillNameSchema,
  version: z.string().trim().min(1).max(120),
  path: z.string().trim().min(1).max(512),
  sha256: Sha256Schema,
}).strict().superRefine((skill, context) => {
  if (!safeSkillPath(skill.path, skill.name)) {
    context.addIssue({
      code: "custom",
      path: ["path"],
      message: "Assistant profile skill paths must be skills/<name>.",
    });
  }
});

export const AssistantProfileBundleSchema = z.object({
  url: z.string().trim().url().max(2_048),
  sha256: Sha256Schema,
  sizeBytes: z.number().int().positive(),
}).strict();

export const AssistantProfileManifestSchema = z.object({
  schemaVersion: z.literal(ASSISTANT_PROFILE_SCHEMA_VERSION),
  profileId: z.literal(ASSISTANT_PROFILE_ID),
  profileVersion: SemverSchema,
  minNodeAgentVersion: SemverSchema,
  promptFiles: z.array(z.string().trim().min(1).max(512)).min(1).max(20),
  promptSha256: Sha256Schema,
  skills: z.array(AssistantProfileSkillSchema).min(1).max(50),
  bundle: AssistantProfileBundleSchema.optional(),
}).strict().superRefine((manifest, context) => {
  const seenPromptFiles = new Set<string>();
  for (const [index, value] of manifest.promptFiles.entries()) {
    const safe = safePromptPath(value);
    if (!safe) {
      context.addIssue({ code: "custom", path: ["promptFiles", index], message: "Prompt files must be safe paths under prompt/." });
      continue;
    }
    if (seenPromptFiles.has(safe)) {
      context.addIssue({ code: "custom", path: ["promptFiles", index], message: "Prompt files must be unique." });
    }
    seenPromptFiles.add(safe);
  }
  const names = new Set<string>();
  for (const [index, skill] of manifest.skills.entries()) {
    if (names.has(skill.name)) {
      context.addIssue({ code: "custom", path: ["skills", index, "name"], message: "Skill names must be unique." });
    }
    names.add(skill.name);
  }
});

export const InstalledAssistantProfileSchema = AssistantProfileManifestSchema.extend({
  source: z.enum(["baseline", "remote"]),
  sourceManifestSha256: Sha256Schema,
  bundleSha256: Sha256Schema,
  installedAt: z.string().datetime(),
  remoteEtag: z.string().trim().min(1).max(1_024).optional(),
  files: z.array(z.object({
    path: z.string().trim().min(1).max(1_024),
    sha256: Sha256Schema,
  }).strict()).min(2).max(10_000),
}).strict();

export const AssistantProfileSignatureSchema = z.object({
  alg: z.literal("ed25519"),
  keyId: z.string().trim().min(1).max(120),
  manifestSha256: Sha256Schema,
  signature: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict();

export type AssistantProfileSkill = z.infer<typeof AssistantProfileSkillSchema>;
export type AssistantProfileBundle = z.infer<typeof AssistantProfileBundleSchema>;
export type AssistantProfileManifest = z.infer<typeof AssistantProfileManifestSchema>;
export type InstalledAssistantProfile = z.infer<typeof InstalledAssistantProfileSchema>;
export type AssistantProfileSignature = z.infer<typeof AssistantProfileSignatureSchema>;
