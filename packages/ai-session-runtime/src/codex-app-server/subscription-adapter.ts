import type {
  AgentSubscriptionAccountDetails,
  AgentSubscriptionAdapter,
  AgentSubscriptionLoginInteraction,
  AgentSubscriptionModelPage,
  AgentSubscriptionNotification,
  AgentSubscriptionStatus,
  AgentSubscriptionUsage,
  AgentSubscriptionUsageWindow,
} from "../agent-subscription-adapter.ts";
import fs from "node:fs";
import path from "node:path";
import type { CodexAppServerClientLike } from "./client/contract.ts";
import type { JsonValue } from "./protocol/types.ts";

type CodexNotification = {
  method: string;
  params: JsonValue;
};

type PendingLogin = {
  loginId: string;
  generation: number;
};

type LoginCompletion = {
  success: boolean;
};

export type CodexSubscriptionCapabilityProjection = {
  status: boolean;
  loginInteractions: Array<"device-code" | "browser">;
  cancelLogin: boolean;
  logout: boolean;
  models: boolean;
  usage: boolean;
  notifications: boolean;
};

export type CodexAppServerSubscriptionAdapterOptions = {
  /** Explicit account operations may start the runtime-owned shared process. */
  readyClient: () => Promise<CodexAppServerClientLike>;
  /** Status, catalog and usage probes reuse an already-running shared process. */
  readClient?: () => Promise<CodexAppServerClientLike | undefined>;
  /** True only when the instance Codex home is privately isolated. */
  isolationGuard?: () => boolean;
  /** True when the instance built-in official provider switch is currently applied. */
  officialProviderEnabled?: () => boolean;
  /** Private auth item path; the adapter watches only its parent directory and basename. */
  officialAuthFilePath?: () => string | undefined;
  /** Rebuilds the runtime-owned single shared process while preserving the adapter. */
  reloadProcess?: () => Promise<void>;
  onDiagnostic?: (diagnostic: Record<string, unknown>) => void;
};

const MAX_TEXT_LENGTH = 240;
const MAX_CURSOR_LENGTH = 4096;
const MAX_MODELS_PER_PAGE = 5000;
const ALLOWED_CHATGPT_HOSTS = ["chatgpt.com", "chat.openai.com", "chatgpt-staging.com"] as const;
const ALLOWED_CHATGPT_SUFFIXES = [".chatgpt.com", ".chatgpt-staging.com"] as const;
const STORAGE_SETTLE_MS = 40;

