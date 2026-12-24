import { z } from "zod";
import {
  AiSessionBuiltinProviderSchema,
  AiSessionSideChatCapabilitiesSchema,
  isAiSessionResourceMentionKind,
  normalizeAiSessionBuiltinProviders,
  normalizeAiSessionSideChatCapabilities,
  type AiSessionBuiltinProvider,
  type AiSessionReferenceKind,
  type AiSessionResourceReferenceKind,
} from "./ai-sessions.ts";

const AiSessionCapabilityAgentSchema = z.string().trim().min(1).max(120);

export const AI_SESSION_SUBSCRIPTION_LOGIN_INTERACTIONS = ["device-code", "browser"] as const;
export const AiSessionSubscriptionLoginInteractionSchema = z.enum(AI_SESSION_SUBSCRIPTION_LOGIN_INTERACTIONS);

function normalizeAiSessionSubscriptionLoginInteractions(value: unknown): AiSessionSubscriptionLoginInteraction[] {
  if (!Array.isArray(value)) return [];
  const interactions: AiSessionSubscriptionLoginInteraction[] = [];
  const seen = new Set<AiSessionSubscriptionLoginInteraction>();
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const parsed = AiSessionSubscriptionLoginInteractionSchema.safeParse(entry.trim());
    if (!parsed.success || seen.has(parsed.data)) continue;
    seen.add(parsed.data);
    interactions.push(parsed.data);
  }
  return interactions.slice(0, 4);
}

function emptyAiSessionSubscriptionCapabilities() {
  return {
    status: false,
    loginInteractions: [] as AiSessionSubscriptionLoginInteraction[],
    cancelLogin: false,
    logout: false,
    models: false,
    usage: false,
    notifications: false,
  };
}

export const AiSessionSubscriptionCapabilitiesSchema = z.object({
  status: z.boolean().default(false).catch(false),
  // Compatibility for the subscription rollout: absence or a malformed list
  // disables only login interactions and never implies device-code support.
  loginInteractions: z.preprocess(
    normalizeAiSessionSubscriptionLoginInteractions,
    z.array(AiSessionSubscriptionLoginInteractionSchema).max(4).default([]),
  ),
  cancelLogin: z.boolean().default(false).catch(false),
  logout: z.boolean().default(false).catch(false),
  models: z.boolean().default(false).catch(false),
  usage: z.boolean().default(false).catch(false),
  notifications: z.boolean().default(false).catch(false),
}).strip().default(emptyAiSessionSubscriptionCapabilities);

function emptyAiSessionModelSelectionCapabilities() {
  return {
    selectModelAtCreate: false,
    selectProviderAtCreate: false,
    selectModelAtResume: false,
    selectProviderAtResume: false,
    switchModelWithinProvider: false,
    switchProviderDuringSession: false,
    stableIdentity: false,
    builtinProviders: [] as AiSessionBuiltinProvider[],
  };
}

export const AiSessionModelSelectionCapabilitiesSchema = z.object({
  selectModelAtCreate: z.boolean().default(false),
  selectProviderAtCreate: z.boolean().default(false),
  // Compatibility for v0.0.32: absence disables resume-time selection.
  selectModelAtResume: z.boolean().default(false),
  selectProviderAtResume: z.boolean().default(false),
  switchModelWithinProvider: z.boolean().default(false),
  switchProviderDuringSession: z.boolean().default(false),
  // Compatibility for v0.0.39: absence means the instance's strict selection
  // schema predates the additive `modelUpstreamName` field. Callers must omit
  // that field when talking to such an instance or its parse rejects the body.
  stableIdentity: z.boolean().default(false),
  // Compatibility for v0.0.78: absence keeps the entity-only selection shape.
  // Each declared provider is an independent source; malformed values close
  // only built-in sources and leave legacy entity selection untouched.
  builtinProviders: z.preprocess(
    normalizeAiSessionBuiltinProviders,
    z.array(AiSessionBuiltinProviderSchema).max(4).default([]),
  ),
}).strip().default(emptyAiSessionModelSelectionCapabilities);

export const AiSessionReasoningEffortCapabilitiesSchema = z.object({
  selectAtCreate: z.boolean().default(false),
  updateDuringSession: z.boolean().default(false),
}).strip().default({
  selectAtCreate: false,
  updateDuringSession: false,
});

const AiSessionHierarchyCapabilitiesDocumentSchema = z.object({
  subagents: z.boolean().default(false),
  nextInputSuggestion: z.boolean().default(false),
  resourceMentions: z.boolean().default(false).catch(false),
  browserTargetMentions: z.boolean().default(false).catch(false),
  instanceMentions: z.boolean().optional().catch(undefined),
}).strip();

