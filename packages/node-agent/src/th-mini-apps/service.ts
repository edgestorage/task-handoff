import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ThMiniAppAppRevisionSchema,
  ThMiniAppBridgeBindingSchema,
  ThMiniAppBridgeCancelResultSchema,
  ThMiniAppBridgeCatalogResultSchema,
  ThMiniAppBridgeCloseResultSchema,
  ThMiniAppBridgeInvokeResultSchema,
  ThMiniAppBridgeSessionCreatedSchema,
  ThMiniAppBridgeSessionSchema,
  ThMiniAppCreateInputSchema,
  ThMiniAppFrontendDeliverySchema,
  ThMiniAppPackageGcInputSchema,
  ThMiniAppPackageGcResultSchema,
  ThMiniAppPreparedRevisionSchema,
  ThMiniAppSettingsUpdateInputSchema,
  ThMiniAppUpdateInputSchema,
  type ThMiniAppCreateInput,
  type ThMiniAppLifecycleInput,
  type ThMiniAppCreateInput as ThMiniAppCreateWireInput,
  type ThMiniAppBridgeBinding,
  type ThMiniAppBridgeCapabilities,
  type ThMiniAppBridgeCancelInput,
  type ThMiniAppBridgeCancelResult,
  type ThMiniAppBridgeCatalogResult,
  type ThMiniAppBridgeDebugInvokeResult,
  type ThMiniAppBridgeInvokeInput,
  type ThMiniAppBridgeInvokeResult,
  type ThMiniAppBridgeSession,
  type ThMiniAppBridgeSessionCreated,
  type ThMiniAppFrontendDelivery,
  type ThMiniAppFrontendFileExpectation,
  type ThMiniAppSettingsUpdateInput,
  type ThMiniAppUpdateInput,
} from "@task-handoff/protocol/th-mini-app-internal";
import { parseThMiniAppBridgeDebugInvokeResult } from "@task-handoff/protocol/th-mini-app-internal";
import {
  TH_MINI_APP_STORE_ARCHIVE_CONTENT_TYPE,
  TH_MINI_APP_STORE_DIGEST_HEADER,
  TH_MINI_APP_STORE_INGEST_PATH,
  TH_MINI_APP_STORE_SIZE_HEADER,
  ThMiniAppStoreIngestResultSchema,
  ThMiniAppStoreInstallCommandSchema,
  type ThMiniAppResolvedCatalogEntry,
  type ThMiniAppStoreIngestResult,
  type ThMiniAppStoreInstallCommand,
} from "@task-handoff/protocol/th-mini-app-store-internal";
import type { ControlledInstance } from "@task-handoff/protocol/control-plane";
import {
  compileThMiniAppJsonSchema,
  thMiniAppAgentToolDirectory,
  thMiniAppWidgetPreferences,
  type ThMiniAppAgentToolDescriptor,
  type ThMiniAppManifest,
} from "@task-handoff/th-mini-app-protocol";
import {
  ThMiniAppAgentInvocationClaimInputSchema,
  ThMiniAppAgentInvocationClaimSchema,
  ThMiniAppAgentInvocationCancelledEventSchema,
  ThMiniAppAgentInvocationListSchema,
  ThMiniAppAgentInvocationRequestEventSchema,
  ThMiniAppAgentInvocationResultInputSchema,
  ThMiniAppAgentInvocationResultAcceptedSchema,
  ThMiniAppInstanceAgentCancelInputSchema,
  ThMiniAppInstanceAgentCancelResultSchema,
  ThMiniAppInstanceAgentInvokeInputSchema,
  ThMiniAppInstanceAgentInvokeResultSchema,
  ThMiniAppToolCallResultSchema,
  publicThMiniAppToolError,
  thMiniAppToolErrorResult,
  thMiniAppToolSuccessResult,
  validateThMiniAppToolCallResult,
  type ThMiniAppAgentInvocationRequestEvent,
  type ThMiniAppAgentToolCatalog,
  type ThMiniAppSessionWidgetSnapshot,
  type ThMiniAppToolCallResult,
  type ThMiniAppWidgetEligibility,
} from "@task-handoff/protocol/th-mini-app-widget";
import type { NodeAgentState } from "../state.ts";
import type { AiSessionProjectionReader } from "../events.ts";
import { projectThMiniAppEvent } from "./project.ts";
import { thMiniAppStoreRequestFingerprint, type ThMiniAppRepository } from "./store.ts";
import {
  downloadThMiniAppStorePackage,
  type ThMiniAppStoreDownload,
} from "./store-download.ts";

const TH_MINI_APP_STORE_UPLOAD_TIMEOUT_MS = 10 * 60_000;

type ThMiniAppServiceOptions = {
  state: NodeAgentState;
  repository: ThMiniAppRepository;
  fetchImpl: typeof fetch;
  resolveInstanceWeb: (instance: ControlledInstance) => Promise<string>;
  publish: (event: unknown) => void;
  onAppChanged?: (instanceId: string, appId: string) => void;
  debuggingApps?: () => Set<string>;
  aiSessionProjection?: AiSessionProjectionReader;
  downloadStorePackage?: (entry: ThMiniAppResolvedCatalogEntry) => Promise<ThMiniAppStoreDownload>;
};

type ThMiniAppAgentToolMode = "read" | "invoke";

