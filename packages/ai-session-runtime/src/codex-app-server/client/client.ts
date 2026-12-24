import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { Duplex } from "node:stream";
import WebSocket from "ws";
import { commandInvocation } from "@task-handoff/core/core/command-invocation";
import { CODEX_APP_SERVER_LARGE_MESSAGE_BYTES, CODEX_APP_SERVER_MAX_MESSAGE_BYTES } from "@task-handoff/core/core/codex-app-server-wire";
import type { AiSessionApprovalDecision } from "../../ai-session-control";
import type { AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";
import type { CodexDynamicToolCall, CodexDynamicToolCallResult, CodexEphemeralStructuredTurnOptions, CodexSideChatCapabilities, CodexThreadForkCapabilities, CodexThreadForkOptions, CodexThreadGoalSetOptions, CodexThreadStartOptions, CodexTurnPermissionOverrides } from "./contract";
import { approvalResponseForRequest, codexApprovalRequest } from "../protocol/approvals";
import { codexNotification } from "../protocol/events";
import { turnIdFromResult } from "../protocol/turn-control";
import type {
  CodexAppServerEvent,
  CodexApprovalRequest,
  CodexThread,
  CodexThreadItemEntry,
  CodexUserInput,
  JsonValue,
} from "../protocol/types";
import { codexThreadConfig } from "../story-tool-config.ts";

export type CodexAppServerClientMode =
  | { type: "stdio"; command: string }
  | { type: "unix"; command: string; socketPath: string }
  | { type: "ws"; command: string; endpoint: string; tokenFile?: string };

export type CodexAppServerClientOptions = {
  command?: string;
  requestTimeoutMs?: number;
  resolveVersion?: (command: string) => Promise<string>;
  socketPath?: string;
  /** Loopback websocket endpoint of an app-server started with `--listen ws://`. */
  endpoint?: string;
  /** Capability token file the websocket endpoint authenticates with. */
  tokenFile?: string;
  /** Maximum inbound JSON message size accepted from the app-server transport. */
  maxMessageBytes?: number;
  onDynamicToolCall?: (call: CodexDynamicToolCall) => Promise<CodexDynamicToolCallResult>;
  onDiagnostic?: (diagnostic: Record<string, unknown>) => void;
  // Fires once per resolved artifact version so owners can re-publish capability
  // documents that are derived from the app-server version.
  onVersionResolved?: (version: string) => void;
};

type PendingRequest = {
  method: string;
  resolve: (value: JsonValue) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type InboundMessageSummary = {
  bytes: number;
  method?: string;
  id?: number;
  itemType?: string;
  threadId?: string;
  turnId?: string;
};

export class CodexAppServerRpcError extends Error {
  constructor(
    message: string,
    readonly rpcCode?: number,
    readonly rpcData?: unknown,
  ) {
    super(message);
    this.name = "CodexAppServerRpcError";
  }
}

const FULL_HISTORY_FORK_MIN_VERSION = [0, 129, 0] as const;
// `/side` shipped with rust-v0.122.0. Our contract additionally uses the
// paginated `excludeTurns` fork path introduced by the managed 0.145 line, so
// older app-servers must keep the side-chat action hidden.
const SIDE_CHAT_MIN_VERSION = [0, 145, 0] as const;
const MCP_EXPOSURE_SURFACES_MIN_VERSION = [0, 147, 0] as const;
// Compatibility for v0.0.21: managed Codex 0.144.x creates legacy-history
// threads. Starting with v0.0.22, capable Codex versions are asked to create
// paginated threads so Codex owns the authoritative Timeline history.
const NATIVE_TIMELINE_MIN_VERSION = [0, 145, 0] as const;
const STRUCTURED_TURN_TIMEOUT_MS = 30_000;
const STRUCTURED_RESPONSE_MAX_BYTES = 8 * 1024;
const TEMPORARY_THREAD_DISABLED_CONFIG: JsonValue = {
  "features.apps": false,
  "features.code_mode": false,
  "features.code_mode_only": false,
  "features.context_management": false,
  "features.current_time_reminder": false,
  "features.deferred_executor": false,
  "features.enable_fanout": false,
  "features.goals": false,
  "features.hooks": false,
  "features.image_generation": false,
  "features.memories": false,
  "features.multi_agent": false,
  "features.multi_agent_v2": false,
  "features.plugins": false,
  "features.request_permissions_tool": false,
  "features.shell_snapshot": false,
  "features.shell_tool": false,
  "features.standalone_web_search": false,
  "features.token_budget": false,
  "features.tool_suggest": false,
  "features.unified_exec": false,
  "features.view_image": false,
  "orchestrator.skills.enabled": false,
  "skills.include_instructions": false,
  "token_budget.use_history_notes_extension": false,
  "tools.experimental_request_user_input.enabled": false,
  "tools.update_plan.enabled": false,
  web_search: "disabled",
};
const CODEX_VERSION_PATTERN = /(?:^|\s)codex(?:-cli)?\s+v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)(?=\s|$)/i;
const CODEX_THREAD_SOURCE_KINDS = [
  "cli",
  "vscode",
  "exec",
  "appServer",
  "subAgent",
  "subAgentReview",
  "subAgentCompact",
  "subAgentThreadSpawn",
  "subAgentOther",
  "unknown",
] as const;
const CODEX_CONFIG_PATH_SEGMENT = /^[A-Za-z0-9_-]+$/;

function disabledCodexMcpServerConfig(serverNames: string[]): JsonValue {
  return Object.fromEntries(serverNames.map((name) => {
    if (!CODEX_CONFIG_PATH_SEGMENT.test(name)) {
      throw new Error(`Codex MCP server name cannot be represented as a thread config path: ${name}`);
    }
    return [`mcp_servers.${name}.enabled`, false];
  }));
}

export function parseCodexCliVersion(output: string) {
  return output.match(CODEX_VERSION_PATTERN)?.[1];
}

/**
 * Every place that probes or starts the Codex CLI resolves it through
 * `commandInvocation` first. On Windows an npm-installed CLI is a `.cmd` shim:
 * `CreateProcess` cannot load it and a bare token search never finds it, so a
 * direct `spawn`/`execFile` of `codex` fails outright instead of running the
 * CLI. Non-shim commands keep the caller's command so PATH lookup and the
 * existing process contracts are unchanged.
 */
export function codexCliInvocation(
  command: string,
  args: readonly string[],
  options: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {},
) {
  const invocation = commandInvocation(command, args, options);
  return invocation.interpreterWrapped
    ? { executable: invocation.executable, args: invocation.args, env: invocation.env, interpreterWrapped: true as const }
    : { executable: command, args: [...args], env: options.env || process.env, interpreterWrapped: false as const };
}

export function resolveCodexCliVersion(command: string) {
  const launch = codexCliInvocation(command, ["--version"]);
  return new Promise<string>((resolve, reject) => {
    execFile(launch.executable, launch.args, {
      env: launch.env,
      encoding: "utf8",
      // A win32 shim launches cmd.exe plus the Node launcher before the native
      // binary runs, which needs more headroom than the binary alone.
      timeout: launch.interpreterWrapped ? 10_000 : 2_000,
      maxBuffer: 64 * 1024,
    }, (error, stdout, stderr) => {
      const output = `${stdout || ""}\n${stderr || ""}`;
      const version = parseCodexCliVersion(output);
      if (!error && version) {
        resolve(version);
        return;
      }
      reject(Object.assign(
        new Error(`Codex version could not be determined from ${command} --version.`),
        { code: "CODEX_VERSION_DETECTION_FAILED", cause: error || undefined },
      ));
    });
  });
}

export type CodexTimelineHistorySource = "adapter-store" | "codex-native";

export function codexPaginatedTimelineSupported(userAgent: string | undefined) {
  const version = codexVersion(userAgent);
  if (!version) return false;
  const comparison = compareVersion(version, NATIVE_TIMELINE_MIN_VERSION);
  if (comparison !== 0) return comparison > 0;
  const prerelease = userAgent?.match(/0\.145\.0-([a-z]+)\.(\d+)/i);
  if (!prerelease) return true;
  return prerelease[1].toLowerCase() !== "alpha" || Number(prerelease[2]) >= 18;
}

export function codexThreadForkCapabilities(userAgent: string | undefined): CodexThreadForkCapabilities {
  const version = codexVersion(userAgent);
  if (!version) return { fullHistory: false, throughTurn: false };
  // Compatibility for v0.0.21: older managed Codex artifacts may expose the
  // method but predate the stable persistent-fork parameters used below.
  const fullHistory = compareVersion(version, FULL_HISTORY_FORK_MIN_VERSION) >= 0;
  // Codex added stable lastTurnId in the 0.143.0 pre-release line after
  // rust-v0.137.0. Unknown and older managed artifacts must fail closed.
  const throughTurn = compareVersion(version, [0, 143, 0]) >= 0;
  return { fullHistory, throughTurn };
}

export function codexSideChatCapabilities(userAgent: string | undefined): CodexSideChatCapabilities {
  const version = codexVersion(userAgent);
  return {
    ephemeral: Boolean(version && compareVersion(version, SIDE_CHAT_MIN_VERSION) >= 0),
  };
}

export function codexThreadSettingsUpdateSupported(userAgent: string | undefined) {
  const version = codexVersion(userAgent);
  return Boolean(version && compareVersion(version, [0, 133, 0]) >= 0);
}

function codexVersion(userAgent: string | undefined) {
  const match = userAgent?.match(/(?:^|\s|\/)(\d+)\.(\d+)\.(\d+)(?:[-+\s]|$)/);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] as const : undefined;
}

