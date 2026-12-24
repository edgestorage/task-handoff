import {
  AI_SESSION_BROWSER_TARGET_MENTION_DESCRIPTION_MAX_LENGTH,
  AI_SESSION_BROWSER_TARGET_MENTION_MAX_CANDIDATES,
  AI_SESSION_RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH,
  AI_SESSION_RESOURCE_MENTION_MAX_CANDIDATES,
  AI_SESSION_RESOURCE_MENTION_SUMMARY_MAX_LENGTH,
  AiSessionBrowserTargetMentionCatalogSchema,
  AiSessionResourceMentionCatalogSchema,
  AiSessionResourceMentionStatusSchema,
  createAiSessionBrowserTargetMentionPath,
  createAiSessionResourceMentionPath,
  parseAiSessionBrowserTargetMentionPath,
  parseAiSessionInstanceMentionPath,
  isAiSessionResourceMentionKind,
  type AiSessionResourceReferenceKind,
  parseAiSessionResourceMentionPath,
  type AiSessionReference,
  type AiSessionBrowserTargetMentionCandidate,
  type AiSessionBrowserTargetMentionCatalog,
  type AiSessionResourceMentionCandidate,
  type AiSessionResourceMentionCatalog,
  type AiSessionResourceMentionStatus,
  type AiSessionStatus,
} from "@task-handoff/protocol/ai-sessions";
import { normalizeAppSessionStatus } from "@task-handoff/protocol/app-sessions";
import { EmbeddedBrowserPageHostSchema, type EmbeddedBrowserPageHost } from "@task-handoff/protocol/embedded-browser-control";
import { aiSessionControlError } from "./ai-session-errors.ts";

const RESOURCE_MENTION_NAME_MAX_LENGTH = 240;
const RESOURCE_MENTION_QUERY_MAX_LENGTH = 240;
const RESOURCE_MENTION_CWD_MAX_LENGTH = 4096;
const RESOURCE_MENTION_ID_MAX_LENGTH = 240;
const TERMINAL_DISPATCH_CWD_MAX_LENGTH = 1000;
const TERMINAL_DISPATCH_APP_ID_MAX_LENGTH = 160;
const TERMINAL_DISPATCH_STATUS_MAX_LENGTH = 40;
const TERMINAL_DISPATCH_UPDATED_AT_MAX_LENGTH = 64;
const TERMINAL_DISPATCH_PATH_MAX_LENGTH = 600;
const TERMINAL_DISPATCH_READ_TAIL_LINES = 200;
const AI_SESSION_DISPATCH_AGENT_MAX_LENGTH = 80;
const AI_SESSION_DISPATCH_PHASE_MAX_LENGTH = 40;
const AI_SESSION_DISPATCH_CWD_MAX_LENGTH = 1000;
const AI_SESSION_DISPATCH_SUMMARY_MAX_LENGTH = 1000;
const AI_SESSION_DISPATCH_LATEST_TURN_MAX_LENGTH = 1000;
const AI_SESSION_DISPATCH_PROMPT_MAX_LENGTH = 400;
const AI_SESSION_DISPATCH_RESULT_MAX_LENGTH = 600;
const AI_SESSION_DISPATCH_READ_TAIL_LINES = 200;
const TERMINAL_DISPATCH_TRUNCATION_MARKER = "...[truncated]";
const TERMINAL_DISPATCH_HEADER = "[Referenced resources - metadata only]";
const TERMINAL_DISPATCH_FOOTER = "[/Referenced resources]";

export const AI_SESSION_RESOURCE_DISPATCH_CONTEXT_MAX_LENGTH = 16 * 1024;
export const AI_SESSION_RESOURCE_DISPATCH_ITEM_MAX_LENGTH = 4 * 1024;
export const AI_SESSION_TERMINAL_DISPATCH_CONTEXT_MAX_LENGTH = AI_SESSION_RESOURCE_DISPATCH_CONTEXT_MAX_LENGTH;
export const AI_SESSION_TERMINAL_DISPATCH_ITEM_MAX_LENGTH = AI_SESSION_RESOURCE_DISPATCH_ITEM_MAX_LENGTH;

