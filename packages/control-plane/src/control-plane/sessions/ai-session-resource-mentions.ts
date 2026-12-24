import {
  AI_SESSION_RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH,
  AI_SESSION_RESOURCE_MENTION_MAX_CANDIDATES,
  AI_SESSION_RESOURCE_MENTION_SUMMARY_MAX_LENGTH,
  AiSessionResourceMentionCatalogSchema,
  createAiSessionResourceMentionPath,
  parseAiSessionInstanceMentionPath,
  parseAiSessionResourceMentionPath,
  type AiSessionReference,
  type AiSessionResourceMentionCandidate,
  type AiSessionResourceMentionCatalog,
  type AiSessionResourceMentionStatus,
  type AiSessionSummary,
} from "@task-handoff/protocol/ai-sessions";

const RESOURCE_MENTION_NAME_MAX_LENGTH = 240;
const RESOURCE_MENTION_QUERY_MAX_LENGTH = 240;
const RESOURCE_MENTION_CWD_MAX_LENGTH = 4096;
const RESOURCE_MENTION_INSTANCE_NAME_MAX_LENGTH = 240;
const RESOURCE_MENTION_MAX_CANDIDATES = AI_SESSION_RESOURCE_MENTION_MAX_CANDIDATES;
const AI_SESSION_MENTION_RESERVED_CANDIDATES = Math.floor(RESOURCE_MENTION_MAX_CANDIDATES / 2);
const AI_SESSION_MENTION_RECENT_LIMIT = 5;

export type ControlPlaneAiSessionMentionSource = {
  instanceId: string;
  instanceName?: string | undefined;
  session: AiSessionSummary;
};

export type AiSessionReferenceAvailabilityInput = {
  references: readonly AiSessionReference[];
  currentInstanceId: string;
  currentSessionId: string;
  sessions: readonly ControlPlaneAiSessionMentionSource[];
  visibleInstanceIds: ReadonlySet<string>;
};

type RankedAiSessionMentionCandidate = {
  candidate: AiSessionResourceMentionCandidate;
  currentInstance: boolean;
  updatedAt: number;
  search: readonly string[];
};

/**
 * Builds AI Session mention candidates from the Control Plane's authoritative
 * session projection. The current controlled instance contributes its local
 * sessions, and every other visible instance contributes sessions from the
 * same Control Plane snapshot. The edited session is never a valid target.
 */
export function buildControlPlaneAiSessionMentionCandidates(input: {
  currentInstanceId: string;
  currentSessionId: string;
  query?: string;
  sessions: readonly ControlPlaneAiSessionMentionSource[];
}): AiSessionResourceMentionCandidate[] {
  const query = truncateText(input.query?.trim() || "", RESOURCE_MENTION_QUERY_MAX_LENGTH).toLowerCase();
  const ranked: RankedAiSessionMentionCandidate[] = [];
  for (const source of input.sessions) {
    if (source.instanceId === input.currentInstanceId && source.session.id === input.currentSessionId) continue;
    const candidate = aiSessionCandidate(source, input.currentInstanceId);
    if (!candidate) continue;
    if (query && !candidate.search.some((value) => value.toLowerCase().includes(query))) continue;
    ranked.push(candidate);
  }
  ranked.sort((left, right) => (
    right.updatedAt - left.updatedAt
    || Number(right.currentInstance) - Number(left.currentInstance)
    || compareText(left.candidate.path, right.candidate.path)
  ));
  const limit = query ? RESOURCE_MENTION_MAX_CANDIDATES : AI_SESSION_MENTION_RECENT_LIMIT;
  return ranked.slice(0, limit).map((entry) => entry.candidate);
}

/**
 * Merges the current instance's Terminal catalog with Control Plane AI Session
 * candidates without allowing one category to consume the whole response.
 */
export function mergeAiSessionResourceMentionCatalog(
  terminal: AiSessionResourceMentionCatalog,
  aiSessions: readonly AiSessionResourceMentionCandidate[],
): AiSessionResourceMentionCatalog {
  const reservedAiSessions = Math.min(aiSessions.length, AI_SESSION_MENTION_RESERVED_CANDIDATES);
  const terminalLimit = Math.max(0, RESOURCE_MENTION_MAX_CANDIDATES - reservedAiSessions);
  const terminals = terminal.candidates.slice(0, terminalLimit);
  const remaining = RESOURCE_MENTION_MAX_CANDIDATES - terminals.length;
  return AiSessionResourceMentionCatalogSchema.parse({
    ...terminal,
    candidates: [
      ...terminals,
      ...aiSessions.slice(0, remaining),
    ],
  });
}