function compareVersion(left: readonly number[], right: readonly number[]) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

export class CodexAppServerClient extends EventEmitter {
  private child?: ChildProcessWithoutNullStreams;
  private proxyChild?: ChildProcessWithoutNullStreams;
  private socket?: WebSocket;
  private buffer = "";
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly mode: CodexAppServerClientMode;
  private readonly requestTimeoutMs: number;
  private readonly maxMessageBytes: number;
  private lastInboundMessage?: InboundMessageSummary;
  private readonly resolveVersion: (command: string) => Promise<string>;
  private readonly onDynamicToolCall?: CodexAppServerClientOptions["onDynamicToolCall"];
  private readonly onDiagnostic?: CodexAppServerClientOptions["onDiagnostic"];
  private readonly onVersionResolved?: CodexAppServerClientOptions["onVersionResolved"];
  private versionPromise?: Promise<string>;
  private resolvedVersion?: string;
  private serverUserAgent?: string;
  private forkMethodAvailable = true;
  private subagentThreadListAvailable = true;

  constructor(options: CodexAppServerClientOptions = {}) {
    super();
    const command = options.command
      || process.env.TASK_HANDOFF_CODEX_APP_SERVER_COMMAND
      || process.env.TASK_HANDOFF_CODEX_COMMAND
      || "codex";
    this.mode = options.endpoint
      ? { type: "ws", command, endpoint: options.endpoint, ...(options.tokenFile ? { tokenFile: options.tokenFile } : {}) }
      : options.socketPath
        ? { type: "unix", command, socketPath: options.socketPath }
        : { type: "stdio", command };
    this.requestTimeoutMs = options.requestTimeoutMs
      || Number(process.env.TASK_HANDOFF_CODEX_APP_SERVER_TIMEOUT_MS)
      || 15_000;
    this.maxMessageBytes = options.maxMessageBytes ?? CODEX_APP_SERVER_MAX_MESSAGE_BYTES;
    if (!Number.isSafeInteger(this.maxMessageBytes) || this.maxMessageBytes <= 0) {
      throw new RangeError("Codex app-server max message size must be a positive integer.");
    }
    this.resolveVersion = options.resolveVersion || resolveCodexCliVersion;
    this.onDynamicToolCall = options.onDynamicToolCall;
    this.onDiagnostic = options.onDiagnostic;
    this.onVersionResolved = options.onVersionResolved;
  }

  get connected() {
    return Boolean((this.child && !this.child.killed)
      || (this.proxyChild && !this.proxyChild.killed)
      || this.socket?.readyState === WebSocket.OPEN);
  }

  /** Mirrors request()'s writability guard so callers can detect a dead generation. */
  isConnected() {
    return Boolean(this.child?.stdin.writable || this.socket?.readyState === WebSocket.OPEN);
  }