export type ResourceMentionCatalogInput = {
  session: Pick<AiSessionStatus, "id" | "cwd">;
  instanceId: string;
  appSessions: readonly unknown[];
  query?: string;
};

export type BrowserTargetMentionCatalogInput = {
  sessionId: string;
  instanceId: string;
  pages: readonly unknown[];
  query?: string;
};

export type TerminalResourceDispatchContextInput = {
  instanceId: string;
  appSessions: readonly unknown[];
  references: readonly AiSessionReference[];
};

export type ResourceDispatchContextInput = TerminalResourceDispatchContextInput & {
  currentSessionId: string;
  aiSessions: readonly unknown[];
  browserPages?: readonly unknown[];
};

export type TerminalResourceTarget = {
  id: string;
  appId: string;
  title: string;
  status: "running";
  cwd: string;
  updatedAt?: string;
  path: string;
};

export type AiSessionResourceTarget = {
  id: string;
  agent: string;
  title: string;
  status: AiSessionResourceMentionStatus;
  phase: string;
  cwd: string;
  summary?: string;
  updatedAt?: string;
  transcriptPath?: string;
  path: string;
};

export type BrowserTargetResourceTarget = {
  id: string;
  title: string;
  url: string;
  status: "ready";
  pageHost: EmbeddedBrowserPageHost;
  path: string;
};

type RankedResourceCandidate = {
  candidate: AiSessionResourceMentionCandidate;
  id: string;
  updatedAt: number;
  search: readonly string[];
};

type AiSessionDispatchTarget = AiSessionResourceTarget & {
  latestTurn?: string;
};

type ResourceDispatchBlock = {
  kind: AiSessionResourceReferenceKind;
  text: string;
};

/**
 * Builds the session-scoped Terminal catalog from the controlled instance's
 * authoritative App Session list. AI Sessions are owned by the Control Plane
 * projection because mentions may target sessions on other instances.
 * Records may come from persisted metadata, so malformed entries are ignored
 * individually.
 */
export function buildResourceMentionCatalog(input: ResourceMentionCatalogInput): AiSessionResourceMentionCatalog {
  const cwd = truncateText(stringValue(input.session.cwd), RESOURCE_MENTION_CWD_MAX_LENGTH);
  if (!cwd) {
    throw aiSessionControlError("AI_SESSION_CWD_NOT_FOUND", "AI session has no accessible working directory.", 409);
  }
  const query = truncateText(stringValue(input.query), RESOURCE_MENTION_QUERY_MAX_LENGTH);
  // Validate the instance identity once instead of silently returning an empty
  // catalog when the canonical URI prefix cannot be built.
  createAiSessionResourceMentionPath("terminal", input.instanceId, "candidate");

  const normalizedQuery = query.toLowerCase();
  const ranked: RankedResourceCandidate[] = [];
  for (const value of input.appSessions) {
    const candidate = terminalCandidate(value, input.instanceId);
    if (!candidate) continue;
    if (normalizedQuery && !resourceCandidateMatches(candidate, normalizedQuery)) continue;
    ranked.push(candidate);
  }
  ranked.sort((left, right) => right.updatedAt - left.updatedAt || compareText(left.id, right.id));

  return AiSessionResourceMentionCatalogSchema.parse({
    sessionId: input.session.id,
    cwd,
    query,
    candidates: ranked.slice(0, AI_SESSION_RESOURCE_MENTION_MAX_CANDIDATES).map((entry) => entry.candidate),
  });
}

/**
 * Builds the browser-target catalog from the controlled instance's
 * authoritative ready page registry. Discovery never reads page content,
 * creates a CDP token, or takes a writer lease.
 */
