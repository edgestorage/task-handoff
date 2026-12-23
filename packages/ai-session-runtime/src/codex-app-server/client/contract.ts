import type { EventEmitter } from "node:events";
import type { AiSessionApprovalInput, AiSessionReasoningEffort } from "@task-handoff/protocol/ai-sessions";
import type { AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";
import type { CodexApprovalRequest, CodexThread, CodexThreadItemEntry, CodexUserInput, JsonValue } from "../protocol/types";

type CodexApprovalDecision = AiSessionApprovalInput["decision"];

export type CodexTurnPermissionOverrides = {
  approvalPolicy: "on-request" | "never";
  approvalsReviewer: "user" | "auto_review";
  permissions: ":workspace" | ":danger-full-access";
};

export type CodexThreadStartOptions = {
  cwd: string;
  developerInstructions?: string;
  historyMode?: "paginated";
  model?: string;
  modelProvider?: string;
  runtimeWorkspaceRoots?: string[];
  permissions?: CodexTurnPermissionOverrides;
  reasoningEffort?: AiSessionReasoningEffort;
  dynamicTools?: CodexDynamicToolSpec[];
  storyAgentTools?: AiSessionAgentToolName[];
};

export type CodexDynamicToolSpec = {
  type: "function";
  name: string;
  description: string;
  inputSchema: JsonValue;
  deferLoading?: boolean;
};

export type CodexDynamicToolCall = {
  threadId: string;
  turnId: string;
  callId: string;
  namespace?: string;
  tool: string;
  arguments: JsonValue;
};

export type CodexDynamicToolCallResult = {
  contentItems: Array<{ type: "inputText"; text: string }>;
  success: boolean;
};

export type CodexThreadForkOptions = {
  threadId: string;
  lastTurnId?: string;
  cwd?: string;
  model?: string;
  modelProvider?: string;
  reasoningEffort?: AiSessionReasoningEffort;
  storyAgentTools?: AiSessionAgentToolName[];
  developerInstructions?: string;
  ephemeral?: boolean;
  excludeTurns?: boolean;
};

export type CodexThreadResumeOptions = {
  model?: string;
  modelProvider?: string;
  reasoningEffort?: AiSessionReasoningEffort;
  storyAgentTools?: AiSessionAgentToolName[];
  excludeTurns?: boolean;
};

export type CodexThreadTurnsListOptions = {
  limit?: number;
  maxTurns?: number;
  sortDirection?: "asc" | "desc";
  itemsView?: "notLoaded" | "summary" | "full";
};

export type CodexThreadSettings = {
  model?: string;
  effort?: AiSessionReasoningEffort;
};

export type CodexThreadSettingsResult = CodexThreadSettings & {
  modelProvider?: string;
};

export type CodexThreadGoalStatus = "active" | "paused" | "blocked" | "usageLimited" | "budgetLimited" | "complete";

export type CodexThreadGoalSetOptions = {
  origin?: "user" | "automatic";
  objective?: string;
  status?: CodexThreadGoalStatus;
  /** Omit to keep the current budget; null explicitly removes the budget. */
  tokenBudget?: number | null;
};

export type CodexEphemeralStructuredTurnOptions = {
  cwd: string;
  prompt: string;
  outputSchema: JsonValue;
  model: string;
  modelProvider: string;
  reasoningEffort?: AiSessionReasoningEffort;
};

export type CodexThreadForkCapabilities = {
  fullHistory: boolean;
  throughTurn: boolean;
};

export type CodexSideChatCapabilities = {
  ephemeral: boolean;
};

export type CodexAppServerClientLike = EventEmitter & {
  start: () => Promise<void>;
  stop: () => void;
  /**
   * Mirrors the writability guard `request()` uses. A generation cached as
   * "ready" can lose its transport without the close event arriving first, so
   * the connection manager probes this before handing the client to a caller.
   */
  isConnected?: () => boolean;
  listLoadedThreadIds: () => Promise<string[]>;
  readCodexAccount?: () => Promise<JsonValue>;
  readCodexAuthStatus?: () => Promise<JsonValue>;
  readCodexConfig?: () => Promise<JsonValue>;
  startChatgptDeviceCodeLogin?: () => Promise<JsonValue>;
  startChatgptBrowserLogin?: () => Promise<JsonValue>;
  cancelAccountLogin?: (loginId: string) => Promise<JsonValue>;
  logoutAccount?: () => Promise<JsonValue>;
  listCodexModels?: (options?: { cursor?: string; limit?: number; includeHidden?: boolean }) => Promise<JsonValue>;
  readAccountRateLimits?: () => Promise<JsonValue>;
  resolveAppServerVersion?: () => Promise<string>;
  threadForkCapabilities?: () => CodexThreadForkCapabilities;
  threadSideChatCapabilities?: () => CodexSideChatCapabilities;
  startThread?: (options: CodexThreadStartOptions) => Promise<CodexThread>;
  updateThreadSettings?: (threadId: string, settings: CodexThreadSettings) => Promise<CodexThreadSettingsResult>;
  supportsThreadSettingsUpdate?: () => boolean;
  forkThread?: (options: CodexThreadForkOptions) => Promise<CodexThread>;
  injectThreadItems?: (threadId: string, items: JsonValue[]) => Promise<void>;
  readThread?: (threadId: string, options?: { includeTurns?: boolean }) => Promise<CodexThread | undefined>;
  listThreadTurns?: (threadId: string, options?: CodexThreadTurnsListOptions) => Promise<JsonValue[] | undefined>;
  listThreadItems?: (threadId: string, turnId?: string) => Promise<CodexThreadItemEntry[] | undefined>;
  supportsPaginatedTimeline?: () => boolean;
  listThreads?: () => Promise<CodexThread[]>;
  activeThreadExists?: (threadId: string) => Promise<boolean>;
  startTurn?: (threadId: string, message: string, inputs?: CodexUserInput[], permissions?: CodexTurnPermissionOverrides) => Promise<{ turnId?: string }>;
  steerTurn?: (threadId: string, turnId: string, message: string, inputs?: CodexUserInput[]) => Promise<{ turnId?: string }>;
  listSkills?: (cwd: string) => Promise<JsonValue>;
  listPlugins?: (cwd: string) => Promise<JsonValue>;
  listApps?: (threadId: string) => Promise<JsonValue>;
  startFuzzyFileSearch?: (sessionId: string, cwd: string) => Promise<void>;
  updateFuzzyFileSearch?: (sessionId: string, query: string) => Promise<void>;
  stopFuzzyFileSearch?: (sessionId: string) => Promise<void>;
  interruptTurn?: (threadId: string, turnId: string) => Promise<void>;
  resumeThread?: (threadId: string, options?: CodexThreadResumeOptions) => Promise<CodexThread | undefined>;
  archiveThread?: (threadId: string) => Promise<void>;
  unarchiveThread?: (threadId: string) => Promise<void>;
  deleteThread?: (threadId: string) => Promise<void>;
  unsubscribeThread?: (threadId: string) => Promise<void>;
  startReview?: (threadId: string) => Promise<{ turnId?: string }>;
  setThreadName?: (threadId: string, name: string) => Promise<void>;
  setThreadGoal?: (threadId: string, options?: CodexThreadGoalSetOptions) => Promise<JsonValue>;
  getThreadGoal?: (threadId: string) => Promise<JsonValue>;
  clearThreadGoal?: (threadId: string, options?: { origin?: "user" | "automatic" }) => Promise<JsonValue>;
  compactThread?: (threadId: string) => Promise<void>;
  runEphemeralStructuredTurn?: (options: CodexEphemeralStructuredTurnOptions) => Promise<string>;
  respondToApproval?: (request: CodexApprovalRequest, decision: CodexApprovalDecision) => Promise<void>;
};