export const AiSessionHierarchyCapabilitiesSchema = AiSessionHierarchyCapabilitiesDocumentSchema.default({
  subagents: false,
  nextInputSuggestion: false,
  resourceMentions: false,
  browserTargetMentions: false,
});

/**
 * Consumer opt-in for the authority stream. It extends the provider hierarchy
 * document because both describe whether children are retained, but sideChats
 * is owned by the consumer boundary and is never a provider capability.
 */
export const AiSessionConsumerHierarchyCapabilitiesSchema = AiSessionHierarchyCapabilitiesDocumentSchema.extend({
  // Compatibility for v0.0.67: absence hides transient side chats.
  sideChats: z.boolean().default(false),
  // Compatibility for v0.0.78: absence omits built-in model selections from
  // the authority projection. Consumers opt into each source they can parse.
  builtinProviders: z.preprocess(
    normalizeAiSessionBuiltinProviders,
    z.array(AiSessionBuiltinProviderSchema).max(4).default([]),
  ),
}).strip().default({
  subagents: false,
  nextInputSuggestion: false,
  resourceMentions: false,
  browserTargetMentions: false,
  sideChats: false,
  builtinProviders: [],
});

function emptyMentionCapabilities() {
  return {
    files: false,
    directories: false,
    skills: false,
    plugins: false,
    apps: false,
    terminal: false,
    aiSessions: false,
    browserTabs: false,
    references: { files: false, directories: false, terminal: false, aiSessions: false, browserTabs: false },
  };
}

export const AiSessionMentionReferenceCapabilitiesSchema = z.object({
  instances: z.boolean().optional().catch(undefined),
  files: z.boolean().default(false),
  directories: z.boolean().default(false),
  terminal: z.boolean().default(false).catch(false),
  aiSessions: z.boolean().default(false).catch(false),
  browserTabs: z.boolean().default(false).catch(false),
}).strip().default({ files: false, directories: false, terminal: false, aiSessions: false, browserTabs: false });

export const AiSessionMentionCapabilitiesSchema = z.object({
  files: z.boolean().default(false),
  directories: z.boolean().default(false),
  skills: z.boolean().default(false),
  plugins: z.boolean().default(false),
  apps: z.boolean().default(false),
  // Compatibility for resource mentions: absent means unsupported. A malformed
  // resource flag disables only that resource category, not legacy mentions.
  terminal: z.boolean().default(false).catch(false),
  aiSessions: z.boolean().default(false).catch(false),
  browserTabs: z.boolean().default(false).catch(false),
  // Compatibility for newly added workspace references: instances that only
  // advertise mention candidates still expect file and directory selections as
  // plain path text. Malformed values disable only reference binding.
  references: AiSessionMentionReferenceCapabilitiesSchema.catch({ files: false, directories: false, terminal: false, aiSessions: false, browserTabs: false }),
}).strip().default(emptyMentionCapabilities);

export const AiSessionProviderCapabilitySchema = z.object({
  agent: AiSessionCapabilityAgentSchema,
  actions: z.object({
    create: z.boolean().default(false),
    send: z.boolean().default(false),
    queue: z.boolean().default(false),
    steer: z.boolean().default(false),
    interrupt: z.boolean().default(false),
    archive: z.boolean().default(false),
    historyResume: z.boolean().optional(),
    delete: z.boolean().default(false),
    fork: z.boolean().default(false),
    // Compatibility for v0.0.31: absence means provider-native rename is unsupported.
    rename: z.boolean().default(false),
    approvalDecisions: z.array(z.enum(["allow", "deny", "skip"])).max(3).default([]),
    // Compatibility for v0.0.67: absence or a malformed value disables only
    // the ephemeral side-chat action.
    sideChat: z.preprocess(
      (value) => normalizeAiSessionSideChatCapabilities(value),
      AiSessionSideChatCapabilitiesSchema.optional(),
    ),
  }).passthrough(),
  // Compatibility for v0.0.28: absence disables only permission-mode UI/actions.
  permissionModes: z.array(z.enum(["ask", "auto-review", "full-access"])).max(3).default([]),
  timeline: z.object({
    sessionRead: z.boolean().default(false),
    turnRead: z.boolean().default(false),
    liveItems: z.boolean().default(false),
  }).passthrough(),
  // Compatibility for v0.0.23: absence disables only model-selection UI/actions.
  modelSelection: AiSessionModelSelectionCapabilitiesSchema.optional(),
  // Compatibility for the subscription rollout: absence or a malformed
  // document disables only account/subscription operations for this Agent.
  subscription: z.preprocess(
    (value) => {
      if (value === undefined) return undefined;
      const parsed = AiSessionSubscriptionCapabilitiesSchema.safeParse(value);
      return parsed.success ? parsed.data : undefined;
    },
    AiSessionSubscriptionCapabilitiesSchema.optional(),
  ),
  // Compatibility for v0.0.23: absence disables only reasoning-effort UI/actions.
  reasoningEffort: AiSessionReasoningEffortCapabilitiesSchema.optional(),
  // Compatibility for v0.0.28: absence means this provider only exposes a flat Session list.
  hierarchy: AiSessionHierarchyCapabilitiesSchema.optional(),
  // Compatibility for v0.0.63: absence or a malformed value disables only mention UI/actions.
  mentions: z.preprocess(
    (value) => {
      if (value === undefined) return undefined;
      const parsed = AiSessionMentionCapabilitiesSchema.safeParse(value);
      return parsed.success ? parsed.data : undefined;
    },
    AiSessionMentionCapabilitiesSchema.optional(),
  ),
}).passthrough();

