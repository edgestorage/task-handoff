import assert from "node:assert/strict";
import test from "node:test";
import {
  AiSessionProviderCapabilitySchema,
  hasAiSessionMentions,
  normalizeAiSessionMentionCapabilities,
  supportsAiSessionMentionKind,
  supportsAiSessionMentionReferenceKind,
} from "../src/ai-session-provider-capabilities.ts";
import { ControlPlaneInstanceDirectoryCapabilitiesSchema, directoryAiSessionProviderCapability } from "../src/control-plane-directory.ts";
import { normalizeControlledInstanceCapabilities, supportsAiSessionCreationMentions } from "../src/control-plane.ts";
import { AiSessionCreationMentionFileSearchSchema } from "../src/ai-sessions.ts";

test("AI Session mentions capability is additive and N-1 safe", () => {
  const legacy = { agent: "codex", actions: {}, timeline: {} };
  assert.deepEqual(normalizeAiSessionMentionCapabilities(legacy), {
    files: false,
    directories: false,
    skills: false,
    plugins: false,
    apps: false,
    terminal: false,
    aiSessions: false,
    browserTabs: false,
    references: { files: false, directories: false, terminal: false, aiSessions: false, browserTabs: false },
  });
  assert.equal(hasAiSessionMentions(normalizeAiSessionMentionCapabilities(legacy)), false);

  const codex = {
    ...legacy,
    mentions: {
      files: true,
      directories: true,
      skills: true,
      plugins: true,
      apps: true,
      references: { files: true, directories: true, future: true },
      future: true,
    },
  };
  const mentions = normalizeAiSessionMentionCapabilities(codex);
  assert.equal(hasAiSessionMentions(mentions), true);
  assert.equal(supportsAiSessionMentionKind(mentions, "file"), true);
  assert.equal(supportsAiSessionMentionKind(mentions, "directory"), true);
  assert.equal(supportsAiSessionMentionKind(mentions, "skill"), true);
  assert.equal(supportsAiSessionMentionKind(mentions, "plugin"), true);
  assert.equal(supportsAiSessionMentionKind(mentions, "app"), true);
  assert.equal(supportsAiSessionMentionReferenceKind(mentions, "file"), true);
  assert.equal(supportsAiSessionMentionReferenceKind(mentions, "directory"), true);
  assert.equal(supportsAiSessionMentionReferenceKind(mentions, "skill"), true);
});

test("workspace reference binding is independently additive for N-1 instances", () => {
  const previous = {
    agent: "claude",
    actions: {},
    timeline: {},
    mentions: { files: true, directories: true, skills: false, plugins: false, apps: false },
  };
  const mentions = normalizeAiSessionMentionCapabilities(previous);
  assert.equal(hasAiSessionMentions(mentions), true);
  assert.equal(supportsAiSessionMentionReferenceKind(mentions, "file"), false);
  assert.equal(supportsAiSessionMentionReferenceKind(mentions, "directory"), false);

  const malformed = normalizeAiSessionMentionCapabilities({
    ...previous,
    mentions: {
      ...previous.mentions,
      references: { files: "yes", directories: true },
    },
  });
  assert.equal(malformed.files, true);
  assert.deepEqual(malformed.references, { files: false, directories: false, terminal: false, aiSessions: false, browserTabs: false });
});

test("malformed mentions disable only the mention feature domain", () => {
  const provider = {
    agent: "future-agent",
    actions: { create: true },
    timeline: { sessionRead: true },
    mentions: { files: "yes", skills: true },
    futureCapability: { retainedByCaller: true },
  };
  assert.equal(AiSessionProviderCapabilitySchema.safeParse(provider).success, true);
  assert.equal(hasAiSessionMentions(normalizeAiSessionMentionCapabilities(provider)), false);

  const directory = ControlPlaneInstanceDirectoryCapabilitiesSchema.parse({
    aiSessionTimeline: {},
    aiSessionProviders: [provider],
  });
  assert.equal(directoryAiSessionProviderCapability(directory, "future-agent")?.actions.create, true);
  assert.equal(hasAiSessionMentions(normalizeAiSessionMentionCapabilities(
    directoryAiSessionProviderCapability(directory, "future-agent"),
  )), false);
});

test("creation mentions are gated by their own additive instance capability", () => {
  assert.equal(supportsAiSessionCreationMentions({ features: { aiSessionWorkspaceSelection: true } }), false);
  assert.equal(supportsAiSessionCreationMentions({
    features: { aiSessionWorkspaceSelection: true, aiSessionCreationMentions: true },
  }), true);

  const normalized = normalizeControlledInstanceCapabilities({
    features: { aiSessionWorkspaceSelection: true, aiSessionCreationMentions: "yes", futureFeature: true },
  });
  assert.equal(supportsAiSessionCreationMentions(normalized), false);
  assert.equal(normalized.features.aiSessionWorkspaceSelection, true);
  assert.deepEqual(normalized.features.futureFeature, true);
});

test("creation mention search is a sessionless file and directory wire model", () => {
  const result = AiSessionCreationMentionFileSearchSchema.parse({
    cwd: "/workspace",
    query: "main",
    requestId: "mention_creation",
    candidates: [{ kind: "file", name: "main.ts", path: "src/main.ts" }],
    complete: true,
  });
  assert.equal("sessionId" in result, false);
  assert.throws(() => AiSessionCreationMentionFileSearchSchema.parse({
    ...result,
    candidates: [{ kind: "skill", name: "Docs", path: "/workspace/SKILL.md" }],
  }));
});