export function buildBrowserTargetMentionCatalog(
  input: BrowserTargetMentionCatalogInput,
): AiSessionBrowserTargetMentionCatalog {
  // Validate the instance identity once instead of silently returning an empty
  // catalog when the canonical URI prefix cannot be built.
  createAiSessionBrowserTargetMentionPath(input.instanceId, "candidate");
  const query = truncateText(stringValue(input.query), RESOURCE_MENTION_QUERY_MAX_LENGTH);
  const normalizedQuery = query.toLowerCase();
  const candidates = input.pages.flatMap((value) => {
    const candidate = browserTargetCandidate(value, input.instanceId);
    if (!candidate || (normalizedQuery && !candidate.search.some((field) => field.toLowerCase().includes(normalizedQuery)))) {
      return [];
    }
    return [candidate];
  });
  candidates.sort((left, right) => compareText(left.id, right.id));
  return AiSessionBrowserTargetMentionCatalogSchema.parse({
    sessionId: input.sessionId,
    query,
    candidates: candidates.slice(0, AI_SESSION_BROWSER_TARGET_MENTION_MAX_CANDIDATES).map((entry) => entry.candidate),
  });
}

function browserTargetCandidate(
  value: unknown,
  instanceId: string,
): { id: string; candidate: AiSessionBrowserTargetMentionCandidate; search: string[] } | undefined {
  const target = normalizeBrowserTargetResourceTarget(value, instanceId);
  if (!target) return undefined;
  return {
    id: target.id,
    candidate: {
      kind: "browser-tab",
      name: truncateText(target.title, RESOURCE_MENTION_NAME_MAX_LENGTH),
      description: truncateText(
        `${target.pageHost} · ${target.url}`,
        AI_SESSION_BROWSER_TARGET_MENTION_DESCRIPTION_MAX_LENGTH,
      ),
      path: target.path,
      targetId: target.id,
      url: target.url,
      status: target.status,
      pageHost: target.pageHost,
    },
    search: [target.title, target.url, target.id, target.pageHost],
  };
}

function normalizeBrowserTargetResourceTarget(
  value: unknown,
  instanceId: string,
): BrowserTargetResourceTarget | undefined {
  const record = objectRecord(value);
  if (!record || stringValue(record.state) !== "ready") return undefined;
  if (stringValue(record.instanceId) !== instanceId) return undefined;
  const id = stringValue(record.tabRef);
  if (!id || codePointLength(id) > RESOURCE_MENTION_ID_MAX_LENGTH) return undefined;
  const pageHost = EmbeddedBrowserPageHostSchema.safeParse(record.pageHost);
  if (!pageHost.success) return undefined;
  const url = stringValue(record.url) || "about:blank";
  if (codePointLength(url) > RESOURCE_MENTION_CWD_MAX_LENGTH) return undefined;
  let path: string;
  try {
    path = createAiSessionBrowserTargetMentionPath(instanceId, id);
  } catch {
    return undefined;
  }
  return {
    id,
    title: stringValue(record.title) || urlHostname(url) || id,
    url,
    status: "ready",
    pageHost: pageHost.data,
    path,
  };
}

function urlHostname(value: string) {
  try {
    return new URL(value).hostname;
  } catch {
    return "";
  }
}

function terminalCandidate(value: unknown, instanceId: string): RankedResourceCandidate | undefined {
  const target = normalizeTerminalResourceTarget(value, instanceId);
  if (!target) return undefined;
  const updatedAt = Date.parse(target.updatedAt || "");
  return {
    id: target.id,
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : Number.NEGATIVE_INFINITY,
    candidate: {
      kind: "terminal",
      name: truncateText(target.title, RESOURCE_MENTION_NAME_MAX_LENGTH),
      description: truncateText(target.appId, AI_SESSION_RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH),
      path: target.path,
      status: target.status,
      cwd: target.cwd,
    },
    search: [target.title, target.appId, target.cwd, target.status],
  };
}