export const AiSessionProviderCapabilitiesSchema = z.array(AiSessionProviderCapabilitySchema).max(100).default([]);

export type AiSessionProviderCapability = z.infer<typeof AiSessionProviderCapabilitySchema>;
export type AiSessionModelSelectionCapabilities = z.infer<typeof AiSessionModelSelectionCapabilitiesSchema>;
export type AiSessionSubscriptionLoginInteraction = z.infer<typeof AiSessionSubscriptionLoginInteractionSchema>;
export type AiSessionSubscriptionCapabilities = z.infer<typeof AiSessionSubscriptionCapabilitiesSchema>;
export type AiSessionReasoningEffortCapabilities = z.infer<typeof AiSessionReasoningEffortCapabilitiesSchema>;
export type AiSessionHierarchyCapabilities = z.infer<typeof AiSessionHierarchyCapabilitiesSchema>;
export type AiSessionConsumerHierarchyCapabilities = z.infer<typeof AiSessionConsumerHierarchyCapabilitiesSchema>;
export type AiSessionMentionCapabilities = z.infer<typeof AiSessionMentionCapabilitiesSchema>;
export type AiSessionMentionReferenceCapabilities = z.infer<typeof AiSessionMentionReferenceCapabilitiesSchema>;

export function normalizeAiSessionModelSelectionCapabilities(
  capability: unknown,
): AiSessionModelSelectionCapabilities {
  const parsed = AiSessionProviderCapabilitySchema.safeParse(capability);
  return AiSessionModelSelectionCapabilitiesSchema.parse(
    parsed.success ? parsed.data.modelSelection : undefined,
  );
}

export function normalizeAiSessionSubscriptionCapabilities(
  capability: unknown,
): AiSessionSubscriptionCapabilities {
  const parsed = AiSessionProviderCapabilitySchema.safeParse(capability);
  return AiSessionSubscriptionCapabilitiesSchema.parse(
    parsed.success ? parsed.data.subscription : undefined,
  );
}

export function supportsAiSessionBuiltinModelProvider(
  capability: unknown,
  provider: AiSessionBuiltinProvider,
) {
  return normalizeAiSessionModelSelectionCapabilities(capability).builtinProviders.includes(provider);
}

export type AiSessionSubscriptionOperation =
  | "status"
  | "login"
  | "cancelLogin"
  | "logout"
  | "models"
  | "usage"
  | "notifications";

export function supportsAiSessionSubscriptionOperation(
  capability: unknown,
  operation: AiSessionSubscriptionOperation,
) {
  const subscription = normalizeAiSessionSubscriptionCapabilities(capability);
  if (operation === "login") return subscription.loginInteractions.length > 0;
  return subscription[operation] === true;
}

export function supportsAiSessionSubscriptionLoginInteraction(
  capability: unknown,
  interaction: AiSessionSubscriptionLoginInteraction,
) {
  return normalizeAiSessionSubscriptionCapabilities(capability).loginInteractions.includes(interaction);
}

export function normalizeAiSessionReasoningEffortCapabilities(
  capability: unknown,
): AiSessionReasoningEffortCapabilities {
  const parsed = AiSessionProviderCapabilitySchema.safeParse(capability);
  return AiSessionReasoningEffortCapabilitiesSchema.parse(
    parsed.success ? parsed.data.reasoningEffort : undefined,
  );
}