type PendingAgentInvocation = {
  request: ThMiniAppAgentInvocationRequestEvent;
  descriptor: ThMiniAppAgentToolDescriptor;
  claimToken?: string;
  resolve: (result: ThMiniAppToolCallResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

type ThMiniAppBridgeStartRequest = {
  sessionId: string;
  actorRef: string;
  viewId: string;
  expectedRevision: number;
  frontendDigest: string;
};

function serviceError(code: string, message: string, statusCode: number, details?: Record<string, unknown>) {
  return Object.assign(new Error(message), { code, statusCode, ...(details ? { details } : {}) });
}

function requireRuntimePath(value: string, field: string) {
  if (!path.isAbsolute(value)) {
    throw serviceError("TH_MINI_APP_SOURCE_PATH_INVALID", `${field} must be an absolute controlled-instance runtime path.`, 400);
  }
  return value;
}

function revisionMetadataFromManifest(manifest: ThMiniAppManifest) {
  const widget = thMiniAppWidgetPreferences(manifest);
  return {
    surfaces: [...manifest.frontend.surfaces],
    ...(widget ? { widget } : {}),
    agentTools: thMiniAppAgentToolDirectory(manifest),
  };
}

function agentToolErrorResult(
  code: Parameters<typeof publicThMiniAppToolError>[0],
  message: string,
  options: { appId?: string; appRevision?: number; tool?: string; retryable?: boolean } = {},
) {
  return thMiniAppToolErrorResult(publicThMiniAppToolError(code, message, options));
}

export class ThMiniAppService {
  private readonly state: NodeAgentState;
  private readonly repository: ThMiniAppRepository;
  private readonly fetchImpl: typeof fetch;
  private readonly resolveInstanceWeb: (instance: ControlledInstance) => Promise<string>;
  private readonly publish: ThMiniAppServiceOptions["publish"];
  private readonly onAppChanged: ThMiniAppServiceOptions["onAppChanged"];
  private readonly debuggingApps: ThMiniAppServiceOptions["debuggingApps"];
  private readonly packageQueues = new Map<string, Promise<void>>();
  private readonly retryGc = new Set<string>();
  private readonly aiSessionProjection: ThMiniAppServiceOptions["aiSessionProjection"];
  private readonly downloadStorePackage: NonNullable<ThMiniAppServiceOptions["downloadStorePackage"]>;
  private readonly pendingAgentInvocations = new Map<string, PendingAgentInvocation>();
  private readonly bridgeSessions = new Map<string, {
    instanceId: string;
    appId: string;
    binding: ThMiniAppBridgeBinding;
    capabilities: ThMiniAppBridgeCapabilities;
    expiresAtMs: number;
  }>();

  constructor(options: ThMiniAppServiceOptions) {
    this.state = options.state;
    this.repository = options.repository;
    this.fetchImpl = options.fetchImpl;
    this.resolveInstanceWeb = options.resolveInstanceWeb;
    this.publish = options.publish;
    this.onAppChanged = options.onAppChanged;
    this.debuggingApps = options.debuggingApps;
    this.aiSessionProjection = options.aiSessionProjection;
    this.downloadStorePackage = options.downloadStorePackage
      || ((entry) => downloadThMiniAppStorePackage(entry));
  }

  snapshot(instanceId: string) {
    this.state.requireInstance(instanceId);
    return this.repository.snapshot(instanceId);
  }

  eventsAfter(instanceId: string, afterRevision: number, limit?: number) {
    this.state.requireInstance(instanceId);
    return this.repository.eventsAfter(instanceId, afterRevision, limit);
  }

  async listAgentApps(instanceId: string) {
    this.state.requireInstance(instanceId);
    const records = await this.repository.list(instanceId);
    return Promise.all(records.map(async (record) => ({
      record,
      metadata: await this.repository.getRevisionMetadata(instanceId, record.id, record.revision),
    })));
  }

  async get(instanceId: string, appId: string) {
    this.state.requireInstance(instanceId);
    return this.repository.get(instanceId, appId);
  }

  async getAgentApp(instanceId: string, appId: string) {
    const record = await this.get(instanceId, appId);
    if (!record) return undefined;
    return {
      record,
      metadata: await this.repository.getRevisionMetadata(instanceId, appId, record.revision),
    };
  }

  async widgetEligibility(instanceId: string): Promise<ThMiniAppWidgetEligibility> {
    this.state.requireInstance(instanceId);
    return this.repository.widgetEligibility(instanceId);
  }

  async agentToolCatalog(instanceId: string, appId: string): Promise<ThMiniAppAgentToolCatalog> {
    this.state.requireInstance(instanceId);
    const catalog = await this.repository.agentToolCatalog(instanceId, appId);
    if (!catalog) throw serviceError("TH_MINI_APP_NOT_FOUND", "TH Mini App was not found.", 404);
    return catalog;
  }

  async sessionWidget(instanceId: string, sessionId: string): Promise<ThMiniAppSessionWidgetSnapshot> {
    this.requireAiSession(instanceId, sessionId);
    return this.repository.sessionWidget(instanceId, sessionId);
  }

  async presentSessionWidget(instanceId: string, sessionId: string, appId: string) {
    this.requireAiSession(instanceId, sessionId);
    const change = await this.repository.presentSessionWidget(instanceId, sessionId, appId);
    if (change.changed) {
      this.failPendingAgentInvocations(instanceId, sessionId, "The session Widget changed before the frontend tool completed.");
      this.publishSessionWidgetChange(instanceId, sessionId, change.snapshot, change.reason);
    }
    return change;
  }

  async dismissSessionWidget(instanceId: string, sessionId: string, expectedRevision?: number) {
    this.requireAiSession(instanceId, sessionId);
    const change = await this.repository.clearSessionWidget(instanceId, sessionId, expectedRevision);
    if (change.snapshot.widget === null) {
      this.failPendingAgentInvocations(instanceId, sessionId, "The session Widget was closed before the frontend tool completed.");
    }
    if (change.changed) this.publishSessionWidgetChange(instanceId, sessionId, change.snapshot, change.reason);
    return change;
  }

  async removeSessionWidgetsForSessions(instanceId: string, sessionIds: readonly string[]) {
    for (const sessionId of sessionIds) {
      this.failPendingAgentInvocations(instanceId, sessionId, "The AI Session was removed before the frontend tool completed.");
    }
    return this.repository.removeSessionWidgets(instanceId, sessionIds);
  }

  async agentInvocationSnapshot(instanceId: string, sessionId: string) {
    this.requireAiSession(instanceId, sessionId);
    return ThMiniAppAgentInvocationListSchema.parse({
      instanceId,
      sessionId,
      invocations: [...this.pendingAgentInvocations.values()]
        .filter((entry) => entry.request.instanceId === instanceId
          && entry.request.sessionId === sessionId
          && entry.claimToken === undefined
          && Date.parse(entry.request.expiresAt) > Date.now())
        .map((entry) => entry.request)
        .slice(-64),
    });
  }

  async claimAgentInvocation(instanceId: string, sessionId: string, input: unknown) {
    this.requireAiSession(instanceId, sessionId);
    const parsed = ThMiniAppAgentInvocationClaimInputSchema.parse(input);
    if (parsed.sessionId !== sessionId) {
      throw serviceError("TH_MINI_APP_INVOCATION_SESSION_MISMATCH", "The invocation does not belong to this AI Session.", 409);
    }
    const entry = [...this.pendingAgentInvocations.values()].find((candidate) =>
      candidate.request.instanceId === instanceId
      && candidate.request.sessionId === sessionId
      && candidate.request.invocationId === parsed.invocationId
      && candidate.request.appId === parsed.appId
      && candidate.request.appRevision === parsed.appRevision
      && Date.parse(candidate.request.expiresAt) > Date.now());
    if (!entry) {
      throw serviceError("TH_MINI_APP_INVOCATION_NOT_FOUND", "There is no pending TH Mini App invocation for this Widget.", 404);
    }
    if (entry.claimToken) {
      throw serviceError("TH_MINI_APP_INVOCATION_CLAIMED", "The TH Mini App invocation was already claimed.", 409);
    }
    const sessionWidget = await this.repository.sessionWidget(instanceId, sessionId);
    if (!sessionWidget.widget
      || sessionWidget.widget.appId !== parsed.appId
      || sessionWidget.widget.appRevision !== parsed.appRevision) {
      throw serviceError(
        "TH_MINI_APP_INVOCATION_NOT_FOUND",
        "The TH Mini App Widget is not mounted at the invocation revision.",
        409,
      );
    }
    entry.claimToken = crypto.randomBytes(24).toString("base64url");
    return ThMiniAppAgentInvocationClaimSchema.parse({ claimToken: entry.claimToken, invocation: entry.request });
  }

  async completeAgentInvocation(instanceId: string, sessionId: string, input: unknown) {
    this.requireAiSession(instanceId, sessionId);
    const parsed = ThMiniAppAgentInvocationResultInputSchema.parse(input);
    const entry = [...this.pendingAgentInvocations.values()].find((candidate) =>
      candidate.request.instanceId === instanceId
      && candidate.request.sessionId === sessionId
      && candidate.claimToken === parsed.claimToken);
    if (!entry) {
      throw serviceError("TH_MINI_APP_INVOCATION_NOT_FOUND", "The claimed TH Mini App invocation was not found.", 404);
    }
    this.pendingAgentInvocations.delete(entry.request.invocationId);
    clearTimeout(entry.timer);
    try {
      entry.resolve(validateThMiniAppToolCallResult(
        parsed.result,
        entry.descriptor.outputSchema,
        entry.descriptor.maxOutputBytes,
      ));
    } catch (error) {
      entry.resolve(agentToolErrorResult(
        "AGENT_TOOL_OUTPUT_INVALID",
        error instanceof Error ? error.message : "The TH Mini App frontend tool returned an invalid result.",
        { appId: entry.request.appId, appRevision: entry.request.appRevision, tool: entry.request.tool },
      ));
    }
    return ThMiniAppAgentInvocationResultAcceptedSchema.parse({ accepted: true });
  }

  private readonly activeOperations = new Map<string, number>();

  private async usingApp<Result>(appId: string, operation: () => Promise<Result>) {
    this.activeOperations.set(appId, (this.activeOperations.get(appId) ?? 0) + 1);
    try {
      return await operation();
    } finally {
      const remaining = this.activeOperations.get(appId)! - 1;
      if (remaining) this.activeOperations.set(appId, remaining);
      else this.activeOperations.delete(appId);
    }
  }

  async invokeAgentTool(instanceId: string, sessionId: string, appId: string, toolName: string, args: Record<string, unknown>, signal?: AbortSignal) {
    return this.usingApp(appId, () => this.runAgentTool(instanceId, sessionId, appId, toolName, args, signal));
  }

  private async runAgentTool(
    instanceId: string,
    sessionId: string,
    appId: string,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ThMiniAppToolCallResult> {
    this.requireAiSession(instanceId, sessionId);
    const record = await this.repository.get(instanceId, appId);
    if (!record || record.status !== "active") {
      return agentToolErrorResult("AGENT_TOOL_NOT_FOUND", "The TH Mini App was not found or is archived.", { appId, tool: toolName });
    }
    const metadata = await this.repository.getRevisionMetadata(instanceId, appId, record.revision);
    const descriptor = metadata?.agentTools.find((candidate) => candidate.name === toolName);
    if (!descriptor) {
      return agentToolErrorResult("AGENT_TOOL_NOT_FOUND", `TH Mini App tool ${toolName} is not declared.`, {
        appId,
        appRevision: record.revision,
        tool: toolName,
      });
    }
    const mode = descriptor.annotations.readOnlyHint === true ? "read" : "invoke";
    const input = compileThMiniAppJsonSchema(descriptor.inputSchema).safeParse(args);
    if (!input.success) {
      return agentToolErrorResult("AGENT_TOOL_INPUT_INVALID", "The TH Mini App tool arguments do not match its input schema.", {
        appId, appRevision: record.revision, tool: toolName,
      });
    }
    if (signal?.aborted) {
      return agentToolErrorResult("AGENT_TOOL_CANCELLED", "The TH Mini App agent tool call was cancelled.", {
        appId, appRevision: record.revision, tool: toolName,
      });
    }
    try {
      await this.presentSessionWidget(instanceId, sessionId, appId);
    } catch (error) {
      if ((error as { code?: unknown })?.code === "TH_MINI_APP_WIDGET_UNSUPPORTED" && descriptor.implementation === "backend") {
        // Tab-only Apps can still expose backend tools; there is no Widget to present.
      } else {
        return agentToolErrorResult("AGENT_SURFACE_UNAVAILABLE", error instanceof Error ? error.message : "The session Widget could not be presented.", {
          appId, appRevision: record.revision, tool: toolName,
        });
      }
    }
    if (descriptor.implementation === "backend") {
      const result = await this.invokeBackendAgentTool(instanceId, sessionId, record, descriptor, args, mode, signal);
      this.publish({
        type: "th-mini-app.agent-invoked",
        invocationId: crypto.randomUUID(),
        instanceId,
        sessionId,
        appId,
        appRevision: record.revision,
        tool: toolName,
        annotations: descriptor.annotations,
        isError: result.isError,
      });
      return result;
    }
    return this.relayFrontendAgentTool(instanceId, sessionId, record, descriptor, args, mode, signal);
  }

  private async withPackages<Result>(instanceId: string, operation: () => Promise<Result>): Promise<Result> {
    const previous = this.packageQueues.get(instanceId) ?? Promise.resolve();
    const result = previous.then(operation);
    const tail = result.then(() => undefined, () => undefined);
    this.packageQueues.set(instanceId, tail);
    try {
      return await result;
    } finally {
      if (this.packageQueues.get(instanceId) === tail) this.packageQueues.delete(instanceId);
    }
  }

  async create(instanceId: string, input: ThMiniAppCreateWireInput) {
    return this.withPackages(instanceId, () => this.createProject(instanceId, input));
  }

  private async createProject(instanceId: string, input: ThMiniAppCreateWireInput) {
    const parsed = ThMiniAppCreateInputSchema.parse(input);
    const instance = this.requireInstance(instanceId);
    const { appRevision, manifest, projectDigest } = await this.prepare(instance, 1, parsed.projectPath);
    const record = await this.repository.create({
      instanceId,
      retention: parsed.retention ?? "temporary",
      projectDigest,
      ...(parsed.storyId ? { storyId: parsed.storyId } : {}),
      name: manifest.name,
      ...(manifest.description ? { description: manifest.description } : {}),
      manifestDigest: appRevision.manifestDigest,
      frontend: appRevision.frontend,
      ...(appRevision.backend ? { backend: appRevision.backend } : {}),
      metadata: revisionMetadataFromManifest(manifest),
    });
    await this.publishChanged(instanceId, record.id, record.stateRevision);
    if (record.retention === "temporary") await this.reconcileRetention(instanceId, false, record.id);
    this.onAppChanged?.(instanceId, record.id);
    void this.reconcileSessionWidgets(instanceId, record.id);
    return record;
  }

  async update(instanceId: string, appId: string, input: ThMiniAppUpdateInput) {
    return this.usingApp(appId, () => this.withPackages(instanceId, () => this.replaceProject(instanceId, appId, input)));
  }

  private async replaceProject(instanceId: string, appId: string, input: ThMiniAppUpdateInput) {
    const parsed = ThMiniAppUpdateInputSchema.parse(input);
    const instance = this.requireInstance(instanceId);
    const current = await this.repository.get(instanceId, appId);
    if (!current) throw serviceError("TH_MINI_APP_NOT_FOUND", "TH Mini App was not found.", 404);
    if (current.status === "archived") throw serviceError("TH_MINI_APP_ARCHIVED", "Archived TH Mini Apps cannot be updated.", 409);
    if (current.revision !== parsed.expectedRevision) {
      throw serviceError("TH_MINI_APP_REVISION_CONFLICT", "TH Mini App changed since the expected revision.", 409, {
        expectedRevision: parsed.expectedRevision,
        currentRevision: current.revision,
      });
    }
    const { appRevision, manifest, projectDigest } = await this.prepare(instance, current.revision + 1, parsed.projectPath);
    const record = await this.repository.commitRevision(instanceId, appId, parsed.expectedRevision, {
      projectDigest,
      manifestDigest: appRevision.manifestDigest,
      name: manifest.name,
      ...(manifest.description ? { description: manifest.description } : {}),
      frontend: appRevision.frontend,
      ...(appRevision.backend ? { backend: appRevision.backend } : {}),
      metadata: revisionMetadataFromManifest(manifest),
    });
    void this.publishChanged(instanceId, record.id, record.stateRevision);
    this.onAppChanged?.(instanceId, record.id);
    void this.reconcileSessionWidgets(instanceId, record.id);
    return record;
  }

  async installFromStore(instanceId: string, rawCommand: ThMiniAppStoreInstallCommand) {
    return this.withPackages(instanceId, () => this.installPackage(instanceId, rawCommand));
  }

  private async installPackage(instanceId: string, rawCommand: ThMiniAppStoreInstallCommand) {
    const command = ThMiniAppStoreInstallCommandSchema.parse(rawCommand);
    const instance = this.requireInstance(instanceId);
    const requestFingerprint = thMiniAppStoreRequestFingerprint(command);
    const preconditionInput = {
      requestId: command.requestId,
      requestFingerprint,
      miniAppId: command.entry.miniAppId,
      version: command.entry.version,
      packageDigest: command.entry.package.digest,
      ...(command.expectedRevision === undefined ? {} : { expectedRevision: command.expectedRevision }),
      overwriteLocalChanges: command.overwriteLocalChanges,
    };
    const decision = await this.repository.storeInstallOperation(instanceId, preconditionInput);
    if (decision.operation === "replay") return decision.replay;
    if (decision.operation === "noop") {
      return this.repository.storeInstallNoop(instanceId, preconditionInput);
    }

    const download = await this.downloadStorePackage(command.entry);
    try {
      const ingest = await this.ingestStorePackage(instance, download.archivePath, command.entry.package.digest, download.sizeBytes);
      if (ingest.manifest.miniAppId !== command.entry.miniAppId || ingest.manifest.version !== command.entry.version) {
        throw serviceError(
          "TH_MINI_APP_STORE_MANIFEST_MISMATCH",
          "The ingested package manifest does not match the resolved catalog entry identity.",
          502,
          {
            expectedMiniAppId: command.entry.miniAppId,
            expectedVersion: command.entry.version,
            manifestMiniAppId: ingest.manifest.miniAppId,
            manifestVersion: ingest.manifest.version,
          },
        );
      }
      const description = command.entry.description?.trim() || ingest.manifest.description?.trim();
      const result = await this.repository.commitStoreInstall(instanceId, {
        ...preconditionInput,
        manifestDigest: ingest.manifestDigest,
        projectDigest: ingest.projectDigest,
        name: command.entry.name,
        ...(description ? { description } : {}),
        frontend: ingest.frontend,
        ...(ingest.backend ? { backend: ingest.backend } : {}),
        metadata: revisionMetadataFromManifest(ingest.manifest),
      });
      if (result.changed) {
        void this.publishChanged(instanceId, result.record.id, result.record.stateRevision);
        this.onAppChanged?.(instanceId, result.record.id);
        void this.reconcileSessionWidgets(instanceId, result.record.id);
      }
      return result;
    } finally {
      download.cleanup();
    }
  }

  async setAgentStory(instanceId: string, appId: string, expectedStateRevision: number, storyId: string | null) {
    const record = await this.repository.setStory(instanceId, appId, expectedStateRevision, storyId);
    void this.publishChanged(instanceId, record.id, record.stateRevision);
    this.onAppChanged?.(instanceId, record.id);
    return record;
  }

  async settings(instanceId: string) {
    this.state.requireInstance(instanceId);
    return this.repository.settings(instanceId);
  }

  async updateSettings(instanceId: string, input: ThMiniAppSettingsUpdateInput) {
    this.state.requireInstance(instanceId);
    const settings = await this.repository.updateSettings(instanceId, ThMiniAppSettingsUpdateInputSchema.parse(input));
    await this.reconcileRetention(instanceId);
    void this.publishSnapshotChanged(instanceId);
    return settings;
  }

  private async managedProject(instanceId: string, appId: string, expectedRevision: number, workspace?: string) {
    const projectDigest = await this.repository.projectDigest(instanceId, appId, expectedRevision);
    return this.instanceRequest(this.requireInstance(instanceId), "/api/internal/node-agent/th-mini-apps/project", {
      method: "POST", body: { projectDigest, workspace },
    });
  }

  async checkout(instanceId: string, appId: string, expectedRevision: number, workspace: string) {
    return this.usingApp(appId, () => this.managedProject(instanceId, appId, expectedRevision, requireRuntimePath(workspace, "workspace")));
  }

  async lifecycle(instanceId: string, appId: string, input: ThMiniAppLifecycleInput) {
    return this.usingApp(appId, async () => {
      if (input.action !== "unsave") {
        const result = await this.managedProject(instanceId, appId, input.expectedRevision);
        if (!result || typeof result !== "object" || !("verified" in result) || result.verified !== true) {
          throw serviceError("TH_MINI_APP_PROJECT_MISSING", "Managed project could not be verified.", 409);
        }
      }
      const record = await this.repository.lifecycle(instanceId, appId, input);
      await this.publishChanged(instanceId, record.id, record.stateRevision);
      if (record.retention === "temporary") await this.reconcileRetention(instanceId);
      return record;
    });
  }

  async archive(instanceId: string, appId: string) {
    const record = await this.repository.archive(instanceId, appId);
    void this.publishChanged(instanceId, record.id, record.stateRevision);
    this.onAppChanged?.(instanceId, record.id);
    void this.reconcileSessionWidgets(instanceId, record.id);
    return record;
  }

  async restore(instanceId: string, appId: string) {
    const record = await this.repository.restore(instanceId, appId);
    void this.publishChanged(instanceId, record.id, record.stateRevision);
    this.onAppChanged?.(instanceId, record.id);
    void this.reconcileSessionWidgets(instanceId, record.id);
    return record;
  }

  async remove(instanceId: string, appId: string) {
    const record = await this.repository.delete(instanceId, appId);
    void this.publishChanged(instanceId, record.id, record.stateRevision + 1);
    this.onAppChanged?.(instanceId, record.id);
    void this.reconcileSessionWidgets(instanceId, record.id);
    void this.collectGarbage(instanceId).catch(() => undefined);
    return record;
  }

  async collectGarbage(instanceId: string) {
    return this.withPackages(instanceId, async () => {
      this.retryGc.delete(instanceId);
      try {
        const deletedAppIds = await this.repository.pendingCleanup(instanceId);
        const result = await this.collectPackages(instanceId, deletedAppIds);
        if (deletedAppIds.length) await this.repository.acknowledgeCleanup(instanceId, deletedAppIds);
        if (result.skippedRecent || deletedAppIds.length === 1000) this.retryGc.add(instanceId);
        return result;
      } catch (error) {
        this.retryGc.add(instanceId);
        throw error;
      }
    });
  }

  private async collectPackages(instanceId: string, deletedAppIds: string[]) {
    const instance = this.requireInstance(instanceId);
    const live = await this.repository.liveArtifactDigests(instanceId);
    return ThMiniAppPackageGcResultSchema.parse(await this.instanceRequest(
      instance,
      "/api/internal/node-agent/th-mini-apps/gc",
      {
        method: "POST",
        body: ThMiniAppPackageGcInputSchema.parse({
          deletedAppIds,
          liveManifestDigests: live.manifestDigests,
          liveProjectDigests: live.projectDigests,
          liveFrontendDigests: live.frontendDigests,
          liveBackendDigests: live.backendDigests,
        }),
      },
    ));
  }

  async collectGarbageAll() {
    const instances = this.state.listInstances();
    await Promise.allSettled(instances.map((instance) => this.collectGarbage(instance.id)));
  }

  async detachStory(storyId: string) {
    const records = await this.repository.detachStory(storyId);
    for (const record of records) void this.publishChanged(record.instanceId, record.id, record.stateRevision);
    return records;
  }

  async publishCurrentState(instanceId: string, appId: string, stateRevision: number) {
    await this.publishChanged(instanceId, appId, stateRevision);
  }

  async reconcileRetention(instanceId?: string, clear = false, protectedId?: string) {
    this.pruneBridgeSessions();
    const busy = this.debuggingApps?.() ?? new Set<string>();
    for (const session of this.bridgeSessions.values()) busy.add(session.appId);
    const removed = await this.repository.reconcileRetention(undefined, {
      instanceId, clear,
      busy: (appId) => appId === protectedId || this.activeOperations.has(appId) || busy.has(appId),
    });
    for (const record of removed) {
      await this.publishChanged(record.instanceId, record.id, record.stateRevision + 1);
      this.onAppChanged?.(record.instanceId, record.id);
      await this.reconcileSessionWidgets(record.instanceId, record.id);
    }
    const cleanup = new Set(removed.map((record) => record.instanceId));
    if (!instanceId && this.retryGc.size) {
      for (const instance of this.state.listInstances()) {
        if (this.retryGc.has(instance.id)) cleanup.add(instance.id);
      }
      this.retryGc.clear();
    }
    for (const id of cleanup) {
      void this.collectGarbage(id).catch(() => undefined);
    }
    return removed;
  }

  async frontendDelivery(instanceId: string, appId: string): Promise<ThMiniAppFrontendDelivery> {
    const instance = this.requireInstance(instanceId);
    const record = await this.repository.get(instanceId, appId);
    if (!record) throw serviceError("TH_MINI_APP_NOT_FOUND", "TH Mini App was not found.", 404);
    if (record.status !== "active") throw serviceError("TH_MINI_APP_ARCHIVED", "Archived TH Mini Apps cannot be opened.", 409);
    const delivery = await this.instanceRequest(
      instance,
      `/api/internal/node-agent/th-mini-apps/manifests/${encodeURIComponent(record.manifestDigest)}/frontends/${encodeURIComponent(record.frontend.digest)}`,
    );
    const parsed = ThMiniAppFrontendDeliverySchema.parse(delivery);
    if (
      parsed.ref.digest !== record.frontend.digest
      || parsed.ref.sizeBytes !== record.frontend.sizeBytes
      || parsed.ref.fileCount !== record.frontend.fileCount
    ) {
      throw serviceError("TH_MINI_APP_FRONTEND_MISMATCH", "The instance returned a different frontend package than the App revision requires.", 502);
    }
    return parsed;
  }

  async frontendFile(instanceId: string, appId: string, filePath: string, expected: ThMiniAppFrontendFileExpectation) {
    const instance = this.requireInstance(instanceId);
    const record = await this.repository.get(instanceId, appId);
    if (!record) throw serviceError("TH_MINI_APP_NOT_FOUND", "TH Mini App was not found.", 404);
    if (record.status !== "active") throw serviceError("TH_MINI_APP_ARCHIVED", "Archived TH Mini Apps cannot be opened.", 409);
    this.assertFrontendFileExpectation(record, expected);
    const base = await this.resolveInstanceWeb(instance);
    const url = `${base}/api/internal/node-agent/th-mini-apps/manifests/${encodeURIComponent(record.manifestDigest)}/frontends/${encodeURIComponent(expected.digest)}/files/${filePath.split("/").map(encodeURIComponent).join("/")}`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: { authorization: `Bearer ${instance.registrationToken}` },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw serviceError("TH_MINI_APP_INSTANCE_UNAVAILABLE", "The controlled instance could not deliver the frontend package.", 503, {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
    if (!response.ok) {
      const payload = await response.json().catch(() => ({})) as { error?: { code?: string; message?: string } };
      throw serviceError(
        payload.error?.code || "TH_MINI_APP_FRONTEND_UNAVAILABLE",
        payload.error?.message || `The controlled instance returned HTTP ${response.status}.`,
        response.status,
      );
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const digest = `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}`;
    const current = await this.repository.get(instanceId, appId);
    if (!current) throw serviceError("TH_MINI_APP_NOT_FOUND", "TH Mini App was not found.", 404);
    this.assertFrontendFileExpectation(current, expected);
    const delivery = ThMiniAppFrontendDeliverySchema.parse(await this.instanceRequest(
      instance,
      `/api/internal/node-agent/th-mini-apps/manifests/${encodeURIComponent(current.manifestDigest)}/frontends/${encodeURIComponent(expected.digest)}`,
    ));
    if (
      delivery.ref.digest !== current.frontend.digest
      || delivery.ref.sizeBytes !== current.frontend.sizeBytes
      || delivery.ref.fileCount !== current.frontend.fileCount
    ) {
      throw serviceError("TH_MINI_APP_FRONTEND_MISMATCH", "The instance returned a different frontend package than the App revision requires.", 502);
    }
    const file = delivery.files.find((entry) => entry.path === filePath);
    if (!file || file.digest !== digest || file.sizeBytes !== bytes.length) {
      throw serviceError("TH_MINI_APP_FRONTEND_MISMATCH", "The delivered frontend file does not match the verified package index.", 502);
    }
    return {
      bytes,
      contentType: response.headers.get("content-type") || "application/octet-stream",
      digest,
    };
  }

  private assertFrontendFileExpectation(
    record: { revision: number; frontend: { digest: string } },
    expected: ThMiniAppFrontendFileExpectation,
  ) {
    if (record.revision === expected.revision && record.frontend.digest === expected.digest) return;
    throw serviceError("TH_MINI_APP_REVISION_CONFLICT", "TH Mini App changed since the frontend package was requested.", 409, {
      expectedRevision: expected.revision,
      currentRevision: record.revision,
      expectedFrontendDigest: expected.digest,
      currentFrontendDigest: record.frontend.digest,
    });
  }

  async createBridgeSession(instanceId: string, appId: string, input: ThMiniAppBridgeStartRequest): Promise<ThMiniAppBridgeSessionCreated> {
    const instance = this.requireInstance(instanceId);
    const record = await this.repository.get(instanceId, appId);
    if (!record) throw serviceError("TH_MINI_APP_NOT_FOUND", "TH Mini App was not found.", 404);
    if (record.status !== "active") throw serviceError("TH_MINI_APP_ARCHIVED", "Archived TH Mini Apps cannot be opened.", 409);
    if (record.revision !== input.expectedRevision) {
      throw serviceError("TH_MINI_APP_REVISION_CONFLICT", "TH Mini App changed since the expected revision.", 409, {
        expectedRevision: input.expectedRevision,
        currentRevision: record.revision,
      });
    }
    if (record.frontend.digest !== input.frontendDigest) {
      throw serviceError("TH_MINI_APP_PACKAGE_MISMATCH", "The requested frontend package does not match the App revision.", 409);
    }
    const binding = ThMiniAppBridgeBindingSchema.parse({
      sessionId: input.sessionId,
      actorRef: input.actorRef,
      appId: record.id,
      viewId: input.viewId,
      revision: record.revision,
      manifestDigest: record.manifestDigest,
      frontendDigest: record.frontend.digest,
      ...(record.backend ? { backendDigest: record.backend.digest } : {}),
      ...(record.storyId ? { storyId: record.storyId } : {}),
    });
    const session = ThMiniAppBridgeSessionSchema.parse(await this.instanceRequest(
      instance,
      `/api/internal/node-agent/th-mini-apps/${encodeURIComponent(record.id)}/bridge/sessions`,
      { method: "POST", body: binding },
    ));
    this.bridgeSessions.set(session.id, {
      instanceId,
      appId: record.id,
      binding,
      capabilities: session.bridge,
      expiresAtMs: Date.parse(session.expiresAt),
    });
    return ThMiniAppBridgeSessionCreatedSchema.parse({ session, binding });
  }

  async invokeBridge(instanceId: string, appId: string, binding: ThMiniAppBridgeBinding, input: ThMiniAppBridgeInvokeInput): Promise<ThMiniAppBridgeInvokeResult> {
    const authoritative = await this.authoritativeBridgeBinding(instanceId, appId, binding);
    return ThMiniAppBridgeInvokeResultSchema.parse(await this.instanceRequest(
      this.requireInstance(instanceId),
      this.bridgeRoute(appId, binding.sessionId, "backend/invoke"),
      { method: "POST", body: { binding: authoritative, input } },
    ));
  }

  async invokeBridgeDebug(instanceId: string, appId: string, binding: ThMiniAppBridgeBinding, input: ThMiniAppBridgeInvokeInput): Promise<ThMiniAppBridgeDebugInvokeResult> {
    const authoritative = await this.authoritativeBridgeBinding(instanceId, appId, binding);
    return parseThMiniAppBridgeDebugInvokeResult(await this.instanceRequest(
      this.requireInstance(instanceId),
      this.bridgeRoute(appId, binding.sessionId, "backend/debug-invoke"),
      { method: "POST", body: { binding: authoritative, input } },
    ));
  }

  async cancelBridge(instanceId: string, appId: string, binding: ThMiniAppBridgeBinding, input: ThMiniAppBridgeCancelInput): Promise<ThMiniAppBridgeCancelResult> {
    const authoritative = await this.authoritativeBridgeBinding(instanceId, appId, binding);
    return ThMiniAppBridgeCancelResultSchema.parse(await this.instanceRequest(
      this.requireInstance(instanceId),
      this.bridgeRoute(appId, binding.sessionId, "backend/cancel"),
      { method: "POST", body: { binding: authoritative, input } },
    ));
  }

  async catalogBridge(instanceId: string, appId: string, binding: ThMiniAppBridgeBinding): Promise<ThMiniAppBridgeCatalogResult> {
    const authoritative = await this.authoritativeBridgeBinding(instanceId, appId, binding);
    return ThMiniAppBridgeCatalogResultSchema.parse(await this.instanceRequest(
      this.requireInstance(instanceId),
      this.bridgeRoute(appId, binding.sessionId, "backend/catalog"),
      { method: "POST", body: { binding: authoritative } },
    ));
  }

  async closeBridgeSession(instanceId: string, appId: string, binding: ThMiniAppBridgeBinding) {
    const parsed = ThMiniAppBridgeBindingSchema.parse(binding);
    if (parsed.appId !== appId) {
      throw serviceError("TH_MINI_APP_BRIDGE_SESSION_MISMATCH", "Bridge session identity does not match the requested App.", 404);
    }
    const result = ThMiniAppBridgeCloseResultSchema.parse(await this.instanceRequest(
      this.requireInstance(instanceId),
      this.bridgeRoute(appId, binding.sessionId, ""),
      { method: "DELETE", body: { binding: parsed } },
    ));
    this.bridgeSessions.delete(binding.sessionId);
    return result;
  }

  assertBridgeSessionBinding(input: {
    instanceId: string;
    appId: string;
    sessionId: string;
    viewId: string;
    revision: number;
    frontendDigest: string;
    actorRef: string;
  }): { binding: ThMiniAppBridgeBinding; capabilities: ThMiniAppBridgeCapabilities } {
    this.pruneBridgeSessions();
    const stored = this.bridgeSessions.get(input.sessionId);
    if (!stored || stored.instanceId !== input.instanceId || stored.appId !== input.appId) {
      throw serviceError("TH_MINI_APP_BRIDGE_SESSION_NOT_FOUND", "The debug Bridge session was not found.", 404);
    }
    if (
      stored.binding.actorRef !== input.actorRef
      || stored.binding.viewId !== input.viewId
      || stored.binding.revision !== input.revision
      || stored.binding.frontendDigest !== input.frontendDigest
    ) {
      throw serviceError("TH_MINI_APP_DEBUG_BINDING_MISMATCH", "The debug Bridge session does not match the requested App view.", 409);
    }
    return { binding: stored.binding, capabilities: stored.capabilities };
  }

  revokeBridgeSessionsForApp(instanceId: string, appId: string) {
    for (const [sessionId, stored] of this.bridgeSessions) {
      if (stored.instanceId === instanceId && stored.appId === appId) this.bridgeSessions.delete(sessionId);
    }
  }

  async acquireOpening(instanceId: string, appId: string, input: Parameters<ThMiniAppRepository["acquireOpening"]>[2]) {
    const lease = await this.repository.acquireOpening(instanceId, appId, input);
    void this.publishChanged(instanceId, appId, lease.app.stateRevision);
    return lease;
  }

  async renewOpening(instanceId: string, appId: string, leaseId: string) {
    return this.repository.renewOpening(instanceId, appId, leaseId);
  }

  async releaseOpening(instanceId: string, appId: string, leaseId: string) {
    return this.repository.releaseOpening(instanceId, appId, leaseId);
  }

  private requireInstance(instanceId: string) {
    return this.state.requireInstance(instanceId);
  }

  private requireAiSession(instanceId: string, sessionId: string) {
    const instance = this.requireInstance(instanceId);
    const sessions = this.aiSessionProjection?.aiSessionSnapshot(instanceId)?.sessions ?? instance.aiSessions.sessions;
    const session = sessions.find((candidate) => candidate.id === sessionId);
    if (!session) throw serviceError("AI_SESSION_NOT_FOUND", "AI Session was not found in the authoritative instance snapshot.", 404);
    return session;
  }

  private publishSessionWidgetChange(
    instanceId: string,
    sessionId: string,
    snapshot: ThMiniAppSessionWidgetSnapshot,
    reason: "present" | "replaced" | "cleared" | "revision-changed" | "app-unavailable",
  ) {
    this.publish({
      type: "th-mini-app.session-widget.changed",
      instanceId,
      sessionId,
      revision: snapshot.revision,
      reason,
      widget: snapshot.widget,
    });
  }

  private async reconcileSessionWidgets(instanceId: string, appId: string) {
    const changes = await this.repository.reconcileSessionWidgetsForApp(instanceId, appId);
    for (const change of changes) {
      this.failPendingAgentInvocations(
        instanceId,
        change.snapshot.sessionId,
        "The session Widget revision became unavailable before the frontend tool completed.",
      );
      this.publishSessionWidgetChange(instanceId, change.snapshot.sessionId, change.snapshot, change.reason);
    }
  }

  private failPendingAgentInvocations(instanceId: string, sessionId: string, message: string) {
    for (const [invocationId, entry] of this.pendingAgentInvocations) {
      if (entry.request.instanceId !== instanceId || entry.request.sessionId !== sessionId) continue;
      this.pendingAgentInvocations.delete(invocationId);
      clearTimeout(entry.timer);
      entry.resolve(agentToolErrorResult("AGENT_SURFACE_LOST", message, {
        appId: entry.request.appId,
        appRevision: entry.request.appRevision,
        tool: entry.request.tool,
      }));
    }
  }

  private async invokeBackendAgentTool(
    instanceId: string,
    sessionId: string,
    record: NonNullable<Awaited<ReturnType<ThMiniAppRepository["get"]>>>,
    descriptor: ThMiniAppAgentToolDescriptor,
    args: Record<string, unknown>,
    mode: ThMiniAppAgentToolMode,
    signal?: AbortSignal,
  ): Promise<ThMiniAppToolCallResult> {
    const instance = this.requireInstance(instanceId);
    const body = ThMiniAppInstanceAgentInvokeInputSchema.parse({
      appId: record.id,
      appRevision: record.revision,
      manifestDigest: record.manifestDigest,
      frontendDigest: record.frontend.digest,
      ...(record.backend ? { backendDigest: record.backend.digest } : {}),
      tool: descriptor.name,
      mode,
      arguments: args,
      requestId: crypto.randomUUID(),
      timeoutMs: descriptor.timeoutMs,
    });
    const cancelOnAbort = () => {
      void this.cancelBackendAgentTool(instance, body.requestId);
    };
    signal?.addEventListener("abort", cancelOnAbort, { once: true });
    try {
      return ThMiniAppInstanceAgentInvokeResultSchema.parse(await this.instanceRequest(
        instance,
        "/api/internal/node-agent/th-mini-apps/agent/invoke",
        {
          method: "POST",
          body: {
            ...body,
            sessionId,
            ...(record.storyId ? { storyId: record.storyId } : {}),
          },
          ...(signal ? { signal } : {}),
        },
      ));
    } catch (error) {
      if (signal?.aborted) {
        return agentToolErrorResult("AGENT_TOOL_CANCELLED", "The TH Mini App backend tool call was cancelled.", {
          appId: record.id, appRevision: record.revision, tool: descriptor.name,
        });
      }
      const code = typeof (error as { code?: unknown })?.code === "string" ? String((error as { code: string }).code) : "";
      if (code === "AGENT_TOOL_TIMEOUT") {
        return agentToolErrorResult("AGENT_TOOL_TIMEOUT", "The TH Mini App backend tool timed out.", {
          appId: record.id, appRevision: record.revision, tool: descriptor.name, retryable: true,
        });
      }
      return agentToolErrorResult("AGENT_TOOL_EXECUTION_FAILED", error instanceof Error ? error.message : "The TH Mini App backend tool failed.", {
        appId: record.id, appRevision: record.revision, tool: descriptor.name,
      });
    } finally {
      signal?.removeEventListener("abort", cancelOnAbort);
    }
  }

  private async cancelBackendAgentTool(instance: ControlledInstance, requestId: string) {
    try {
      await this.instanceRequest(instance, "/api/internal/node-agent/th-mini-apps/agent/cancel", {
        method: "POST",
        body: ThMiniAppInstanceAgentCancelInputSchema.parse({ requestId }),
      }).then((result) => ThMiniAppInstanceAgentCancelResultSchema.parse(result));
    } catch {
      // The controlled instance may already have finished or disappeared; the caller is already gone.
    }
  }

  private async relayFrontendAgentTool(
    instanceId: string,
    sessionId: string,
    record: NonNullable<Awaited<ReturnType<ThMiniAppRepository["get"]>>>,
    descriptor: ThMiniAppAgentToolDescriptor,
    args: Record<string, unknown>,
    mode: ThMiniAppAgentToolMode,
    signal?: AbortSignal,
  ): Promise<ThMiniAppToolCallResult> {
    const invocationId = `agent_invocation_${crypto.randomUUID()}`;
    const timeoutMs = Math.min(Math.max(descriptor.timeoutMs, 1_000), 60_000);
    const expiresAt = new Date(Date.now() + timeoutMs).toISOString();
    const request = ThMiniAppAgentInvocationRequestEventSchema.parse({
      type: "th-mini-app.agent-invocation.requested",
      invocationId,
      instanceId,
      sessionId,
      appId: record.id,
      appRevision: record.revision,
      tool: descriptor.name,
      mode,
      arguments: args,
      expiresAt,
    });
    if (signal?.aborted) {
      return agentToolErrorResult("AGENT_TOOL_CANCELLED", "The TH Mini App frontend tool call was cancelled.", {
        appId: record.id, appRevision: record.revision, tool: descriptor.name,
      });
    }
    const result = await new Promise<ThMiniAppToolCallResult>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let settled = false;
      let onAbort: (() => void) | undefined;
      const settle = (value: ThMiniAppToolCallResult) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (onAbort) signal?.removeEventListener("abort", onAbort);
        resolve(value);
      };
      onAbort = () => {
        this.pendingAgentInvocations.delete(invocationId);
        this.publish(ThMiniAppAgentInvocationCancelledEventSchema.parse({
          type: "th-mini-app.agent-invocation.cancelled",
          invocationId,
          instanceId,
          sessionId,
          appId: record.id,
          appRevision: record.revision,
          tool: descriptor.name,
        }));
        settle(agentToolErrorResult("AGENT_TOOL_CANCELLED", "The TH Mini App frontend tool call was cancelled.", {
          appId: record.id, appRevision: record.revision, tool: descriptor.name,
        }));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => {
        this.pendingAgentInvocations.delete(invocationId);
        settle(agentToolErrorResult(
          "AGENT_SURFACE_UNAVAILABLE",
          "No mounted Control Plane Widget claimed the TH Mini App frontend tool call. Open the AI Session and keep the Widget visible.",
          { appId: record.id, appRevision: record.revision, tool: descriptor.name, retryable: true },
        ));
      }, timeoutMs);
      this.pendingAgentInvocations.set(invocationId, { request, descriptor, resolve: settle, timer });
      this.publish(request);
    });
    return result;
  }

  private async authoritativeBridgeBinding(instanceId: string, appId: string, binding: ThMiniAppBridgeBinding) {
    const record = await this.repository.get(instanceId, appId);
    if (!record) throw serviceError("TH_MINI_APP_NOT_FOUND", "TH Mini App was not found.", 404);
    if (record.status !== "active") throw serviceError("TH_MINI_APP_ARCHIVED", "Archived TH Mini Apps cannot be opened.", 409);
    const parsed = ThMiniAppBridgeBindingSchema.parse(binding);
    if (parsed.appId !== record.id || parsed.revision !== record.revision || parsed.manifestDigest !== record.manifestDigest
      || parsed.frontendDigest !== record.frontend.digest
      || (parsed.backendDigest !== undefined && parsed.backendDigest !== record.backend?.digest) || parsed.storyId !== record.storyId) {
      throw serviceError("TH_MINI_APP_BRIDGE_BINDING_STALE", "The Bridge session no longer matches the authoritative App revision.", 409);
    }
    const { backendDigest: _backendDigest, ...authoritative } = parsed;
    return ThMiniAppBridgeBindingSchema.parse({
      ...authoritative,
      ...(record.backend ? { backendDigest: record.backend.digest } : {}),
    });
  }

  private bridgeRoute(appId: string, sessionId: string, suffix: string) {
    const base = `/api/internal/node-agent/th-mini-apps/${encodeURIComponent(appId)}/bridge/sessions/${encodeURIComponent(sessionId)}`;
    return suffix ? `${base}/${suffix}` : base;
  }

  private async prepare(instance: ControlledInstance, revision: number, rawProjectPath: string) {
    const projectPath = requireRuntimePath(rawProjectPath, "projectPath");
    const prepared = await this.instanceRequest(instance, "/api/internal/node-agent/th-mini-apps/prepare", {
      method: "POST",
      body: {
        revision,
        projectPath,
      },
    });
    return ThMiniAppPreparedRevisionSchema.parse(prepared);
  }

  private async ingestStorePackage(
    instance: ControlledInstance,
    archivePath: string,
    expectedDigest: string,
    expectedSizeBytes: number,
  ): Promise<ThMiniAppStoreIngestResult> {
    if (!instance.registrationToken) throw serviceError("TH_MINI_APP_INSTANCE_UNAVAILABLE", "The controlled instance has no registration token.", 503);
    const base = await this.resolveInstanceWeb(instance);
    const body = fs.createReadStream(archivePath);
    let response: Response;
    try {
      response = await this.fetchImpl(`${base}${TH_MINI_APP_STORE_INGEST_PATH}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${instance.registrationToken}`,
          "content-type": TH_MINI_APP_STORE_ARCHIVE_CONTENT_TYPE,
          "content-length": String(expectedSizeBytes),
          [TH_MINI_APP_STORE_DIGEST_HEADER]: expectedDigest,
          [TH_MINI_APP_STORE_SIZE_HEADER]: String(expectedSizeBytes),
        },
        body: body as unknown as BodyInit,
        duplex: "half",
        signal: AbortSignal.timeout(TH_MINI_APP_STORE_UPLOAD_TIMEOUT_MS),
      } as RequestInit & { duplex: "half" });
    } catch (error) {
      body.destroy();
      throw serviceError("TH_MINI_APP_INSTANCE_UNAVAILABLE", "The controlled instance is unavailable while ingesting the package.", 503, {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
    body.destroy();
    const payload = await response.json().catch(() => ({})) as { data?: unknown; error?: { code?: string; message?: string; path?: string } };
    if (!response.ok) {
      throw serviceError(
        payload.error?.code || "TH_MINI_APP_INSTANCE_REQUEST_FAILED",
        payload.error?.message || `The controlled instance returned HTTP ${response.status}.`,
        response.status,
        payload.error?.path ? { path: payload.error.path } : undefined,
      );
    }
    try {
      return ThMiniAppStoreIngestResultSchema.parse(payload.data);
    } catch (error) {
      throw serviceError("TH_MINI_APP_STORE_MANIFEST_MISMATCH", "The controlled instance returned an invalid package ingest result.", 502, {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async instanceRequest(
    instance: ControlledInstance,
    route: string,
    options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
  ) {
    if (!instance.registrationToken) throw serviceError("TH_MINI_APP_INSTANCE_UNAVAILABLE", "The controlled instance has no registration token.", 503);
    const base = await this.resolveInstanceWeb(instance);
    let response: Response;
    try {
      response = await this.fetchImpl(`${base}${route}`, {
        method: options.method || "GET",
        headers: {
          authorization: `Bearer ${instance.registrationToken}`,
          ...(options.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        signal: options.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(60_000)])
          : AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw serviceError("TH_MINI_APP_INSTANCE_UNAVAILABLE", "The controlled instance is unavailable.", 503, {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
    const payload = await response.json().catch(() => ({})) as { data?: unknown; error?: { code?: string; message?: string; path?: string } };
    if (!response.ok) {
      throw serviceError(
        payload.error?.code || "TH_MINI_APP_INSTANCE_REQUEST_FAILED",
        payload.error?.message || `The controlled instance returned HTTP ${response.status}.`,
        response.status,
        payload.error?.path ? { path: payload.error.path } : undefined,
      );
    }
    return payload.data;
  }

  private async publishSnapshotChanged(instanceId: string) {
    const snapshot = await this.repository.snapshot(instanceId);
    this.publish({ type: "th-mini-app.snapshot-changed", instanceId, revision: snapshot.revision });
  }

  private async publishChanged(instanceId: string, appId: string, stateRevision: number) {
    const event = await this.repository.eventForStateRevision(instanceId, appId, stateRevision);
    if (event) this.publish({ type: "th-mini-app.changed", event: projectThMiniAppEvent(event) });
  }

  private pruneBridgeSessions() {
    const now = Date.now();
    for (const [sessionId, stored] of this.bridgeSessions) {
      if (stored.expiresAtMs <= now) this.bridgeSessions.delete(sessionId);
    }
  }
}