export function normalizeTerminalResourceTarget(
  value: unknown,
  instanceId: string,
): TerminalResourceTarget | undefined {
  const record = objectRecord(value);
  if (!record || stringValue(record.kind) !== "tty") return undefined;

  const status = normalizeAppSessionStatus(typeof record.status === "string" ? record.status : undefined);
  // The TTY WebSocket only attaches running sessions, so stopped and transient
  // sessions are not valid mention targets.
  if (status !== "running") return undefined;

  const id = stringValue(record.id);
  const appId = stringValue(record.appId);
  const cwd = appSessionCwd(record);
  if (!id || !appId || !cwd) return undefined;
  if (codePointLength(id) > RESOURCE_MENTION_ID_MAX_LENGTH || codePointLength(cwd) > RESOURCE_MENTION_CWD_MAX_LENGTH) return undefined;

  let path: string;
  try {
    path = createAiSessionResourceMentionPath("terminal", instanceId, id);
  } catch {
    return undefined;
  }
  return {
    id,
    appId,
    title: stringValue(record.title) || appId,
    status: "running",
    cwd,
    updatedAt: stringValue(record.updatedAt) || stringValue(record.createdAt) || undefined,
    path,
  };
}

/**
 * Normalizes one AI Session for discovery and dispatch. The current session is
 * never a target: a session cannot meaningfully mention itself.
 */
export function normalizeAiSessionResourceTarget(
  value: unknown,
  instanceId: string,
  currentSessionId: string,
): AiSessionResourceTarget | undefined {
  const record = objectRecord(value);
  if (!record) return undefined;
  const id = stringValue(record.id);
  if (!id || id === currentSessionId) return undefined;
  if (codePointLength(id) > RESOURCE_MENTION_ID_MAX_LENGTH) return undefined;

  const cwd = stringValue(record.cwd);
  if (!cwd || codePointLength(cwd) > RESOURCE_MENTION_CWD_MAX_LENGTH) return undefined;

  let path: string;
  try {
    path = createAiSessionResourceMentionPath("ai-session", instanceId, id);
  } catch {
    return undefined;
  }
  const agent = truncateText(stringValue(record.agent), 80);
  const title = stringValue(record.title) || stringValue(record.userPrompt) || stringValue(record.summary) || id;
  const summaryValue = truncateDispatchText(
    stringValue(record.summary),
    AI_SESSION_RESOURCE_MENTION_SUMMARY_MAX_LENGTH,
  );
  const statusValue = stringValue(record.status).toLowerCase();
  const parsedStatus = AiSessionResourceMentionStatusSchema.safeParse(statusValue);
  const transcriptPath = stringValue(record.transcriptPath);
  return {
    id,
    agent,
    title,
    status: parsedStatus.success ? parsedStatus.data : "unknown",
    phase: truncateText(stringValue(record.phase) || "unknown", 40),
    cwd,
    ...(summaryValue ? { summary: summaryValue } : {}),
    updatedAt: stringValue(record.updatedAt) || undefined,
    ...(transcriptPath && codePointLength(transcriptPath) <= 4096 ? { transcriptPath } : {}),
    path,
  };
}

/**
 * Resolves Terminal and AI Session references against the current controlled
 * instance and returns provider-only context. The caller keeps the stored user
 * text and references unchanged; this function never reads full resource
 * content.
 */