export function normalizeAiSessionHierarchyCapabilities(
  capability: unknown,
): AiSessionHierarchyCapabilities {
  const parsed = AiSessionProviderCapabilitySchema.safeParse(capability);
  return AiSessionHierarchyCapabilitiesSchema.parse(
    parsed.success ? parsed.data.hierarchy : undefined,
  );
}

export function normalizeAiSessionMentionCapabilities(
  capability: unknown,
): AiSessionMentionCapabilities {
  const parsed = AiSessionProviderCapabilitySchema.safeParse(capability);
  return AiSessionMentionCapabilitiesSchema.parse(
    parsed.success ? parsed.data.mentions : undefined,
  );
}

export function hasAiSessionMentions(capabilities: AiSessionMentionCapabilities) {
  return capabilities.files
    || capabilities.directories
    || capabilities.skills
    || capabilities.plugins
    || capabilities.apps
    || capabilities.terminal
    || capabilities.aiSessions
    || capabilities.references.instances === true
    || capabilities.browserTabs;
}

export function supportsAiSessionMentionKind(
  capabilities: AiSessionMentionCapabilities,
  kind: AiSessionReferenceKind,
) {
  if (kind === "file") return capabilities.files;
  if (kind === "directory") return capabilities.directories;
  if (kind === "skill") return capabilities.skills;
  if (kind === "plugin") return capabilities.plugins;
  if (kind === "app") return capabilities.apps;
  return supportsAiSessionResourceMentionKind(capabilities, kind);
}

export function supportsAiSessionMentionReferenceKind(
  capabilities: AiSessionMentionCapabilities,
  kind: AiSessionReferenceKind,
) {
  if (kind === "file") return capabilities.references.files;
  if (kind === "directory") return capabilities.references.directories;
  if (isAiSessionResourceMentionKind(kind)) {
    return supportsAiSessionResourceMentionReferenceKind(capabilities, kind);
  }
  // Skill, plugin, and app references predate the additive workspace-reference
  // capability, so their existing mention support remains authoritative.
  return supportsAiSessionMentionKind(capabilities, kind);
}

/** Resource candidates must also bind a structured reference; never fall back to their URI as plain text. */
export function supportsAiSessionComposerMentionKind(
  capabilities: AiSessionMentionCapabilities,
  kind: AiSessionReferenceKind,
) {
  if (!supportsAiSessionMentionKind(capabilities, kind)) return false;
  return !isAiSessionResourceMentionKind(kind) || supportsAiSessionMentionReferenceKind(capabilities, kind);
}

export function supportsAiSessionResourceMentionKind(
  capabilities: AiSessionMentionCapabilities,
  kind: AiSessionResourceReferenceKind,
) {
  if (kind === "instance") return capabilities.references.instances === true;
  if (kind === "terminal") return capabilities.terminal;
  if (kind === "ai-session") return capabilities.aiSessions;
  return capabilities.browserTabs;
}

export function supportsAiSessionResourceMentionReferenceKind(
  capabilities: AiSessionMentionCapabilities,
  kind: AiSessionResourceReferenceKind,
) {
  if (kind === "instance") return capabilities.references.instances === true;
  if (kind === "terminal") return capabilities.references.terminal;
  if (kind === "ai-session") return capabilities.references.aiSessions;
  return capabilities.references.browserTabs;
}

export function supportsAiSessionSubagentHierarchy(capability: unknown) {
  return normalizeAiSessionHierarchyCapabilities(capability).subagents;
}

export function supportsAiSessionProviderNextInputSuggestion(capability: unknown) {
  return normalizeAiSessionHierarchyCapabilities(capability).nextInputSuggestion;
}

export function normalizeAiSessionConsumerHierarchyCapabilities(value: unknown): AiSessionConsumerHierarchyCapabilities {
  return AiSessionConsumerHierarchyCapabilitiesSchema.parse(value);
}

export function supportsAiSessionConsumerNextInputSuggestion(value: unknown) {
  return normalizeAiSessionConsumerHierarchyCapabilities(value).nextInputSuggestion;
}

export function supportsAiSessionProviderRename(capability: unknown) {
  const parsed = AiSessionProviderCapabilitySchema.safeParse(capability);
  return parsed.success && parsed.data.actions.rename;
}

export function supportsAiSessionHistoryResume(agent: string, capability: unknown) {
  const parsed = AiSessionProviderCapabilitySchema.safeParse(capability);
  if (parsed.success && parsed.data.actions.historyResume !== undefined) return parsed.data.actions.historyResume;
  // Compatibility for v0.0.61: the three native providers had history resume without an explicit capability.
  return ["codex", "claude", "opencode"].includes(agent);
}