/**
 * Validates references that cross a controlled-instance boundary before the
 * Control Plane forwards the message. Same-instance AI Sessions stay validated
 * by the instance's live registry; cross-instance targets must still be visible
 * and present in the authoritative Control Plane snapshot.
 */
export function assertAiSessionReferenceTargets(input: AiSessionReferenceAvailabilityInput) {
  const available = new Set(input.sessions.map((source) => (
    `${source.instanceId}\u0000${source.session.id}`
  )));
  for (const reference of input.references) {
    if (reference.kind === "instance") {
      const target = parseAiSessionInstanceMentionPath(reference.path);
      if (!target || !input.visibleInstanceIds.has(target)) {
        throw aiSessionReferenceError("AI_SESSION_REFERENCE_UNAVAILABLE", `Instance reference is not available: ${reference.name}`, 409);
      }
      continue;
    }
    if (reference.kind !== "ai-session") continue;
    const parsed = parseAiSessionResourceMentionPath("ai-session", reference.path);
    if (!parsed) {
      throw aiSessionReferenceError("AI_SESSION_REFERENCE_INVALID", "AI Session reference path is invalid.", 400);
    }
    if (parsed.instanceId === input.currentInstanceId) {
      if (parsed.resourceId === input.currentSessionId) {
        throw aiSessionReferenceError(
          "AI_SESSION_REFERENCE_UNAVAILABLE",
          `AI Session reference cannot target the current session: ${reference.name}`,
          409,
        );
      }
      continue;
    }
    if (!input.visibleInstanceIds.has(parsed.instanceId)) {
      throw aiSessionReferenceError(
        "AI_SESSION_REFERENCE_UNAVAILABLE",
        `AI Session reference is not visible: ${reference.name}`,
        409,
      );
    }
    if (!available.has(`${parsed.instanceId}\u0000${parsed.resourceId}`)) {
      throw aiSessionReferenceError(
        "AI_SESSION_REFERENCE_UNAVAILABLE",
        `AI Session reference is no longer available: ${reference.name}`,
        409,
      );
    }
  }
}

function aiSessionReferenceError(code: string, message: string, statusCode: number) {
  return Object.assign(new Error(message), { code, statusCode });
}

function aiSessionCandidate(
  source: ControlPlaneAiSessionMentionSource,
  currentInstanceId: string,
): RankedAiSessionMentionCandidate | undefined {
  const session = source.session;
  const id = session.id.trim();
  const cwd = truncateText(session.cwd?.trim() || "", RESOURCE_MENTION_CWD_MAX_LENGTH);
  if (!id || !cwd) return undefined;
  const path = createAiSessionResourceMentionPath("ai-session", source.instanceId, id);
  const title = truncateText(
    truncateText(session.title?.trim() || "", RESOURCE_MENTION_NAME_MAX_LENGTH)
      || truncateText(session.userPrompt?.trim() || "", RESOURCE_MENTION_NAME_MAX_LENGTH)
      || truncateText(session.summary?.trim() || "", RESOURCE_MENTION_NAME_MAX_LENGTH)
      || id,
    RESOURCE_MENTION_NAME_MAX_LENGTH,
  );
  const instanceName = truncateText(
    source.instanceName?.trim() || source.instanceId,
    RESOURCE_MENTION_INSTANCE_NAME_MAX_LENGTH,
  );
  const phase = session.phase?.trim() || "unknown";
  const description = truncateText(
    [instanceName, session.agent]
      .filter(Boolean)
      .join(" · "),
    AI_SESSION_RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH,
  );
  const summary = truncateText(
    session.summary?.trim() || "",
    AI_SESSION_RESOURCE_MENTION_SUMMARY_MAX_LENGTH,
  );
  const updatedAt = Date.parse(session.updatedAt);
  return {
    candidate: {
      kind: "ai-session",
      name: title,
      ...(description ? { description } : {}),
      path,
      status: session.status as AiSessionResourceMentionStatus,
      cwd,
      ...(summary ? { summary } : {}),
    },
    currentInstance: source.instanceId === currentInstanceId,
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : Number.NEGATIVE_INFINITY,
    search: [
      title,
      instanceName,
      source.instanceId,
      session.agent,
      phase,
      cwd,
      session.status,
      summary,
    ].filter(Boolean),
  };
}

function truncateText(value: string, maxLength: number) {
  const characters = Array.from(value);
  return characters.length <= maxLength ? value : characters.slice(0, maxLength).join("");
}

function compareText(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}