export function buildResourceDispatchContext(input: ResourceDispatchContextInput): string | undefined {
  const resourceReferences = input.references.filter((reference) =>
    isAiSessionResourceMentionKind(reference.kind)
  );
  if (!resourceReferences.length) return undefined;
  if (!input.instanceId) {
    throw aiSessionControlError(
      "AI_SESSION_REFERENCE_UNAVAILABLE",
      "Resource references require a controlled-instance identity.",
      409,
    );
  }

  const terminalById = new Map<string, TerminalResourceTarget>();
  for (const value of input.appSessions) {
    const target = normalizeTerminalResourceTarget(value, input.instanceId);
    if (target && !terminalById.has(target.id)) terminalById.set(target.id, target);
  }
  const aiSessionById = new Map<string, AiSessionDispatchTarget>();
  for (const value of input.aiSessions) {
    const target = normalizeAiSessionResourceTarget(value, input.instanceId, input.currentSessionId);
    const record = objectRecord(value);
    if (target && record && !aiSessionById.has(target.id)) {
      aiSessionById.set(target.id, { ...target, latestTurn: aiSessionLatestTurnContext(record) });
    }
  }
  const browserTargetById = new Map<string, BrowserTargetResourceTarget>();
  for (const value of input.browserPages || []) {
    const target = normalizeBrowserTargetResourceTarget(value, input.instanceId);
    if (target && !browserTargetById.has(target.id)) browserTargetById.set(target.id, target);
  }

  const seen = new Set<string>();
  const blocks: ResourceDispatchBlock[] = [];
  for (const reference of resourceReferences) {
    const key = `${reference.kind}\u0000${reference.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (reference.kind === "instance") {
      const target = parseAiSessionInstanceMentionPath(reference.path);
      if (!target) throw aiSessionControlError("AI_SESSION_REFERENCE_INVALID", "Instance reference path is invalid.", 400);
      blocks.push({ kind: "instance", text: [
        `Instance: ${truncateDispatchText(reference.name, RESOURCE_MENTION_NAME_MAX_LENGTH)}`,
        `- instanceId: ${target}`,
        `- reference: ${reference.path}`,
        "- inspect: thctl instance show <instanceId> --json",
      ].join("\n") });
      continue;
    }
    if (reference.kind === "terminal") {
      const parsed = parseAiSessionResourceMentionPath("terminal", reference.path);
      if (!parsed) {
        throw aiSessionControlError("AI_SESSION_REFERENCE_INVALID", "Terminal reference path is invalid.", 400);
      }
      if (parsed.instanceId !== input.instanceId) {
        throw aiSessionControlError(
          "AI_SESSION_REFERENCE_UNAVAILABLE",
          `Terminal reference belongs to another instance: ${reference.name}`,
          409,
        );
      }
      const target = terminalById.get(parsed.resourceId);
      if (!target) {
        throw aiSessionControlError(
          "AI_SESSION_REFERENCE_UNAVAILABLE",
          `Terminal reference is not available in the current instance: ${reference.name}`,
          409,
        );
      }
      blocks.push({ kind: "terminal", text: terminalDispatchBlock(target, input.instanceId) });
      continue;
    }

    if (reference.kind === "browser-tab") {
      const parsed = parseAiSessionBrowserTargetMentionPath(reference.path);
      if (!parsed) {
        throw aiSessionControlError("AI_SESSION_REFERENCE_INVALID", "Browser tab reference path is invalid.", 400);
      }
      if (parsed.instanceId !== input.instanceId) {
        throw aiSessionControlError(
          "AI_SESSION_REFERENCE_UNAVAILABLE",
          `Browser tab reference belongs to another instance: ${reference.name}`,
          409,
        );
      }
      const target = browserTargetById.get(parsed.resourceId);
      if (!target) {
        throw aiSessionControlError(
          "AI_SESSION_REFERENCE_UNAVAILABLE",
          `Browser tab reference is not available in the current instance: ${reference.name}`,
          409,
        );
      }
      blocks.push({ kind: "browser-tab", text: browserTargetDispatchBlock(target) });
      continue;
    }

    const parsed = parseAiSessionResourceMentionPath("ai-session", reference.path);
    if (!parsed) {
      throw aiSessionControlError("AI_SESSION_REFERENCE_INVALID", "AI Session reference path is invalid.", 400);
    }
    if (parsed.instanceId === input.instanceId && parsed.resourceId === input.currentSessionId) {
      throw aiSessionControlError(
        "AI_SESSION_REFERENCE_UNAVAILABLE",
        `AI Session reference cannot target the current session: ${reference.name}`,
        409,
      );
    }
    if (parsed.instanceId !== input.instanceId) {
      // Cross-instance metadata belongs to the Control Plane. The controlled
      // instance only forwards the canonical target; the agent decides when to
      // read it through thctl.
      blocks.push({ kind: "ai-session", text: crossInstanceAiSessionBlock(reference) });
      continue;
    }
    const target = aiSessionById.get(parsed.resourceId);
    if (!target) {
      throw aiSessionControlError(
        "AI_SESSION_REFERENCE_UNAVAILABLE",
        `AI Session reference is not available in the current instance: ${reference.name}`,
        409,
      );
    }
    blocks.push({ kind: "ai-session", text: aiSessionDispatchBlock(target, input.instanceId) });
  }

  let context = TERMINAL_DISPATCH_HEADER;
  let included = 0;
  for (const block of blocks) {
    const omittedAfterInclusion = blocks.length - included - 1;
    const omission = omittedAfterInclusion
      ? `\n... ${omittedAfterInclusion} more ${resourceReferenceNoun(blocks, omittedAfterInclusion)} omitted by context limit ...`
      : "";
    const candidate = `${context}\n${block.text}${omission}\n${TERMINAL_DISPATCH_FOOTER}`;
    if (codePointLength(candidate) > AI_SESSION_RESOURCE_DISPATCH_CONTEXT_MAX_LENGTH) break;
    context += `\n${block.text}`;
    included += 1;
  }
  const omitted = blocks.length - included;
  if (omitted) {
    context += `\n... ${omitted} more ${resourceReferenceNoun(blocks, omitted)} omitted by context limit ...`;
  }
  return `${context}\n${TERMINAL_DISPATCH_FOOTER}`;
}

/** Backward-compatible Terminal-only entry point used by focused tests. */
export function buildTerminalResourceDispatchContext(input: TerminalResourceDispatchContextInput): string | undefined {
  return buildResourceDispatchContext({
    ...input,
    currentSessionId: "",
    aiSessions: [],
  });
}

function terminalDispatchBlock(target: TerminalResourceTarget, instanceId: string) {
  const title = truncateDispatchText(target.title, RESOURCE_MENTION_NAME_MAX_LENGTH);
  const appId = truncateDispatchText(target.appId, TERMINAL_DISPATCH_APP_ID_MAX_LENGTH);
  const status = truncateDispatchText(target.status, TERMINAL_DISPATCH_STATUS_MAX_LENGTH);
  const cwd = truncateDispatchText(target.cwd, TERMINAL_DISPATCH_CWD_MAX_LENGTH);
  const updatedAt = truncateDispatchText(target.updatedAt || "unknown", TERMINAL_DISPATCH_UPDATED_AT_MAX_LENGTH);
  const path = truncateDispatchText(target.path, TERMINAL_DISPATCH_PATH_MAX_LENGTH);
  const block = [
    `Terminal: ${title}`,
    `- app: ${appId}`,
    `- status: ${status}`,
    `- cwd: ${cwd}`,
    `- updatedAt: ${updatedAt}`,
    `- reference: ${path}`,
    `- read: thctl app-session terminal ${instanceId} ${target.id} --tail ${TERMINAL_DISPATCH_READ_TAIL_LINES}`,
    `- input (only when authorized): thctl app-session terminal-input ${instanceId} ${target.id} --text <text> --enter --yes`,
    `- key (only when authorized): thctl app-session terminal-input ${instanceId} ${target.id} --key <key> --yes`,
  ].join("\n");
  if (codePointLength(block) > AI_SESSION_RESOURCE_DISPATCH_ITEM_MAX_LENGTH) {
    throw aiSessionControlError(
      "AI_SESSION_REFERENCE_INVALID",
      "Terminal reference metadata exceeds the context limit.",
      409,
    );
  }
  return block;
}

function browserTargetDispatchBlock(target: BrowserTargetResourceTarget) {
  const title = truncateDispatchText(target.title, RESOURCE_MENTION_NAME_MAX_LENGTH);
  const url = truncateDispatchText(target.url, TERMINAL_DISPATCH_CWD_MAX_LENGTH);
  const pageHost = truncateDispatchText(target.pageHost, TERMINAL_DISPATCH_STATUS_MAX_LENGTH);
  const path = truncateDispatchText(target.path, TERMINAL_DISPATCH_PATH_MAX_LENGTH);
  const targetId = truncateDispatchText(target.id, RESOURCE_MENTION_ID_MAX_LENGTH);
  const block = [
    `Browser tab: ${title}`,
    `- targetId: ${targetId}`,
    `- status: ${target.status}`,
    `- page host: ${pageHost}`,
    `- url: ${url}`,
    `- reference: ${path}`,
    "- control: call browser_cdp_access for this targetId before using CDP; this mention does not grant browser access.",
  ].join("\n");
  if (codePointLength(block) > AI_SESSION_RESOURCE_DISPATCH_ITEM_MAX_LENGTH) {
    throw aiSessionControlError(
      "AI_SESSION_REFERENCE_INVALID",
      "Browser tab reference metadata exceeds the context limit.",
      409,
    );
  }
  return block;
}

function aiSessionDispatchBlock(target: AiSessionDispatchTarget, instanceId: string) {
  const title = truncateDispatchText(target.title, RESOURCE_MENTION_NAME_MAX_LENGTH);
  const agent = truncateDispatchText(target.agent || "unknown", AI_SESSION_DISPATCH_AGENT_MAX_LENGTH);
  const status = truncateDispatchText(target.status, TERMINAL_DISPATCH_STATUS_MAX_LENGTH);
  const phase = truncateDispatchText(target.phase || "unknown", AI_SESSION_DISPATCH_PHASE_MAX_LENGTH);
  const cwd = truncateDispatchText(target.cwd, AI_SESSION_DISPATCH_CWD_MAX_LENGTH);
  const updatedAt = truncateDispatchText(target.updatedAt || "unknown", TERMINAL_DISPATCH_UPDATED_AT_MAX_LENGTH);
  const path = truncateDispatchText(target.path, TERMINAL_DISPATCH_PATH_MAX_LENGTH);
  const summary = truncateDispatchText(target.summary || "none", AI_SESSION_DISPATCH_SUMMARY_MAX_LENGTH);
  const latestTurn = truncateDispatchText(target.latestTurn || "none", AI_SESSION_DISPATCH_LATEST_TURN_MAX_LENGTH);
  const block = [
    `AI Session: ${title}`,
    `- agent: ${agent}`,
    `- status: ${status}`,
    `- phase: ${phase}`,
    `- cwd: ${cwd}`,
    `- updatedAt: ${updatedAt}`,
    `- reference: ${path}`,
    `- summary: ${summary}`,
    `- latest turn: ${latestTurn}`,
    `- read: thctl ai-session show ${instanceId} ${target.id} --json`,
    ...(target.transcriptPath
      ? [`- transcript: thctl ai-session transcript ${instanceId} ${target.id} --tail ${AI_SESSION_DISPATCH_READ_TAIL_LINES}`]
      : []),
  ].join("\n");
  if (codePointLength(block) > AI_SESSION_RESOURCE_DISPATCH_ITEM_MAX_LENGTH) {
    throw aiSessionControlError(
      "AI_SESSION_REFERENCE_INVALID",
      "AI Session reference metadata exceeds the context limit.",
      409,
    );
  }
  return block;
}

function crossInstanceAiSessionBlock(reference: Pick<AiSessionReference, "name" | "path">) {
  const title = truncateDispatchText(reference.name, RESOURCE_MENTION_NAME_MAX_LENGTH);
  const path = truncateDispatchText(reference.path, TERMINAL_DISPATCH_PATH_MAX_LENGTH);
  const block = [
    `AI Session: ${title}`,
    `- reference: ${path}`,
  ].join("\n");
  if (codePointLength(block) > AI_SESSION_RESOURCE_DISPATCH_ITEM_MAX_LENGTH) {
    throw aiSessionControlError(
      "AI_SESSION_REFERENCE_INVALID",
      "AI Session reference metadata exceeds the context limit.",
      409,
    );
  }
  return block;
}

function aiSessionLatestTurnContext(record: Record<string, unknown>) {
  const turns = Array.isArray(record.turns) ? record.turns : [];
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = objectRecord(turns[index]);
    if (!turn) continue;
    const userMessages = Array.isArray(turn.userMessages) ? turn.userMessages : [];
    const userMessageText = userMessages
      .map((message) => stringValue(objectRecord(message)?.text))
      .filter(Boolean)
      .at(-1);
    const prompt = truncateDispatchText(
      stringValue(turn.userPrompt) || userMessageText || "",
      AI_SESSION_DISPATCH_PROMPT_MAX_LENGTH,
    );
    const result = truncateDispatchText(
      stringValue(turn.summary) || stringValue(turn.lastMessage) || "",
      AI_SESSION_DISPATCH_RESULT_MAX_LENGTH,
    );
    if (!prompt && !result) continue;
    const identity = [stringValue(turn.id), stringValue(turn.status)].filter(Boolean).join(" ");
    return truncateDispatchText([
      identity ? `${identity}:` : "",
      prompt ? `prompt: ${prompt}` : "",
      result ? `result: ${result}` : "",
    ].filter(Boolean).join(" "), AI_SESSION_DISPATCH_LATEST_TURN_MAX_LENGTH);
  }
  return truncateDispatchText(
    stringValue(record.lastMessage) || stringValue(record.summary) || "",
    AI_SESSION_DISPATCH_LATEST_TURN_MAX_LENGTH,
  );
}

function resourceReferenceNoun(blocks: readonly ResourceDispatchBlock[], count: number) {
  const noun = blocks.every((block) => block.kind === "terminal")
    ? "Terminal reference"
    : blocks.every((block) => block.kind === "ai-session")
    ? "AI Session reference"
    : blocks.every((block) => block.kind === "browser-tab")
    ? "browser tab reference"
    : "resource reference";
  return `${noun}${count === 1 ? "" : "s"}`;
}

function resourceCandidateMatches(candidate: RankedResourceCandidate, normalizedQuery: string) {
  return candidate.search.some((field) => field.toLowerCase().includes(normalizedQuery));
}

function appSessionCwd(record: Record<string, unknown>) {
  const workspace = objectRecord(record.workspace);
  const tty = objectRecord(record.tty);
  const launch = objectRecord(record.launch);
  return stringValue(workspace?.cwd) || stringValue(tty?.cwd) || stringValue(launch?.cwd);
}

function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function codePointLength(value: string) {
  return Array.from(value).length;
}

function truncateText(value: string, maxLength: number) {
  const characters = Array.from(value);
  return characters.length <= maxLength ? value : characters.slice(0, maxLength).join("");
}

function truncateDispatchText(value: string, maxLength: number) {
  const normalized = value.replace(/\s+/gu, " ").trim();
  const characters = Array.from(normalized);
  if (characters.length <= maxLength) return normalized;
  const marker = Array.from(TERMINAL_DISPATCH_TRUNCATION_MARKER);
  return `${characters.slice(0, Math.max(0, maxLength - marker.length)).join("").trimEnd()}${TERMINAL_DISPATCH_TRUNCATION_MARKER}`;
}

function compareText(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}