  async start() {
    if (this.connected) {
      return;
    }
    if (this.mode.type === "unix") {
      await this.startUnixSocket(this.mode.command, this.mode.socketPath);
      return;
    }
    if (this.mode.type === "ws") {
      await this.startWebSocket(this.mode.endpoint, this.mode.tokenFile);
      return;
    }
    const launch = codexCliInvocation(this.mode.command, ["app-server", "--listen", "stdio://"]);
    const child = spawn(launch.executable, launch.args, {
      stdio: ["pipe", "pipe", "ignore"],
      env: launch.env,
    });
    this.child = child;
    this.buffer = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (this.child === child) this.onData(chunk);
    });
    let disconnected = false;
    const release = (message: string) => {
      if (disconnected) return;
      disconnected = true;
      if (this.child !== child) return;
      this.child = undefined;
      this.rejectPending(message);
      this.emit("disconnect");
    };
    child.once("exit", () => release("Codex app-server exited."));
    child.on("error", (error) => {
      this.reportTransportError(error, { transport: "stdio" });
      release(`Codex app-server process failed: ${error.message}`);
    });
    try {
      await this.initialize();
    } catch (error) {
      if (this.child === child) this.stop();
      throw error;
    }
  }

  stop() {
    if (this.child && !this.child.killed) {
      this.child.removeAllListeners();
      this.child.kill("SIGTERM");
    }
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.removeAllListeners();
      this.socket.close();
    }
    if (this.proxyChild && !this.proxyChild.killed) {
      this.proxyChild.removeAllListeners();
      this.proxyChild.kill("SIGTERM");
    }
    this.rejectPending("Codex app-server stopped.");
    this.child = undefined;
    this.proxyChild = undefined;
    this.socket = undefined;
  }

  async listLoadedThreadIds() {
    const ids: string[] = [];
    let cursor: string | null | undefined = undefined;
    for (let page = 0; page < 20; page += 1) {
      const result = await this.request("thread/loaded/list", { cursor, limit: 100 });
      if (Array.isArray(result.data)) {
        ids.push(...result.data.filter((id): id is string => typeof id === "string"));
      }
      cursor = typeof result.nextCursor === "string" && result.nextCursor ? result.nextCursor : null;
      if (!cursor) {
        break;
      }
    }
    return ids;
  }

  readCodexAccount() {
    return this.request("account/read", { refreshToken: false });
  }

  readCodexAuthStatus() {
    return this.request("getAuthStatus", { includeToken: false, refreshToken: false });
  }

  readCodexConfig() {
    return this.request("config/read", { includeLayers: false, cwd: null });
  }

  startChatgptDeviceCodeLogin() {
    return this.request("account/login/start", { type: "chatgptDeviceCode" });
  }

  startChatgptBrowserLogin() {
    return this.request("account/login/start", { type: "chatgpt" });
  }

  cancelAccountLogin(loginId: string) {
    return this.request("account/login/cancel", { loginId });
  }

  logoutAccount() {
    return this.request("account/logout", undefined);
  }

  listCodexModels(options: { cursor?: string; limit?: number; includeHidden?: boolean } = {}) {
    return this.request("model/list", {
      ...(options.cursor ? { cursor: options.cursor } : {}),
      ...(options.limit ? { limit: options.limit } : {}),
      ...(options.includeHidden === undefined ? {} : { includeHidden: options.includeHidden }),
    });
  }

  readAccountRateLimits() {
    return this.request("account/rateLimits/read", {});
  }

  async startThread(options: CodexThreadStartOptions) {
    const result = await this.request("thread/start", {
      model: options.model || null,
      modelProvider: options.modelProvider || null,
      cwd: options.cwd,
      runtimeWorkspaceRoots: options.runtimeWorkspaceRoots || [options.cwd],
      ...(options.permissions || {}),
      ...(options.developerInstructions ? { developerInstructions: options.developerInstructions } : {}),
      ephemeral: false,
      ...(options.historyMode ? { historyMode: options.historyMode } : {}),
      ...this.threadConfigParam(options.reasoningEffort, options.storyAgentTools),
      ...(options.dynamicTools ? { dynamicTools: options.dynamicTools } : {}),
      sessionStartSource: "startup",
      threadSource: "user",
    });
    const thread = result.thread && typeof result.thread === "object" && !Array.isArray(result.thread)
      ? result.thread as CodexThread
      : undefined;
    if (!thread || typeof thread.id !== "string" || !thread.id.trim()) {
      throw new Error("Codex thread/start returned no persistent thread identity.");
    }
    if (thread.ephemeral === true) {
      throw new Error("Codex thread/start returned an ephemeral thread.");
    }
    if (typeof thread.cwd !== "string" || !thread.cwd.trim()) {
      throw new Error("Codex thread/start returned no cwd.");
    }
    return withThreadModelResult(thread, result);
  }

  supportsThreadSettingsUpdate() {
    return codexThreadSettingsUpdateSupported(this.capabilityVersion());
  }

  /**
   * Capability probes describe the artifact this client runs, not whether the
   * process happens to be started yet: a deployment that ships Codex >= 0.133.0
   * supports thread/settings/update before the first thread exists. The live
   * handshake user agent wins once it is known; before that the resolved CLI
   * version answers, so the advertised capability does not flip mid-session.
   */
  private capabilityVersion() {
    return this.serverUserAgent || this.resolvedVersion;
  }

  private threadConfigParam(reasoningEffort?: string, storyAgentTools?: AiSessionAgentToolName[]) {
    const userAgent = this.capabilityVersion();
    const version = codexVersion(userAgent);
    const comparison = version ? compareVersion(version, MCP_EXPOSURE_SURFACES_MIN_VERSION) : -1;
    const directTaskHandoff = comparison > 0 || (comparison === 0 && !/0\.147\.0-/.test(userAgent ?? ""));
    const config = codexThreadConfig(reasoningEffort, storyAgentTools, directTaskHandoff);
    return Object.keys(config).length > 0 ? { config } : {};
  }

  /** Resolves the app-server artifact version once; callers may warm it before start(). */
  resolveAppServerVersion(): Promise<string> {
    if (!this.versionPromise) {
      const attempt = this.resolveVersion(this.mode.command);
      this.versionPromise = attempt;
      void attempt.then(
        (version) => {
          this.resolvedVersion = version;
          if (this.versionPromise === attempt) this.onVersionResolved?.(version);
        },
        () => {
          // Keep failed detection retryable: start() must be able to probe again.
          if (this.versionPromise === attempt) this.versionPromise = undefined;
        },
      );
    }
    return this.versionPromise;
  }

  async updateThreadSettings(threadId: string, settings: import("./contract").CodexThreadSettings) {
    if (!this.supportsThreadSettingsUpdate()) {
      throw new CodexAppServerRpcError("Codex app-server does not support thread/settings/update.", -32601);
    }
    type RawNotification = { method: string; params: JsonValue };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let listener: ((notification: RawNotification) => void) | undefined;
    if (!settings.model && !settings.effort) {
      throw new Error("Codex thread settings update requires model or effort.");
    }
    const updated = new Promise<import("./contract").CodexThreadSettingsResult>((resolve, reject) => {
      listener = (notification) => {
        if (notification.method !== "thread/settings/updated") return;
        const params = notification.params;
        const threadSettings = params.threadSettings && typeof params.threadSettings === "object" && !Array.isArray(params.threadSettings)
          ? params.threadSettings as JsonValue
          : undefined;
        if (params.threadId !== threadId) return;
        if (settings.model && threadSettings?.model !== settings.model) return;
        if (settings.effort && threadSettings?.effort !== settings.effort) return;
        if (timer) clearTimeout(timer);
        if (listener) this.off("notification", listener);
        resolve({
          ...(settings.model ? { model: settings.model } : {}),
          ...(settings.effort ? { effort: settings.effort } : {}),
          ...(typeof threadSettings.modelProvider === "string" ? { modelProvider: threadSettings.modelProvider } : {}),
        });
      };
      this.on("notification", listener);
      timer = setTimeout(() => {
        if (listener) this.off("notification", listener);
        reject(new Error(`Codex thread settings update timed out for ${threadId}.`));
      }, this.requestTimeoutMs);
    });
    try {
      await this.request("thread/settings/update", { threadId, ...settings });
      return await updated;
    } catch (error) {
      if (timer) clearTimeout(timer);
      if (listener) this.off("notification", listener);
      throw error;
    }
  }

  threadForkCapabilities() {
    const capability = codexThreadForkCapabilities(this.capabilityVersion());
    return this.forkMethodAvailable ? capability : { fullHistory: false, throughTurn: false };
  }

  threadSideChatCapabilities() {
    const capability = codexSideChatCapabilities(this.capabilityVersion());
    return this.forkMethodAvailable ? capability : { ephemeral: false };
  }

  async forkThread(options: CodexThreadForkOptions) {
    const capability = this.threadForkCapabilities();
    if (!capability.fullHistory || (options.lastTurnId && !capability.throughTurn)) {
      throw new CodexAppServerRpcError("Codex app-server does not support the requested thread/fork operation.", -32601);
    }
    let cleanupThreadId: string | undefined;
    try {
      const result = await this.request("thread/fork", {
        threadId: options.threadId,
        ...(options.lastTurnId ? { lastTurnId: options.lastTurnId } : {}),
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(options.model ? { model: options.model } : {}),
        ...(options.modelProvider ? { modelProvider: options.modelProvider } : {}),
        ...(options.developerInstructions ? { developerInstructions: options.developerInstructions } : {}),
        ...this.threadConfigParam(options.reasoningEffort, options.storyAgentTools),
        ephemeral: options.ephemeral === true,
        ...(options.excludeTurns === true ? { excludeTurns: true } : {}),
      });
      const thread = result.thread && typeof result.thread === "object" && !Array.isArray(result.thread)
        ? result.thread as CodexThread
        : undefined;
      if (!thread || typeof thread.id !== "string" || !thread.id.trim() || thread.id === options.threadId) {
        throw new Error("Codex thread/fork returned no unique persistent thread identity.");
      }
      cleanupThreadId = thread.id.trim();
      if ((thread.ephemeral === true) !== (options.ephemeral === true)) {
        throw new Error(options.ephemeral === true
          ? "Codex thread/fork did not return an ephemeral thread."
          : "Codex thread/fork returned an ephemeral thread.");
      }
      if (typeof thread.cwd !== "string" || !thread.cwd.trim()) throw new Error("Codex thread/fork returned no cwd.");
      cleanupThreadId = undefined;
      return withThreadModelResult(thread, result);
    } catch (error) {
      if (cleanupThreadId) {
        try { await this.deleteThread(cleanupThreadId); } catch {}
      }
      if (error instanceof CodexAppServerRpcError && error.rpcCode === -32601) {
        this.forkMethodAvailable = false;
      }
      throw error;
    }
  }

  async injectThreadItems(threadId: string, items: JsonValue[]) {
    await this.request("thread/inject_items", { threadId, items });
  }

  async readThread(threadId: string, options: { includeTurns?: boolean } = {}) {
    const result = await this.request("thread/read", { threadId, includeTurns: Boolean(options.includeTurns) });
    return result.thread && typeof result.thread === "object"
      ? withThreadModelResult(result.thread as CodexThread, result)
      : undefined;
  }

  async listThreadTurns(threadId: string, options: import("./contract").CodexThreadTurnsListOptions = {}): Promise<JsonValue[] | undefined> {
    const turns: JsonValue[] = [];
    const maxTurns = Math.max(1, Number(options.maxTurns) || 50);
    const pageLimit = Math.max(1, Math.min(Number(options.limit) || maxTurns, maxTurns));
    let cursor: string | null = null;
    try {
      do {
        const result = await this.request("thread/turns/list", {
          threadId,
          cursor,
          limit: pageLimit,
          sortDirection: options.sortDirection || "desc",
          itemsView: options.itemsView || "summary",
        });
        if (Array.isArray(result.data)) {
          for (const value of result.data) {
            if (!value || typeof value !== "object" || Array.isArray(value)) continue;
            turns.push(value as JsonValue);
            if (turns.length >= maxTurns) break;
          }
        }
        cursor = typeof result.nextCursor === "string" && result.nextCursor ? result.nextCursor : null;
      } while (cursor && turns.length < maxTurns);
      return turns;
    } catch (error) {
      // `-32601` is thread-scoped here: legacy app-server versions may not
      // support paginated turns at all. Callers fall back to full resume.
      if (error instanceof CodexAppServerRpcError && error.rpcCode === -32601) {
        return undefined;
      }
      throw error;
    }
  }

  async listThreadItems(threadId: string, turnId?: string): Promise<CodexThreadItemEntry[] | undefined> {
    const items: CodexThreadItemEntry[] = [];
    let cursor: string | null | undefined;
    try {
      do {
        const result = await this.request("thread/items/list", {
          threadId,
          turnId: turnId || null,
          cursor: cursor || null,
          limit: 1_000,
          sortDirection: "asc",
        });
        if (Array.isArray(result.data)) {
          for (const value of result.data) {
            if (!value || typeof value !== "object" || Array.isArray(value)) continue;
            const entry = value as Record<string, unknown>;
            if (typeof entry.turnId !== "string" || !entry.item || typeof entry.item !== "object" || Array.isArray(entry.item)) continue;
            items.push({ turnId: entry.turnId, item: entry.item as JsonValue });
          }
        }
        cursor = typeof result.nextCursor === "string" && result.nextCursor ? result.nextCursor : null;
      } while (cursor);
      return items;
    } catch (error) {
      // `-32601` is thread-scoped here: Codex uses it for a missing/legacy
      // thread as well as for a missing method. Do not cache it globally, or
      // one unavailable thread makes every paginated thread unreadable until
      // the app-server reconnects.
      if (error instanceof CodexAppServerRpcError && error.rpcCode === -32601) {
        return undefined;
      }
      throw error;
    }
  }

  supportsPaginatedTimeline() {
    return codexPaginatedTimelineSupported(this.capabilityVersion());
  }

  async listThreads() {
    try {
      return await this.listThreadsWithCurrentSources();
    } catch (error) {
      if (!(error instanceof CodexAppServerRpcError) || error.rpcCode !== -32602 || !this.subagentThreadListAvailable) throw error;
      this.disableSubagentThreadDiscovery();
      return this.listThreadsWithCurrentSources();
    }
  }

  private async listThreadsWithCurrentSources() {
    const threads: CodexThread[] = [];
    let cursor: string | null | undefined = undefined;
    for (let page = 0; page < 10; page += 1) {
      const result = await this.request("thread/list", {
        cursor,
        limit: 100,
        sortKey: null,
        sortDirection: null,
        // An empty provider list disables Codex's process-default filter so
        // threads from both the built-in and custom providers are discoverable.
        modelProviders: [],
        sourceKinds: this.subagentThreadListAvailable ? [...CODEX_THREAD_SOURCE_KINDS] : [],
        archived: false,
        cwd: null,
        useStateDbOnly: false,
        searchTerm: null,
      });
      if (Array.isArray(result.data)) {
        threads.push(...result.data.filter((thread): thread is CodexThread => (
          Boolean(thread && typeof thread === "object" && !Array.isArray(thread))
        )));
      } else if (Array.isArray(result.threads)) {
        threads.push(...result.threads.filter((thread): thread is CodexThread => (
          Boolean(thread && typeof thread === "object" && !Array.isArray(thread))
        )));
      }
      cursor = typeof result.nextCursor === "string" ? result.nextCursor : null;
      if (!cursor) {
        break;
      }
    }
    return threads;
  }

  async activeThreadExists(threadId: string) {
    try {
      return await this.activeThreadExistsWithCurrentSources(threadId);
    } catch (error) {
      if (!(error instanceof CodexAppServerRpcError) || error.rpcCode !== -32602 || !this.subagentThreadListAvailable) throw error;
      this.disableSubagentThreadDiscovery();
      return this.activeThreadExistsWithCurrentSources(threadId);
    }
  }

  private async activeThreadExistsWithCurrentSources(threadId: string) {
    let cursor: string | null = null;
    const seenCursors = new Set<string>();
    while (true) {
      const result = await this.request("thread/list", {
        cursor,
        limit: 100,
        sortKey: null,
        sortDirection: null,
        // An empty provider list disables Codex's process-default filter so
        // threads from both the built-in and custom providers are discoverable.
        modelProviders: [],
        sourceKinds: this.subagentThreadListAvailable ? [...CODEX_THREAD_SOURCE_KINDS] : [],
        archived: false,
        cwd: null,
        useStateDbOnly: false,
        searchTerm: null,
      });
      const candidates = Array.isArray(result.data)
        ? result.data
        : Array.isArray(result.threads) ? result.threads : [];
      if (candidates.some((thread) => (
        Boolean(thread && typeof thread === "object" && !Array.isArray(thread) && thread.id === threadId)
      ))) return true;
      const nextCursor = typeof result.nextCursor === "string" && result.nextCursor
        ? result.nextCursor
        : undefined;
      if (!nextCursor) return false;
      if (seenCursors.has(nextCursor)) {
        throw new Error("Codex thread/list returned a repeated cursor while verifying an active thread.");
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }
  }

  private disableSubagentThreadDiscovery() {
    this.subagentThreadListAvailable = false;
    this.onDiagnostic?.({
      code: "CODEX_SUBAGENT_THREAD_DISCOVERY_UNSUPPORTED",
      message: "Codex app-server rejected subagent thread source kinds; falling back to interactive thread discovery.",
    });
  }

  async startTurn(threadId: string, message: string, inputs?: CodexUserInput[], permissions?: CodexTurnPermissionOverrides) {
    const result = await this.request("turn/start", {
      threadId,
      input: inputs || [{ type: "text", text: message, text_elements: [] }],
      ...permissions,
    });
    return { turnId: turnIdFromResult(result) };
  }

  async steerTurn(threadId: string, turnId: string, message: string, inputs?: CodexUserInput[]) {
    const result = await this.request("turn/steer", {
      threadId,
      expectedTurnId: turnId,
      input: inputs || [{ type: "text", text: message, text_elements: [] }],
    });
    return { turnId: typeof result.turnId === "string" ? result.turnId : turnId };
  }

  async interruptTurn(threadId: string, turnId: string) {
    await this.request("turn/interrupt", { threadId, turnId });
  }

  listSkills(cwd: string) {
    return this.request("skills/list", { cwds: [cwd], forceReload: false });
  }

  listPlugins(cwd: string) {
    return this.request("plugin/list", { cwds: [cwd], marketplaceKinds: null });
  }

  listApps(threadId: string) {
    return this.request("app/list", { cursor: null, limit: 1000, threadId, forceRefetch: false });
  }

  async startFuzzyFileSearch(sessionId: string, cwd: string) {
    await this.request("fuzzyFileSearch/sessionStart", { sessionId, roots: [cwd] });
  }

  async updateFuzzyFileSearch(sessionId: string, query: string) {
    await this.request("fuzzyFileSearch/sessionUpdate", { sessionId, query });
  }

  async stopFuzzyFileSearch(sessionId: string) {
    await this.request("fuzzyFileSearch/sessionStop", { sessionId });
  }

  async resumeThread(threadId: string, options: import("./contract").CodexThreadResumeOptions = {}) {
    const result = await this.request("thread/resume", {
      threadId,
      ...(options.model ? { model: options.model } : {}),
      ...(options.modelProvider ? { modelProvider: options.modelProvider } : {}),
      ...(options.excludeTurns === true ? { excludeTurns: true } : {}),
      ...this.threadConfigParam(options.reasoningEffort, options.storyAgentTools),
    });
    return result.thread && typeof result.thread === "object"
      ? withThreadModelResult(result.thread as CodexThread, result)
      : undefined;
  }

  async archiveThread(threadId: string) {
    await this.request("thread/archive", { threadId });
  }

  async unarchiveThread(threadId: string) {
    await this.request("thread/unarchive", { threadId });
  }

  async deleteThread(threadId: string) {
    await this.request("thread/delete", { threadId });
  }

  async unsubscribeThread(threadId: string) {
    await this.request("thread/unsubscribe", { threadId });
  }

  async startReview(threadId: string) {
    const result = await this.request("review/start", {
      threadId,
      target: { type: "uncommittedChanges" },
    });
    return { turnId: turnIdFromResult(result) };
  }

  async setThreadName(threadId: string, name: string) {
    await this.request("thread/name/set", { threadId, name });
  }

  setThreadGoal(threadId: string, options: CodexThreadGoalSetOptions = {}) {
    return this.request("thread/goal/set", { threadId, ...options });
  }

  getThreadGoal(threadId: string) {
    return this.request("thread/goal/get", { threadId });
  }

  clearThreadGoal(threadId: string, options: { origin?: "user" | "automatic" } = {}) {
    return this.request("thread/goal/clear", { threadId, ...options });
  }

  async compactThread(threadId: string) {
    await this.request("thread/compact/start", { threadId });
  }

  async runEphemeralStructuredTurn(options: CodexEphemeralStructuredTurnOptions) {
    type RawNotification = { method: string; params: JsonValue };
    const effective = await this.request("config/read", { includeLayers: false, cwd: options.cwd });
    const effectiveConfig = asRecord(effective.config);
    const effectiveMcpServers = asRecord(effectiveConfig.mcp_servers);
    const disabledMcpServers = disabledCodexMcpServerConfig(Object.keys(effectiveMcpServers));
    const started = await this.request("thread/start", {
      model: options.model,
      modelProvider: options.modelProvider,
      cwd: options.cwd,
      approvalPolicy: "never",
      sandbox: "read-only",
      runtimeWorkspaceRoots: [],
      ephemeral: true,
      threadSource: "system",
      environments: [],
      dynamicTools: [],
      selectedCapabilityRoots: [],
      config: {
        ...TEMPORARY_THREAD_DISABLED_CONFIG,
        ...disabledMcpServers,
      },
    });
    const thread = asRecord(started.thread);
    const threadId = typeof thread.id === "string" ? thread.id : "";
    if (!threadId) throw new Error("Codex temporary structured thread returned no identity.");
    try {
      if (thread.ephemeral !== true) {
        throw new Error("Codex temporary structured thread did not return an ephemeral identity.");
      }
      if (started.model !== options.model || started.modelProvider !== options.modelProvider) {
        throw new Error("Codex temporary structured thread did not preserve the selected model and provider.");
      }
      if (asRecord(started.sandbox).type !== "readOnly") {
        throw new Error("Codex temporary structured thread did not start with read-only permissions.");
      }

      let listener: ((notification: RawNotification) => void) | undefined;
      let turnId: string | undefined;
      let latestResponse: string | undefined;
      let settle: ((error?: Error) => void) | undefined;
      const queued: RawNotification[] = [];
      const completed = new Promise<void>((resolve, reject) => {
        settle = (error) => error ? reject(error) : resolve();
      });
      void completed.catch(() => undefined);
      const processNotification = (notification: RawNotification) => {
        const params = notification.params;
        if (!turnId || params.threadId !== threadId) return;
        if (notification.method === "item/completed" && params.turnId === turnId) {
          const item = asRecord(params.item);
          if (item.type !== "agentMessage" || typeof item.text !== "string") return;
          if (Buffer.byteLength(item.text, "utf8") > STRUCTURED_RESPONSE_MAX_BYTES) {
            settle?.(new Error(`Codex temporary structured response exceeds ${STRUCTURED_RESPONSE_MAX_BYTES} bytes.`));
            return;
          }
          latestResponse = item.text;
          return;
        }
        if (notification.method !== "turn/completed") return;
        const turn = asRecord(params.turn);
        if (turn.id !== turnId) return;
        if (turn.status !== "completed") {
          settle?.(new Error(`Codex temporary structured turn ended with status ${String(turn.status || "unknown")}.`));
          return;
        }
        settle?.(latestResponse ? undefined : new Error("Codex temporary structured turn completed without a response."));
      };
      listener = (notification) => {
        if (turnId) processNotification(notification);
        else if (notification.params.threadId === threadId) queued.push(notification);
      };
      this.on("notification", listener);

      try {
        const turn = await this.request("turn/start", {
          threadId,
          input: [{ type: "text", text: options.prompt, text_elements: [] }],
          outputSchema: options.outputSchema,
          ...(options.reasoningEffort ? { effort: options.reasoningEffort } : {}),
        });
        turnId = turnIdFromResult(turn);
        if (!turnId) throw new Error("Codex temporary structured turn returned no turn identity.");
        for (const notification of queued) processNotification(notification);
        await promiseWithTimeout(
          completed,
          STRUCTURED_TURN_TIMEOUT_MS,
          "Codex temporary structured turn timed out.",
        );
        if (!latestResponse) throw new Error("Codex temporary structured turn completed without a response.");
        return latestResponse;
      } finally {
        if (listener) this.off("notification", listener);
      }
    } finally {
      try {
        await this.request("thread/unsubscribe", { threadId });
      } catch (error) {
        this.onDiagnostic?.({
          code: "CODEX_TEMPORARY_THREAD_UNSUBSCRIBE_FAILED",
          threadId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  async respondToApproval(request: CodexApprovalRequest, decision: AiSessionApprovalDecision) {
    this.sendResponse(request.id, approvalResponseForRequest(request, decision));
  }

  private request(method: string, params: JsonValue | undefined) {
    const canWriteStdio = this.child?.stdin.writable;
    const canWriteSocket = this.socket?.readyState === WebSocket.OPEN;
    if (!canWriteStdio && !canWriteSocket) {
      return Promise.reject(new Error("Codex app-server is not connected."));
    }
    const id = this.nextId++;
    const message = JSON.stringify({ id, method, params });
    return new Promise<JsonValue>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex app-server request timed out: ${method}`));
      }, this.requestTimeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      if (canWriteSocket) {
        this.socket?.send(message);
      } else {
        this.child?.stdin.write(`${message}\n`);
      }
    });
  }

  private async initialize() {
    const version = await this.resolveAppServerVersion();
    const result = await this.request("initialize", {
      clientInfo: { name: "codex-tui", version },
      capabilities: { experimentalApi: true },
    });
    this.serverUserAgent = typeof result.userAgent === "string" ? result.userAgent : undefined;
    this.forkMethodAvailable = true;
    this.notify("initialized", {});
  }

  private notify(method: string, params: JsonValue) {
    const message = JSON.stringify({ method, params });
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(message);
      return;
    }
    if (this.child?.stdin.writable) {
      this.child.stdin.write(`${message}\n`);
    }
  }

  private sendResponse(id: number, response: JsonValue) {
    const message = JSON.stringify({ id, result: response });
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(message);
      return;
    }
    if (this.child?.stdin.writable) {
      this.child.stdin.write(`${message}\n`);
    }
  }

  private startUnixSocket(command: string, socketPath: string) {
    return new Promise<void>((resolve, reject) => {
      const launch = codexCliInvocation(command, ["app-server", "proxy", "--sock", socketPath]);
      const proxy = spawn(launch.executable, launch.args, {
        stdio: ["pipe", "pipe", "ignore"],
        env: launch.env,
      });
      this.proxyChild = proxy;
      const socket = new WebSocket("ws://localhost/rpc", {
        createConnection: () => websocketProxyStream(proxy),
        perMessageDeflate: false,
        maxPayload: this.maxMessageBytes,
      });
      this.socket = socket;
      let settled = false;
      const fail = (error: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        this.socket = undefined;
        this.proxyChild = undefined;
        if (!proxy.killed) {
          proxy.kill("SIGTERM");
        }
        reject(error);
      };
      proxy.once("error", fail);
      proxy.once("exit", (exitCode, signal) => {
        if (!settled) {
          fail(new Error(
            `Codex app-server proxy exited before connect: code=${exitCode ?? "null"} signal=${signal ?? "null"}.`,
          ));
        }
      });
      socket.once("error", fail);
      socket.once("open", () => {
        settled = true;
        proxy.off("error", fail);
        socket.off("error", fail);
        let disconnected = false;
        const release = (message: string) => {
          if (disconnected) return;
          disconnected = true;
          if (this.socket !== socket) return;
          this.socket = undefined;
          this.rejectPending(message);
          this.emit("disconnect");
        };
        socket.on("message", (data) => this.handleLine(data.toString(), rawDataBytes(data)));
        socket.on("error", (error) => {
          this.reportTransportError(error, { transport: "unix", socketPath }, socket);
          release(`Codex app-server connection failed: ${error.message}`);
          socket.terminate();
        });
        socket.once("close", () => {
          release("Codex app-server disconnected.");
          if (this.proxyChild === proxy) {
            this.proxyChild = undefined;
          }
          if (!proxy.killed) {
            proxy.kill("SIGTERM");
          }
        });
        proxy.on("error", (error) => {
          this.reportTransportError(error, { transport: "unix", socketPath });
          release(`Codex app-server proxy failed: ${error.message}`);
        });
        proxy.once("exit", (exitCode, signal) => {
          if (this.proxyChild === proxy) this.proxyChild = undefined;
          release(`Codex app-server proxy exited: code=${exitCode ?? "null"} signal=${signal ?? "null"}.`);
        });
        this.initialize()
          .then(() => resolve())
          .catch((error) => {
            socket.close();
            reject(error);
          });
      });
    });
  }

  /**
   * Loopback websocket endpoint. There is no CLI bridge to spawn here: the
   * app-server itself listens on the loopback port, guarded by a capability
   * token only this user can read.
   */
  private startWebSocket(endpoint: string, tokenFile?: string) {
    return new Promise<void>((resolve, reject) => {
      let token = "";
      if (tokenFile) {
        try {
          token = fs.readFileSync(tokenFile, "utf8").trim();
        } catch (error) {
          reject(new Error(`Codex app-server token file is unreadable: ${tokenFile}`));
          return;
        }
      }
      const socket = new WebSocket(`${endpoint}/rpc`, {
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
        perMessageDeflate: false,
        maxPayload: this.maxMessageBytes,
      });
      this.socket = socket;
      let settled = false;
      const fail = (error: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        this.socket = undefined;
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close();
        }
        reject(error);
      };
      socket.once("error", fail);
      socket.once("unexpected-response", (_request, response) => {
        fail(new Error(`Codex app-server websocket rejected the connection: http ${response.statusCode}.`));
      });
      socket.once("open", () => {
        settled = true;
        socket.off("error", fail);
        let disconnected = false;
        const release = (message: string) => {
          if (disconnected) return;
          disconnected = true;
          if (this.socket !== socket) return;
          this.socket = undefined;
          this.rejectPending(message);
          this.emit("disconnect");
        };
        socket.on("message", (data) => this.handleLine(data.toString(), rawDataBytes(data)));
        socket.on("error", (error) => {
          this.reportTransportError(error, { transport: "ws", endpoint }, socket);
          release(`Codex app-server connection failed: ${error.message}`);
          socket.terminate();
        });
        socket.once("close", () => release("Codex app-server disconnected."));
        this.initialize()
          .then(() => resolve())
          .catch((error) => {
            this.stop();
            reject(error);
          });
      });
    });
  }

  private onData(chunk: string) {
    this.buffer += chunk;
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) {
        this.handleLine(line);
      }
      newline = this.buffer.indexOf("\n");
    }
    if (this.buffer.length > 8 * 1024 * 1024) {
      this.buffer = "";
    }
  }

  private handleLine(line: string, bytes = Buffer.byteLength(line, "utf8")) {
    let message: JsonValue;
    try {
      message = JSON.parse(line) as JsonValue;
    } catch {
      return;
    }
    const id = Number(message.id);
    const method = String(message.method || "");
    const params = message.params && typeof message.params === "object" ? message.params as JsonValue : {};
    const item = asRecord(params.item);
    const summary: InboundMessageSummary = {
      bytes,
      ...(method ? { method } : {}),
      ...(Number.isInteger(id) ? { id } : {}),
      ...(typeof item.type === "string" ? { itemType: item.type } : {}),
      ...(typeof params.threadId === "string" ? { threadId: params.threadId } : {}),
      ...(typeof params.turnId === "string" ? { turnId: params.turnId } : {}),
    };
    this.lastInboundMessage = summary;
    if (summary.bytes >= CODEX_APP_SERVER_LARGE_MESSAGE_BYTES) {
      this.reportLargeInboundMessage(summary);
    }
    if (!method && Number.isInteger(id)) {
      const request = this.pending.get(id);
      if (request) {
        clearTimeout(request.timer);
        this.pending.delete(id);
        const error = message.error && typeof message.error === "object"
          ? message.error as JsonValue
          : undefined;
        if (error) {
          request.reject(new CodexAppServerRpcError(
            String(error.message || "Codex app-server error."),
            typeof error.code === "number" ? error.code : undefined,
            error.data,
          ));
        } else {
          request.resolve((message.result && typeof message.result === "object" ? message.result : {}) as JsonValue);
        }
        return;
      }
    }
    if (Number.isInteger(id)) {
      const approval = codexApprovalRequest(id, method, params);
      if (approval) {
        this.emit("event", { type: "approval-request", request: approval } satisfies CodexAppServerEvent);
        return;
      }
      if (method === "item/tool/call") {
        void this.respondToDynamicToolCall(id, params);
      }
      return;
    }
    this.emit("notification", { method, params });
    const event = codexNotification(method, params);
    if (event) {
      this.emit("event", event);
    }
  }

  private async respondToDynamicToolCall(id: number, params: JsonValue) {
    try {
      if (!this.onDynamicToolCall) throw new Error("Dynamic tools are not configured for this controlled instance.");
      const call: CodexDynamicToolCall = {
        threadId: String(params.threadId || ""),
        turnId: String(params.turnId || ""),
        callId: String(params.callId || ""),
        ...(typeof params.namespace === "string" ? { namespace: params.namespace } : {}),
        tool: String(params.tool || ""),
        arguments: (params.arguments ?? {}) as JsonValue,
      };
      this.sendResponse(id, await this.onDynamicToolCall(call));
    } catch (error) {
      this.sendResponse(id, {
        contentItems: [{ type: "inputText", text: error instanceof Error ? error.message : String(error) }],
        success: false,
      });
    }
  }

  private rejectPending(message: string) {
    for (const [id, request] of this.pending) {
      clearTimeout(request.timer);
      request.reject(new Error(message));
      this.pending.delete(id);
    }
  }

  private reportLargeInboundMessage(summary: InboundMessageSummary) {
    this.emitDiagnostic({
      code: "CODEX_APP_SERVER_LARGE_MESSAGE",
      ...summary,
    });
  }

  private reportTransportError(
    error: Error,
    target: { transport: CodexAppServerClientMode["type"]; endpoint?: string; socketPath?: string },
    socket?: WebSocket,
  ) {
    const wsErrorCode = typeof (error as Error & { code?: unknown }).code === "string"
      ? (error as Error & { code: string }).code
      : undefined;
    const receivedBytes = socket ? codexSocketReceivedBytes(socket) : undefined;
    this.emitDiagnostic({
      code: "CODEX_APP_SERVER_TRANSPORT_ERROR",
      ...target,
      error: error.message,
      ...(wsErrorCode ? { wsErrorCode } : {}),
      ...(socket ? { maxMessageBytes: this.maxMessageBytes } : {}),
      ...(receivedBytes !== undefined ? { receivedBytes } : {}),
      ...(this.lastInboundMessage ? { lastInboundMessage: this.lastInboundMessage } : {}),
      pendingRequests: [...this.pending.values()].slice(0, 20).map((request) => request.method),
    });
  }

  private emitDiagnostic(diagnostic: Record<string, unknown>) {
    try {
      this.onDiagnostic?.(diagnostic);
    } catch {
      // Diagnostics must never turn a transport failure into a second failure.
    }
  }
}

function withThreadModelResult(thread: CodexThread, result: JsonValue): CodexThread {
  return {
    ...thread,
    ...(typeof result.model === "string" ? { model: result.model } : {}),
    ...(typeof result.modelProvider === "string" ? { modelProvider: result.modelProvider } : {}),
    ...(typeof result.reasoningEffort === "string" ? { reasoningEffort: result.reasoningEffort } : {}),
  };
}

function asRecord(value: unknown): JsonValue {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonValue : {};
}

/**
 * ws does not expose the rejected frame length on the error object. The
 * receiver keeps the accumulated payload length while decoding one message, so
 * read it defensively for diagnostics only.
 */
function rawDataBytes(data: WebSocket.RawData) {
  if (Buffer.isBuffer(data)) return data.length;
  if (Array.isArray(data)) return data.reduce((total, chunk) => total + chunk.length, 0);
  return data.byteLength;
}

function codexSocketReceivedBytes(socket: WebSocket) {
  const receiver = (socket as unknown as { _receiver?: { _totalPayloadLength?: unknown } })._receiver;
  const bytes = receiver?._totalPayloadLength;
  return typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined;
}

function promiseWithTimeout<T>(operation: Promise<T>, timeoutMs: number, message: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    operation,
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function websocketProxyStream(child: ChildProcessWithoutNullStreams) {
  const stream = new Duplex({
    read() {
      child.stdout.resume();
    },
    write(chunk, _encoding, callback) {
      child.stdin.write(chunk, callback);
    },
    final(callback) {
      child.stdin.end(callback);
    },
    destroy(error, callback) {
      if (!child.killed) {
        child.kill("SIGTERM");
      }
      callback(error);
    },
  });
  child.stdout.on("data", (chunk) => {
    if (!stream.push(chunk)) {
      child.stdout.pause();
    }
  });
  child.stdout.on("end", () => stream.push(null));
  child.stdout.on("error", (error) => stream.destroy(error));
  child.stdin.on("error", (error) => stream.destroy(error));
  const socketLike = stream as Duplex & {
    setTimeout: (timeout: number, callback?: () => void) => typeof stream;
    setNoDelay: () => typeof stream;
    setKeepAlive: () => typeof stream;
  };
  socketLike.setTimeout = () => stream;
  socketLike.setNoDelay = () => stream;
  socketLike.setKeepAlive = () => stream;
  return socketLike;
}