function storageFingerprint(filePath: string) {
  try {
    const stat = fs.lstatSync(filePath, { bigint: true });
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.mode}`;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? "missing" : "unavailable";
  }
}

function subscriptionError(code: string, message: string, statusCode = 400) {
  return Object.assign(new Error(message), { code, statusCode });
}

function reloadRequiredError() {
  return subscriptionError("AGENT_SUBSCRIPTION_RELOAD_REQUIRED", "Reload the Codex shared process before continuing official account operations.", 409);
}

function nativeError(error: unknown, action: string) {
  if (error && typeof error === "object" && "code" in error) {
    const code = String((error as { code?: unknown }).code || "");
    if (code.startsWith("AGENT_SUBSCRIPTION_")) return error;
    if (code === "AI_SESSION_PROVIDER_UNAVAILABLE") {
      return subscriptionError(
        "AGENT_SUBSCRIPTION_UNAVAILABLE",
        `Codex app-server is unavailable while ${action}: ${error instanceof Error ? error.message : String(error)}`,
        503,
      );
    }
  }
  const message = error instanceof Error ? error.message : String(error);
  return subscriptionError("AGENT_SUBSCRIPTION_NATIVE_ERROR", `Codex app-server failed while ${action}: ${message}`, 502);
}

function asObject(value: unknown): JsonValue | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonValue : undefined;
}

function trimmedString(value: unknown, maxLength = MAX_TEXT_LENGTH) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maxLength ? trimmed : undefined;
}

function httpsUrl(value: unknown) {
  const text = trimmedString(value, 4096);
  if (!text) return undefined;
  try {
    return new URL(text).protocol === "https:" ? text : undefined;
  } catch {
    return undefined;
  }
}

function allowedChatGptBaseUrl(value: unknown) {
  if (value === undefined || value === null || value === "") return true;
  const text = trimmedString(value, 4096);
  if (!text) return false;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    return ALLOWED_CHATGPT_HOSTS.includes(host as (typeof ALLOWED_CHATGPT_HOSTS)[number])
      || ALLOWED_CHATGPT_SUFFIXES.some((suffix) => host.endsWith(suffix));
  } catch {
    return false;
  }
}

function projectAccountDetails(account: JsonValue | undefined): AgentSubscriptionAccountDetails | undefined {
  if (!account) return undefined;
  const email = trimmedString(account.email, 320);
  const planType = trimmedString(account.planType, 80);
  return email || planType ? { ...(email ? { email } : {}), ...(planType ? { planType } : {}) } : undefined;
}

function codexConfigSupportsOfficialSubscription(result: JsonValue) {
  const config = asObject(result.config);
  if (!config) return false;
  const provider = trimmedString(config.model_provider, 240);
  if (provider !== "openai") return false;
  if (trimmedString(config.cli_auth_credentials_store, 80) !== "file") return false;
  return allowedChatGptBaseUrl(config.openai_base_url) && allowedChatGptBaseUrl(config.chatgpt_base_url);
}

export function projectCodexSubscriptionStatus(
  accountResult: JsonValue,
  authResult: JsonValue,
): AgentSubscriptionStatus {
  const account = asObject(accountResult.account);
  const authMethod = trimmedString(authResult.authMethod, 80);
  if (accountResult.requiresOpenaiAuth !== true || authResult.requiresOpenaiAuth !== true) {
    return { state: "unavailable" };
  }
  if (!account && !authMethod) return { state: "not-authenticated" };
  if (account?.type === "chatgpt" && authMethod === "chatgpt") {
    const details = projectAccountDetails(account);
    return { state: "authenticated", ...(details ? { account: details } : {}) };
  }
  return { state: "unavailable" };
}

function finishAtFromUnixSeconds(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  const date = new Date(value * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function usageWindowFromNative(limitId: string, slot: "primary" | "secondary", value: unknown): AgentSubscriptionUsageWindow | undefined {
  const record = asObject(value);
  if (!record) return undefined;
  const usedPercent = typeof record.usedPercent === "number" && Number.isFinite(record.usedPercent)
    ? record.usedPercent
    : undefined;
  const duration = typeof record.windowDurationMins === "number"
    && Number.isInteger(record.windowDurationMins)
    && record.windowDurationMins >= 0
    ? record.windowDurationMins
    : undefined;
  const resetsAt = finishAtFromUnixSeconds(record.resetsAt);
  if (usedPercent === undefined && duration === undefined && resetsAt === undefined) return undefined;
  return {
    id: `${limitId}:${slot}`,
    ...(usedPercent === undefined ? {} : { usedPercent }),
    ...(duration === undefined ? {} : { windowDurationMinutes: duration }),
    ...(resetsAt === undefined ? {} : { resetsAt }),
  };
}

function normalizeLimitId(value: unknown) {
  const trimmed = trimmedString(value, 100);
  return trimmed || "codex";
}

function usageWindowsFromSnapshot(limitId: string, value: unknown) {
  const snapshot = asObject(value);
  if (!snapshot) return [];
  return [
    usageWindowFromNative(limitId, "primary", snapshot.primary),
    usageWindowFromNative(limitId, "secondary", snapshot.secondary),
  ].filter((window): window is AgentSubscriptionUsageWindow => Boolean(window));
}

export function projectCodexUsage(result: JsonValue): AgentSubscriptionUsage {
  const byLimit = asObject(result.rateLimitsByLimitId);
  const windows: AgentSubscriptionUsageWindow[] = [];
  if (byLimit && Object.keys(byLimit).length > 0) {
    for (const [limitId, snapshot] of Object.entries(byLimit).sort(([left], [right]) => left.localeCompare(right))) {
      windows.push(...usageWindowsFromSnapshot(normalizeLimitId(limitId), snapshot));
    }
  } else {
    const snapshot = asObject(result.rateLimits);
    if (!snapshot) {
      throw subscriptionError("AGENT_SUBSCRIPTION_INVALID_RESPONSE", "Codex app-server returned no usage windows.", 502);
    }
    windows.push(...usageWindowsFromSnapshot(normalizeLimitId(snapshot.limitId), snapshot));
  }
  if (!windows.length) {
    throw subscriptionError("AGENT_SUBSCRIPTION_INVALID_RESPONSE", "Codex app-server returned no usage windows.", 502);
  }
  return { windows };
}

export function mergeCodexUsageSparse(
  current: AgentSubscriptionUsage,
  result: JsonValue,
): AgentSubscriptionUsage {
  const snapshot = asObject(result.rateLimits);
  if (!snapshot) return current;
  const updates = usageWindowsFromSnapshot(normalizeLimitId(snapshot.limitId), snapshot);
  if (!updates.length) return current;
  const windows = new Map(current.windows.map((window, index) => [window.id ?? `legacy:${index}`, { ...window }]));
  for (const update of updates) {
    const key = update.id as string;
    const existing = windows.get(key);
    windows.set(key, existing ? {
      id: key,
      ...(update.usedPercent === undefined ? {} : { usedPercent: update.usedPercent }),
      ...(update.windowDurationMinutes === undefined ? {} : { windowDurationMinutes: update.windowDurationMinutes }),
      ...(update.resetsAt === undefined ? {} : { resetsAt: update.resetsAt }),
      ...(update.usedPercent === undefined && existing.usedPercent !== undefined ? { usedPercent: existing.usedPercent } : {}),
      ...(update.windowDurationMinutes === undefined && existing.windowDurationMinutes !== undefined ? { windowDurationMinutes: existing.windowDurationMinutes } : {}),
      ...(update.resetsAt === undefined && existing.resetsAt !== undefined ? { resetsAt: existing.resetsAt } : {}),
    } : update);
  }
  return { windows: [...windows.values()] };
}

export function projectCodexModelPage(result: JsonValue, cursor?: string): AgentSubscriptionModelPage {
  if (!Array.isArray(result.data)) {
    throw subscriptionError("AGENT_SUBSCRIPTION_INVALID_RESPONSE", "Codex app-server returned an invalid model page.", 502);
  }
  const models = result.data.slice(0, MAX_MODELS_PER_PAGE).flatMap((entry) => {
    const model = asObject(entry);
    const modelUpstreamName = trimmedString(model?.model);
    if (!model || !modelUpstreamName) return [];
    const modelName = trimmedString(model.displayName) || modelUpstreamName;
    const visible = model.hidden === undefined ? true : typeof model.hidden === "boolean" ? !model.hidden : false;
    return [{
      modelName,
      modelUpstreamName,
      visible,
      ...(typeof model.isDefault === "boolean" ? { isDefault: model.isDefault } : {}),
    }];
  });
  const nextCursor = trimmedString(result.nextCursor, MAX_CURSOR_LENGTH);
  if (nextCursor && nextCursor === cursor) {
    throw subscriptionError("AGENT_SUBSCRIPTION_INVALID_RESPONSE", "Codex app-server repeated a model page cursor.", 502);
  }
  return { models, ...(nextCursor ? { nextCursor } : {}) };
}

export function codexAppServerSubscriptionCapabilities(
  client: CodexAppServerClientLike | undefined,
): CodexSubscriptionCapabilityProjection {
  const status = Boolean(
    client?.readCodexConfig && client.readCodexAccount && client.readCodexAuthStatus,
  );
  return {
    status,
    loginInteractions: [
      ...(client?.startChatgptDeviceCodeLogin ? ["device-code" as const] : []),
      ...(client?.startChatgptBrowserLogin ? ["browser" as const] : []),
    ],
    cancelLogin: Boolean(client?.cancelAccountLogin),
    logout: Boolean(client?.logoutAccount),
    models: status && Boolean(client.listCodexModels),
    usage: status && Boolean(client.readAccountRateLimits),
    notifications: Boolean(client?.on && client.off),
  };
}

export class CodexAppServerSubscriptionAdapter implements AgentSubscriptionAdapter {
  private client?: CodexAppServerClientLike;
  private notificationListener?: (notification: CodexNotification) => void;
  private disconnectListener?: () => void;
  private readonly listeners = new Set<(notification: AgentSubscriptionNotification) => void>();
  private readonly recentLoginCompletions = new Map<string, LoginCompletion>();
  private status?: AgentSubscriptionStatus;
  private statusGeneration = -1;
  private usage?: AgentSubscriptionUsage;
  private pendingLogin?: PendingLogin;
  private generation = 0;
  private refreshSequence = 0;
  private operationTail: Promise<void> = Promise.resolve();
  private disposed = false;
  private authWatcher?: fs.FSWatcher;
  private authWatcherDirectory?: string;
  private observationContinuous = true;
  private storageEpoch = 0;
  private storageEventSequence = 0;
  private verifiedStorageEpoch = 0;
  private verifiedStorageFingerprint?: string;
  private lastObservedStorageFingerprint?: string;
  private storageRefreshTimer?: ReturnType<typeof setTimeout>;
  private pendingLoginStorageChanged = false;
  private reloadRequiredFlag = false;
  private observationGap = false;
  private nativeAdoptionWindowUntil = 0;
  private ownNativeMutation = false;
  private identityConfirmationRequired = false;
  private confirmedIdentityGeneration = -1;
  private lastVerifiedAuthenticatedFingerprint?: string;

  constructor(private readonly options: CodexAppServerSubscriptionAdapterOptions) {}

  isolationAllowed() {
    return this.options.isolationGuard?.() ?? true;
  }

  isOfficialProviderEnabled() {
    return this.options.officialProviderEnabled?.() ?? true;
  }

  observeClient(client: CodexAppServerClientLike) {
    this.ensureStorageWatcher();
    if (this.client === client) return;
    this.detachClient();
    this.client = client;
    this.invalidateGeneration();
    this.notificationListener = (notification) => this.handleNotification(notification);
    this.disconnectListener = () => this.connectionInvalidated();
    client.on("notification", this.notificationListener);
    client.on("disconnect", this.disconnectListener);
  }

  connectionInvalidated() {
    if (this.disposed) return;
    this.invalidateGeneration();
    this.detachClient();
  }

  async readStatus() {
    if (this.disposed || !this.isolationAllowed()) return { state: "unavailable" as const };
    this.ensureStorageWatcher();
    const current = await this.refreshStatus({ allowStart: false });
    return current;
  }

  subscribe(listener: (notification: AgentSubscriptionNotification) => void) {
    this.ensureStorageWatcher();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.generation += 1;
    this.pendingLogin = undefined;
    this.recentLoginCompletions.clear();
    this.usage = undefined;
    this.status = undefined;
    this.listeners.clear();
    this.pendingLoginStorageChanged = false;
    this.reloadRequiredFlag = false;
    this.observationGap = false;
    this.nativeAdoptionWindowUntil = 0;
    this.ownNativeMutation = false;
    this.identityConfirmationRequired = false;
    this.clearStorageRefreshTimer();
    this.closeStorageWatcher();
    this.detachClient();
  }

  async startLogin(options: { interaction?: "device-code" | "browser" } = {}): Promise<AgentSubscriptionLoginInteraction> {
    return this.withOperationLock(async () => {
      if (!this.isolationAllowed()) {
        throw subscriptionError("AGENT_SUBSCRIPTION_ISOLATION_UNAVAILABLE", "The instance Codex account storage is not isolated.", 409);
      }
      if (!this.isOfficialProviderEnabled()) {
        throw subscriptionError("AGENT_SUBSCRIPTION_DISABLED", "The Codex built-in provider is disabled for this instance.", 409);
      }
      if (this.pendingLogin) {
        throw subscriptionError("AGENT_SUBSCRIPTION_LOGIN_PENDING", "A ChatGPT login is already pending for this instance.", 409);
      }
      await this.preflightOfficialOperation();
      if (this.requiresReload()) throw reloadRequiredError();
      const client = await this.requireClient();
      const interaction = options.interaction ?? "device-code";
      if (interaction === "browser" && !client.startChatgptBrowserLogin) {
        throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", "Codex app-server does not support browser ChatGPT login.");
      }
      if (interaction === "device-code" && !client.startChatgptDeviceCodeLogin) {
        throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", "Codex app-server does not support ChatGPT device-code login.");
      }
      const generation = this.generation;
      const storageEpoch = this.storageEpoch;
      await this.verifyOfficialConfig(client, generation);
      let result: JsonValue;
      try {
        result = interaction === "browser"
          ? await client.startChatgptBrowserLogin!()
          : await client.startChatgptDeviceCodeLogin!();
      } catch (error) {
        throw nativeError(error, "starting login");
      }
      if (generation !== this.generation
        || this.hasConfiguredAuthWatcher() && (!this.observationContinuous || storageEpoch !== this.storageEpoch)
      ) {
        throw subscriptionError("AGENT_SUBSCRIPTION_STALE_RESULT", "Codex account storage or connection changed while starting login.", 409);
      }
      const response = asObject(result);
      const expectedType = interaction === "browser" ? "chatgpt" : "chatgptDeviceCode";
      if (response?.type !== expectedType) {
        throw subscriptionError("AGENT_SUBSCRIPTION_LOGIN_UNSUPPORTED", "Codex app-server returned an unsupported login interaction.");
      }
      const loginId = trimmedString(response.loginId);
      let exchange: AgentSubscriptionLoginInteraction;
      if (interaction === "browser") {
        const authorizationUrl = httpsUrl(response.authUrl);
        if (!loginId || !authorizationUrl) {
          throw subscriptionError("AGENT_SUBSCRIPTION_INVALID_RESPONSE", "Codex app-server returned an invalid browser login.", 502);
        }
        exchange = { kind: "browser", authorizationUrl };
      } else {
        const verificationUrl = httpsUrl(response.verificationUrl);
        const userCode = trimmedString(response.userCode);
        if (!loginId || !verificationUrl || !userCode) {
          throw subscriptionError("AGENT_SUBSCRIPTION_INVALID_RESPONSE", "Codex app-server returned an invalid device-code login.", 502);
        }
        exchange = { kind: "device-code", verificationUrl, userCode };
      }
      this.pendingLogin = { loginId, generation };
      this.pendingLoginStorageChanged = false;
      this.commitStatus(this.statusForPending(this.status));
      const earlyCompletion = this.recentLoginCompletions.get(loginId);
      if (earlyCompletion) {
        this.recentLoginCompletions.delete(loginId);
        void this.refreshStatus({ clearPendingForLoginId: loginId }).catch(() => this.reportRefreshFailure());
      }
      return exchange;
    });
  }

  async cancelLogin(): Promise<void> {
    return this.withOperationLock(async () => {
      if (!this.isolationAllowed()) {
        throw subscriptionError("AGENT_SUBSCRIPTION_ISOLATION_UNAVAILABLE", "The instance Codex account storage is not isolated.", 409);
      }
      const pending = this.pendingLogin;
      if (!pending) return;
      const client = await this.requireClient();
      if (!client.cancelAccountLogin) {
        throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", "Codex app-server does not support login cancellation.");
      }
      let result: JsonValue;
      try {
        result = await client.cancelAccountLogin(pending.loginId);
      } catch (error) {
        throw nativeError(error, "canceling login");
      }
      if (this.generation !== pending.generation || this.pendingLogin !== pending) return;
      const status = trimmedString(asObject(result)?.status, 40);
      if (status !== "canceled" && status !== "notFound") {
        throw subscriptionError("AGENT_SUBSCRIPTION_INVALID_RESPONSE", "Codex app-server returned an invalid login cancellation result.", 502);
      }
      this.pendingLogin = undefined;
      const shouldRecheck = this.pendingLoginStorageChanged;
      this.pendingLoginStorageChanged = false;
      this.commitStatus(this.statusForPending(this.status));
      if (shouldRecheck) await this.refreshStatus({ allowStart: false });
    });
  }

  async logout(): Promise<void> {
    return this.withOperationLock(async () => {
      if (!this.isolationAllowed()) {
        throw subscriptionError("AGENT_SUBSCRIPTION_ISOLATION_UNAVAILABLE", "The instance Codex account storage is not isolated.", 409);
      }
      if (this.pendingLogin) await this.cancelPendingLogin();
      await this.preflightOfficialOperation();
      if (this.requiresReload()) throw reloadRequiredError();
      const client = await this.requireClient();
      if (!client.logoutAccount) {
        throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", "Codex app-server does not support logout.");
      }
      const generation = this.generation;
      const officialEnabled = this.isOfficialProviderEnabled();
      if (officialEnabled) {
        await this.verifyOfficialConfig(client, generation);
      } else {
        const before = await this.refreshStatus();
        if (generation !== this.generation) {
          throw subscriptionError("AGENT_SUBSCRIPTION_STALE_RESULT", "Codex app-server connection changed during logout.", 409);
        }
        if (before.state === "unverified" || before.state === "unavailable") {
          throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", "Codex ChatGPT login could not be verified before logging out.", 503);
        }
        if (before.state === "not-authenticated") return;
      }
      this.ownNativeMutation = true;
      try {
        await client.logoutAccount();
      } catch (error) {
        this.ownNativeMutation = false;
        throw nativeError(error, "logging out");
      }
      if (generation !== this.generation) {
        this.ownNativeMutation = false;
        throw subscriptionError("AGENT_SUBSCRIPTION_STALE_RESULT", "Codex app-server connection changed during logout.", 409);
      }
      this.usage = undefined;
      await this.settleStorageChangesForOwnMutation();
      const verified = await this.refreshStatus();
      this.ownNativeMutation = false;
      if (generation !== this.generation) {
        throw subscriptionError("AGENT_SUBSCRIPTION_STALE_RESULT", "Codex app-server connection changed during logout.", 409);
      }
      if (verified.state === "authenticated") {
        this.commitStatus({ state: "unverified", loginPending: false });
        throw subscriptionError("AGENT_SUBSCRIPTION_LOGOUT_INCOMPLETE", "Codex app-server still reports an authenticated account.", 409);
      }
      if (verified.state === "unverified" || verified.state === "unavailable") {
        throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", "Codex app-server could not verify the logout.", 503);
      }
    });
  }

  async listModels(input: { cursor?: string } = {}): Promise<AgentSubscriptionModelPage> {
    if (!this.isolationAllowed()) {
      throw subscriptionError("AGENT_SUBSCRIPTION_ISOLATION_UNAVAILABLE", "The instance Codex account storage is not isolated.", 409);
    }
    if (!this.isOfficialProviderEnabled()) {
      throw subscriptionError("AGENT_SUBSCRIPTION_DISABLED", "The Codex built-in provider is disabled for this instance.", 409);
    }
    const status = await this.requireAuthenticatedStatus();
    this.requireAuthenticatedState(status, "reading official models");
    const client = await this.requireReadonlyClient("reading official models");
    if (!client.listCodexModels) {
      throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", "Codex app-server does not support official model discovery.");
    }
    const generation = this.generation;
    const storageEpoch = this.storageEpoch;
    const storagePath = this.configuredAuthFilePath();
    const storageVerifiedAtStart = this.verifiedStorageFingerprint;
    this.requireVerifiedAuthenticatedStatus(generation);
    const cursor = trimmedString(input.cursor, MAX_CURSOR_LENGTH);
    let result: JsonValue;
    try {
      result = await client.listCodexModels({ ...(cursor ? { cursor } : {}), limit: 100, includeHidden: true });
    } catch (error) {
      throw nativeError(error, "reading official models");
    }
    if (generation !== this.generation
      || this.hasConfiguredAuthWatcher() && (
        !this.observationContinuous
        || storageEpoch !== this.storageEpoch
        || !storagePath
        || storageFingerprint(storagePath) !== storageVerifiedAtStart
      )
    ) {
      throw subscriptionError("AGENT_SUBSCRIPTION_STALE_RESULT", "Codex app-server connection or account storage changed while reading models.", 409);
    }
    return projectCodexModelPage(result, cursor);
  }

  async readUsage(): Promise<AgentSubscriptionUsage> {
    if (!this.isolationAllowed()) {
      throw subscriptionError("AGENT_SUBSCRIPTION_ISOLATION_UNAVAILABLE", "The instance Codex account storage is not isolated.", 409);
    }
    if (!this.isOfficialProviderEnabled()) {
      throw subscriptionError("AGENT_SUBSCRIPTION_DISABLED", "The Codex built-in provider is disabled for this instance.", 409);
    }
    const status = await this.requireAuthenticatedStatus();
    this.requireAuthenticatedState(status, "reading usage");
    const client = await this.requireReadonlyClient("reading usage");
    if (!client.readAccountRateLimits) {
      throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", "Codex app-server does not support usage reads.");
    }
    const generation = this.generation;
    const storageEpoch = this.storageEpoch;
    const storagePath = this.configuredAuthFilePath();
    const storageVerifiedAtStart = this.verifiedStorageFingerprint;
    this.requireVerifiedAuthenticatedStatus(generation);
    let result: JsonValue;
    try {
      result = await client.readAccountRateLimits();
    } catch (error) {
      throw nativeError(error, "reading usage");
    }
    if (generation !== this.generation
      || this.hasConfiguredAuthWatcher() && (
        !this.observationContinuous
        || storageEpoch !== this.storageEpoch
        || !storagePath
        || storageFingerprint(storagePath) !== storageVerifiedAtStart
      )
    ) {
      throw subscriptionError("AGENT_SUBSCRIPTION_STALE_RESULT", "Codex app-server connection or account storage changed while reading usage.", 409);
    }
    const usage = projectCodexUsage(result);
    this.usage = usage;
    return usage;
  }

  async reload(): Promise<AgentSubscriptionStatus> {
    return this.withOperationLock(async () => {
      if (this.disposed) throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", "Subscription adapter is disposed.", 503);
      if (!this.isolationAllowed()) {
        throw subscriptionError("AGENT_SUBSCRIPTION_ISOLATION_UNAVAILABLE", "The instance Codex account storage is not isolated.", 409);
      }
      if (!this.options.reloadProcess) {
        throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", "This agent does not support reloading the shared native process.");
      }
      const filePath = this.configuredAuthFilePath();
      const baselineFingerprint = this.lastVerifiedAuthenticatedFingerprint;
      const gapBefore = this.observationGap;
      const watcherBefore = !this.hasConfiguredAuthWatcher() || this.ensureStorageWatcher();
      if (!watcherBefore) {
        this.observationGap = true;
        this.reloadRequiredFlag = true;
        throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", "Codex account storage could not be observed before reloading.", 503);
      }
      const beforeFingerprint = filePath ? storageFingerprint(filePath) : undefined;
      this.nativeAdoptionWindowUntil = 0;
      this.clearStorageRefreshTimer();
      try {
        await this.options.reloadProcess();
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && "statusCode" in error) throw error;
        throw subscriptionError("AGENT_SUBSCRIPTION_RELOAD_FAILED", error instanceof Error ? error.message : "The Codex shared process could not be reloaded.", 503);
      }
      this.pendingLogin = undefined;
      this.pendingLoginStorageChanged = false;
      this.recentLoginCompletions.clear();
      await this.requireClient();
      const watcherAfter = !this.hasConfiguredAuthWatcher() || this.ensureStorageWatcher();
      if (!watcherAfter) {
        this.observationGap = true;
        this.reloadRequiredFlag = true;
        this.commitStatus({ state: "unverified" });
        throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", "Codex account storage could not be verified after reloading.", 503);
      }
      const afterRestartFingerprint = filePath ? storageFingerprint(filePath) : undefined;
      if (filePath && beforeFingerprint !== afterRestartFingerprint) {
        this.noteStorageChange(true);
        throw subscriptionError("AGENT_SUBSCRIPTION_RELOAD_STALE", "Codex account storage changed while reloading the shared process.", 409);
      }
      this.observationGap = false;
      this.reloadRequiredFlag = false;
      const status = await this.refreshStatus({ allowStart: false });
      if (status.state !== "authenticated" && status.state !== "not-authenticated") {
        this.reloadRequiredFlag = true;
        this.commitStatus({ state: "unverified" });
        throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", "Codex account state could not be verified after reloading.", 503);
      }
      if (status.state === "authenticated") {
        const continuityProven = !gapBefore
          && baselineFingerprint !== undefined
          && afterRestartFingerprint === baselineFingerprint;
        if (!continuityProven) this.markIdentityContinuityUnproven();
        this.lastVerifiedAuthenticatedFingerprint = afterRestartFingerprint;
      } else {
        this.lastVerifiedAuthenticatedFingerprint = undefined;
      }
      return this.status ?? status;
    });
  }

  identityContinuityConfirmationRequired() {
    return this.identityConfirmationRequired && this.confirmedIdentityGeneration !== this.storageEpoch;
  }

  confirmIdentityContinuity() {
    this.confirmedIdentityGeneration = this.storageEpoch;
    this.identityConfirmationRequired = false;
  }

  private markIdentityContinuityUnproven() {
    if (this.confirmedIdentityGeneration !== this.storageEpoch) this.identityConfirmationRequired = true;
  }

  private requiresReload() {
    return this.hasConfiguredAuthWatcher() && (this.reloadRequiredFlag || this.observationGap);
  }

  private noteNativeAdoption() {
    this.nativeAdoptionWindowUntil = Date.now() + 250;
    if (!this.observationGap) this.reloadRequiredFlag = false;
  }

  private async cancelPendingLogin() {
    const pending = this.pendingLogin;
    if (!pending) return;
    const client = await this.requireClient();
    if (!client.cancelAccountLogin) {
      throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", "Codex app-server does not support login cancellation.");
    }
    let result: JsonValue;
    try {
      result = await client.cancelAccountLogin(pending.loginId);
    } catch (error) {
      throw nativeError(error, "canceling login");
    }
    if (this.generation !== pending.generation || this.pendingLogin !== pending) return;
    const status = trimmedString(asObject(result)?.status, 40);
    if (status !== "canceled" && status !== "notFound") {
      throw subscriptionError("AGENT_SUBSCRIPTION_INVALID_RESPONSE", "Codex app-server returned an invalid login cancellation result.", 502);
    }
    this.pendingLogin = undefined;
  }

  private async refreshStatus(options: { clearPendingForLoginId?: string; allowStart?: boolean } = {}) {
    if (this.disposed) return { state: "unavailable" as const };
    if (this.hasConfiguredAuthWatcher() && !this.ensureStorageWatcher()) {
      if (!this.observationGap) {
        this.observationGap = true;
        this.reloadRequiredFlag = true;
        this.storageEpoch += 1;
        this.refreshSequence += 1;
      }
      this.invalidateForStorageChange();
      return this.status ?? { state: "unverified" as const };
    }
    const client = options.allowStart === true
      ? await this.requireClient()
      : await this.readonlyClient();
    if (!client || this.disposed) return { state: "unavailable" as const };
    const generation = this.generation;
    const officialEnabled = this.isOfficialProviderEnabled();
    const storagePath = this.configuredAuthFilePath();
    if (storagePath && this.verifiedStorageFingerprint !== undefined
      && storageFingerprint(storagePath) !== this.verifiedStorageFingerprint
      && this.storageEpoch === this.verifiedStorageEpoch
    ) {
      this.noteStorageChange(false);
    }
    const sequence = ++this.refreshSequence;
    const storageEpoch = this.storageEpoch;
    const storageBefore = storagePath ? storageFingerprint(storagePath) : undefined;
    let next: AgentSubscriptionStatus;
    try {
      next = await this.readNativeStatus(client, generation, sequence, officialEnabled);
    } catch {
      if (options.clearPendingForLoginId
        && this.pendingLogin?.loginId === options.clearPendingForLoginId
        && this.pendingLogin.generation === generation
        && generation === this.generation
      ) {
        this.pendingLogin = undefined;
        this.commitStatus({ state: "unverified" });
        return this.status ?? { state: "unverified" as const };
      }
      if (generation !== this.generation || sequence !== this.refreshSequence) {
        return this.status ?? { state: "unverified" as const };
      }
      this.commitStatus({ state: "unavailable" });
      return this.status as AgentSubscriptionStatus;
    }
    if (generation !== this.generation || sequence !== this.refreshSequence) {
      return this.status ?? { state: "unverified" as const };
    }
    if (storagePath) {
      const storageAfter = storageFingerprint(storagePath);
      if (!this.observationContinuous
        || storageEpoch !== this.storageEpoch
        || storageBefore !== storageAfter
        || this.configuredAuthFilePath() !== storagePath
      ) {
        if (storageBefore !== storageAfter || !this.observationContinuous) {
          this.noteStorageChange(false);
        }
        return this.status ?? { state: "unverified" as const };
      }
      this.verifiedStorageEpoch = this.storageEpoch;
      this.verifiedStorageFingerprint = storageAfter;
      this.lastObservedStorageFingerprint = storageAfter;
      if (this.reloadRequiredFlag || this.observationGap) {
        this.commitStatus({ state: "unverified" });
        return this.status as AgentSubscriptionStatus;
      }
      if (next.state === "authenticated") {
        this.lastVerifiedAuthenticatedFingerprint = storageAfter;
      } else if (next.state === "not-authenticated") {
        this.lastVerifiedAuthenticatedFingerprint = undefined;
      }
    }
    if (next.state === "unverified") return this.status ?? next;
    if (options.clearPendingForLoginId
      && this.pendingLogin?.loginId === options.clearPendingForLoginId
      && this.pendingLogin.generation === generation
    ) {
      this.pendingLogin = undefined;
      this.pendingLoginStorageChanged = false;
    }
    this.commitStatus(next);
    return this.status as AgentSubscriptionStatus;
  }

  private async verifyOfficialConfig(client: CodexAppServerClientLike, generation: number) {
    if (!client.readCodexConfig) return;
    let config: JsonValue;
    try {
      config = await client.readCodexConfig();
    } catch (error) {
      throw nativeError(error, "reading Codex configuration");
    }
    if (generation !== this.generation) {
      throw subscriptionError("AGENT_SUBSCRIPTION_STALE_RESULT", "Codex app-server connection changed while reading Codex configuration.", 409);
    }
    if (!codexConfigSupportsOfficialSubscription(config)) {
      throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", "Codex is not configured for the official ChatGPT provider.", 409);
    }
  }

  private async readNativeStatus(
    client: CodexAppServerClientLike,
    generation: number,
    sequence: number,
    officialEnabled = true,
  ): Promise<AgentSubscriptionStatus> {
    if (!client.readCodexAccount || !client.readCodexAuthStatus) {
      return { state: "unavailable" };
    }
    if (officialEnabled) {
      if (!client.readCodexConfig) return { state: "unavailable" };
      const config = await client.readCodexConfig();
      if (!this.isCurrentRefresh(generation, sequence)) return { state: "unverified" };
      if (!codexConfigSupportsOfficialSubscription(config)) return { state: "unavailable" };
    }
    const [account, auth] = await Promise.all([client.readCodexAccount(), client.readCodexAuthStatus()]);
    if (!this.isCurrentRefresh(generation, sequence)) return { state: "unverified" };
    return projectCodexSubscriptionStatus(account, auth);
  }

  private isCurrentRefresh(generation: number, sequence: number) {
    return !this.disposed && generation === this.generation && sequence === this.refreshSequence;
  }

  private async requireAuthenticatedStatus() {
    if (this.disposed) throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", "Subscription adapter is disposed.", 503);
    await this.preflightOfficialOperation();
    if (this.status?.state === "authenticated"
      && this.statusGeneration === this.generation
      && (!this.hasConfiguredAuthWatcher() || this.storageEpoch === this.verifiedStorageEpoch)
    ) return this.status;
    return this.refreshStatus({ allowStart: false });
  }

  private requireAuthenticatedState(status: AgentSubscriptionStatus, action: string) {
    if (status.state === "authenticated") return;
    if (status.state === "unverified") {
      throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", `Codex ChatGPT login could not be verified before ${action}.`, 503);
    }
    if (status.state === "unavailable") {
      throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", `Codex app-server is unavailable before ${action}.`, 503);
    }
    throw subscriptionError("AGENT_SUBSCRIPTION_NOT_AUTHENTICATED", `ChatGPT login is required before ${action}.`, 409);
  }

  private requireVerifiedAuthenticatedStatus(generation: number) {
    if (this.statusGeneration === generation && this.status?.state === "authenticated"
      && (!this.hasConfiguredAuthWatcher()
        || (this.observationContinuous
          && this.storageEpoch === this.verifiedStorageEpoch
          && Boolean(this.configuredAuthFilePath())
          && storageFingerprint(this.configuredAuthFilePath()!) === this.verifiedStorageFingerprint))
    ) return;
    throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", "Codex ChatGPT login could not be verified.", 503);
  }

  private async requireClient() {
    if (this.disposed) {
      throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", "Subscription adapter is disposed.", 503);
    }
    const client = await this.options.readyClient();
    if (!this.client || this.client !== client) this.observeClient(client);
    return client;
  }

  private async readonlyClient() {
    if (this.disposed) {
      throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", "Subscription adapter is disposed.", 503);
    }
    if (this.options.readClient) {
      const client = await this.options.readClient();
      if (!client || this.disposed) return undefined;
      if (!this.client || this.client !== client) this.observeClient(client);
      return client;
    }
    const client = this.client;
    if (!client || client.isConnected?.() === false) return undefined;
    return client;
  }

  private async requireReadonlyClient(action: string) {
    const client = await this.readonlyClient();
    if (!client) {
      throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", `Codex app-server is not running; start it before ${action}.`, 503);
    }
    return client;
  }

  private handleNotification(notification: CodexNotification) {
    if (this.disposed) return;
    if (notification.method === "account/updated") {
      this.clearStorageRefreshTimer();
      this.noteNativeAdoption();
      if (this.status?.state === "authenticated") this.commitStatus({ ...this.status, state: "unverified" });
      void this.refreshStatus().catch(() => this.reportRefreshFailure());
      return;
    }
    if (notification.method === "account/login/completed") {
      this.clearStorageRefreshTimer();
      const params = asObject(notification.params);
      const success = params?.success === true;
      if (success) this.noteNativeAdoption();
      const loginId = trimmedString(params?.loginId, MAX_TEXT_LENGTH);
      if (!loginId) {
        void this.refreshStatus().catch(() => this.reportRefreshFailure());
        return;
      }
      const pending = this.pendingLogin;
      if (pending?.loginId === loginId && pending.generation === this.generation) {
        this.pendingLogin = undefined;
        this.pendingLoginStorageChanged = false;
        this.commitStatus(this.statusForPending(this.status));
        void this.refreshStatus().catch(() => this.reportRefreshFailure());
        return;
      }
      this.rememberLoginCompletion(loginId, success);
      void this.refreshStatus().catch(() => this.reportRefreshFailure());
      return;
    }
    if (notification.method === "account/rateLimits/updated") {
      this.applySparseUsageNotification(notification.params);
    }
  }

  private applySparseUsageNotification(params: unknown) {
    if (this.status?.state !== "authenticated") return;
    const payload = asObject(params);
    if (!payload?.rateLimits) return;
    if (this.usage) {
      this.usage = mergeCodexUsageSparse(this.usage, payload);
      this.publish({ type: "usage", usage: this.usage });
      return;
    }
    void this.readUsage()
      .then((usage) => this.publish({ type: "usage", usage }))
      .catch(() => this.reportRefreshFailure());
  }

  private rememberLoginCompletion(loginId: string, success: boolean) {
    this.recentLoginCompletions.set(loginId, { success });
    while (this.recentLoginCompletions.size > 32) {
      const oldest = this.recentLoginCompletions.keys().next().value;
      if (!oldest) break;
      this.recentLoginCompletions.delete(oldest);
    }
  }

  private invalidateGeneration() {
    this.generation += 1;
    this.refreshSequence += 1;
    this.pendingLogin = undefined;
    this.pendingLoginStorageChanged = false;
    this.recentLoginCompletions.clear();
    this.usage = undefined;
    if (this.status) this.commitStatus({ state: "unverified" });
  }

  private statusForPending(status: AgentSubscriptionStatus | undefined): AgentSubscriptionStatus {
    const base = status ?? { state: "unverified" as const };
    return { ...base, loginPending: Boolean(this.pendingLogin), reloadRequired: this.reloadRequiredFlag || this.observationGap };
  }

  private commitStatus(next: AgentSubscriptionStatus) {
    const normalized: AgentSubscriptionStatus = {
      ...next,
      loginPending: Boolean(this.pendingLogin),
      reloadRequired: this.reloadRequiredFlag || this.observationGap,
    };
    const previous = this.status;
    const identityChanged = previous?.state !== normalized.state
      || previous?.account?.email !== normalized.account?.email
      || previous?.account?.planType !== normalized.account?.planType;
    if (identityChanged || (previous?.state === "authenticated" && normalized.state !== "authenticated")) {
      this.usage = undefined;
    }
    this.status = normalized;
    this.statusGeneration = this.generation;
    if (previous && previous.state === normalized.state
      && previous.loginPending === normalized.loginPending
      && previous.reloadRequired === normalized.reloadRequired
      && previous.account?.email === normalized.account?.email
      && previous.account?.planType === normalized.account?.planType
    ) return;
    this.publish({ type: "status", status: normalized });
    if (identityChanged) this.publish({ type: "models-invalidated" });
  }

  private publish(notification: AgentSubscriptionNotification) {
    for (const listener of [...this.listeners]) {
      try {
        listener(notification);
      } catch {
        this.options.onDiagnostic?.({ code: "CODEX_SUBSCRIPTION_LISTENER_FAILED" });
      }
    }
  }

  private detachClient() {
    if (!this.client) return;
    if (this.notificationListener) this.client.off("notification", this.notificationListener);
    if (this.disconnectListener) this.client.off("disconnect", this.disconnectListener);
    this.notificationListener = undefined;
    this.disconnectListener = undefined;
    this.client = undefined;
  }

  private configuredAuthFilePath() {
    const value = this.options.officialAuthFilePath?.();
    return typeof value === "string" && value.trim() ? value : undefined;
  }

  private hasConfiguredAuthWatcher() {
    return Boolean(this.options.officialAuthFilePath);
  }

  private ensureStorageWatcher(): boolean {
    const filePath = this.configuredAuthFilePath();
    if (!filePath) {
      this.closeStorageWatcher();
      return true;
    }
    if (this.disposed) return false;
    const directory = path.dirname(filePath);
    if (this.authWatcher && this.authWatcherDirectory === directory) return this.observationContinuous;
    this.closeStorageWatcher();
    try {
      const target = path.basename(filePath);
      const watcher = fs.watch(directory, { persistent: false }, (_eventType, filename) => {
        if (this.disposed || this.authWatcher !== watcher) return;
        if (filename !== null && path.basename(String(filename)) !== target) return;
        if (storageFingerprint(filePath) === this.lastObservedStorageFingerprint) return;
        this.noteStorageChange(true);
      });
      watcher.on("error", () => {
        if (this.disposed || this.authWatcher !== watcher) return;
        this.closeStorageWatcher();
        this.markObservationGap();
      });
      watcher.on("close", () => {
        if (this.disposed || this.authWatcher !== watcher) return;
        this.authWatcher = undefined;
        this.authWatcherDirectory = undefined;
        this.markObservationGap();
      });
      this.authWatcher = watcher;
      this.authWatcherDirectory = directory;
      this.lastObservedStorageFingerprint = storageFingerprint(filePath);
      this.observationContinuous = true;
      return true;
    } catch {
      this.observationContinuous = false;
      return false;
    }
  }

  private closeStorageWatcher() {
    const watcher = this.authWatcher;
    this.authWatcher = undefined;
    this.authWatcherDirectory = undefined;
    if (!watcher) return;
    try {
      watcher.close();
    } catch {
      // The watch handle may already be closed after an OS-level interruption.
    }
  }

  private markObservationGap() {
    if (this.disposed) return;
    this.observationContinuous = false;
    this.observationGap = true;
    this.reloadRequiredFlag = true;
    this.identityConfirmationRequired = false;
    this.storageEpoch += 1;
    this.refreshSequence += 1;
    this.invalidateForStorageChange();
  }

  private noteStorageChange(scheduleRefresh: boolean) {
    if (this.disposed) return;
    const filePath = this.configuredAuthFilePath();
    if (filePath) this.lastObservedStorageFingerprint = storageFingerprint(filePath);
    this.storageEpoch += 1;
    this.refreshSequence += 1;
    this.storageEventSequence += 1;
    this.identityConfirmationRequired = false;
    if (this.pendingLogin) this.pendingLoginStorageChanged = true;
    const adopted = this.ownNativeMutation || Date.now() <= this.nativeAdoptionWindowUntil;
    if (adopted) {
      this.nativeAdoptionWindowUntil = 0;
      if (!this.observationGap) this.reloadRequiredFlag = false;
    } else {
      this.reloadRequiredFlag = true;
    }
    this.invalidateForStorageChange();
    if (scheduleRefresh) this.scheduleStorageRefresh();
  }

  private invalidateForStorageChange() {
    this.usage = undefined;
    const previous = this.status;
    if (!previous) return;
    this.commitStatus({ ...previous, state: "unverified" });
    if (previous.state === "unverified" && !this.reloadRequiredFlag) this.publish({ type: "models-invalidated" });
    else if (previous.state === "unverified" && previous.reloadRequired === (this.reloadRequiredFlag || this.observationGap)) {
      this.publish({ type: "models-invalidated" });
    }
  }

  private scheduleStorageRefresh() {
    this.clearStorageRefreshTimer();
    const sequence = this.storageEventSequence;
    this.storageRefreshTimer = setTimeout(() => {
      this.storageRefreshTimer = undefined;
      if (this.disposed || sequence !== this.storageEventSequence) return;
      void this.refreshStatus({ allowStart: false }).catch(() => this.reportRefreshFailure());
    }, STORAGE_SETTLE_MS);
  }

  private clearStorageRefreshTimer() {
    if (!this.storageRefreshTimer) return;
    clearTimeout(this.storageRefreshTimer);
    this.storageRefreshTimer = undefined;
  }

  private async preflightOfficialOperation() {
    if (!this.hasConfiguredAuthWatcher()) return;
    const filePath = this.configuredAuthFilePath();
    if (!filePath) return;
    if (!this.ensureStorageWatcher()) {
      this.invalidateForStorageChange();
      return;
    }
    if (this.status === undefined) {
      this.verifiedStorageEpoch = this.storageEpoch;
      this.verifiedStorageFingerprint = storageFingerprint(filePath);
      return;
    }
    const currentFingerprint = storageFingerprint(filePath);
    const missedChange = currentFingerprint !== this.verifiedStorageFingerprint
      && this.storageEpoch === this.verifiedStorageEpoch;
    if (!this.observationContinuous
      || this.storageEpoch !== this.verifiedStorageEpoch
      || missedChange
      || currentFingerprint !== this.verifiedStorageFingerprint
    ) {
      if (missedChange) this.noteStorageChange(false);
      await this.refreshStatus({ allowStart: false });
    }
  }

  private async settleStorageChangesForOwnMutation() {
    if (!this.hasConfiguredAuthWatcher()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, STORAGE_SETTLE_MS));
    this.clearStorageRefreshTimer();
  }

  private reportRefreshFailure() {
    this.options.onDiagnostic?.({ code: "CODEX_SUBSCRIPTION_STATUS_REFRESH_FAILED" });
  }

  private withOperationLock<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.operationTail.catch(() => undefined).then(operation);
    this.operationTail = run.then(() => undefined, () => undefined);
    return run;
  }
}
