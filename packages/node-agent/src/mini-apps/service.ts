import crypto from "node:crypto";
import path from "node:path";
import {
  MiniAppAppRevisionSchema,
  MiniAppBridgeAiSessionCreateResultSchema,
  MiniAppBridgeAiSessionListResultSchema,
  MiniAppBridgeAiSessionReadResultSchema,
  MiniAppBridgeAiSessionTurnReadResultSchema,
  MiniAppBridgeBindingSchema,
  MiniAppBridgeCloseResultSchema,
  MiniAppBridgeFileReadResultSchema,
  MiniAppBridgeScriptExecuteInputSchema,
  MiniAppBridgeScriptRunInputSchema,
  MiniAppScriptRunSchema,
  MiniAppBridgeSessionSchema,
  MiniAppCreateInputSchema,
  MiniAppFrontendDeliverySchema,
  MiniAppPackageGcInputSchema,
  MiniAppPackageGcResultSchema,
  MiniAppSettingsUpdateInputSchema,
  MiniAppUpdateInputSchema,
  type MiniAppCreateInput,
  type MiniAppCreateInput as MiniAppCreateWireInput,
  type MiniAppBridgeAiSessionCreateInput,
  type MiniAppBridgeAiSessionListInput,
  type MiniAppBridgeAiSessionReadInput,
  type MiniAppBridgeAiSessionTurnReadInput,
  type MiniAppBridgeBinding,
  type MiniAppBridgeFileReadInput,
  type MiniAppBridgeScriptExecuteInput,
  type MiniAppBridgeScriptRunInput,
  type MiniAppBridgeSession,
  type MiniAppScriptRun,
  type MiniAppFrontendDelivery,
  type MiniAppFrontendFileExpectation,
  type MiniAppSettingsUpdateInput,
  type MiniAppUpdateInput,
} from "@task-handoff/protocol/mini-app-internal";
import type { ControlledInstance } from "@task-handoff/protocol/control-plane";
import type { NodeAgentState } from "../state.ts";
import type { MiniAppRepository } from "./store.ts";

type MiniAppServiceOptions = {
  state: NodeAgentState;
  repository: MiniAppRepository;
  fetchImpl: typeof fetch;
  resolveInstanceWeb: (instance: ControlledInstance) => Promise<string>;
  publish: (event: unknown) => void;
};

type MiniAppBridgeStartRequest = {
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
    throw serviceError("MINI_APP_SOURCE_PATH_INVALID", `${field} must be an absolute controlled-instance runtime path.`, 400);
  }
  return value;
}

export class MiniAppService {
  private readonly state: NodeAgentState;
  private readonly repository: MiniAppRepository;
  private readonly fetchImpl: typeof fetch;
  private readonly resolveInstanceWeb: (instance: ControlledInstance) => Promise<string>;
  private readonly publish: MiniAppServiceOptions["publish"];

  constructor(options: MiniAppServiceOptions) {
    this.state = options.state;
    this.repository = options.repository;
    this.fetchImpl = options.fetchImpl;
    this.resolveInstanceWeb = options.resolveInstanceWeb;
    this.publish = options.publish;
  }

  snapshot(instanceId: string) {
    this.state.requireInstance(instanceId);
    return this.repository.snapshot(instanceId);
  }

  eventsAfter(instanceId: string, afterRevision: number, limit?: number) {
    this.state.requireInstance(instanceId);
    return this.repository.eventsAfter(instanceId, afterRevision, limit);
  }

  async listAgentApps(instanceId: string, storyId?: string) {
    this.state.requireInstance(instanceId);
    const apps = await this.repository.list(instanceId);
    return apps.filter((app) => storyId ? app.storyId === storyId : app.storyId === undefined);
  }

  async get(instanceId: string, appId: string) {
    this.state.requireInstance(instanceId);
    return this.repository.get(instanceId, appId);
  }

  async create(instanceId: string, input: MiniAppCreateWireInput) {
    const parsed = MiniAppCreateInputSchema.parse(input);
    const instance = this.requireInstance(instanceId);
    const appRevision = await this.prepare(instance, 1, parsed);
    const record = await this.repository.create({
      instanceId,
      ...(parsed.storyId ? { storyId: parsed.storyId } : {}),
      name: parsed.name,
      ...(parsed.description ? { description: parsed.description } : {}),
      frontend: appRevision.frontend,
      ...(appRevision.instance ? { instance: appRevision.instance } : {}),
    });
    void this.publishChanged(instanceId, record.id, record.stateRevision);
    return record;
  }

  async update(instanceId: string, appId: string, input: MiniAppUpdateInput) {
    const parsed = MiniAppUpdateInputSchema.parse(input);
    if (!parsed.frontendPath && parsed.instancePath === undefined) {
      throw serviceError("MINI_APP_UPDATE_EMPTY", "At least one package source must be provided.", 400);
    }
    const instance = this.requireInstance(instanceId);
    const current = await this.repository.get(instanceId, appId);
    if (!current) throw serviceError("MINI_APP_NOT_FOUND", "Mini app was not found.", 404);
    if (current.status === "archived") throw serviceError("MINI_APP_ARCHIVED", "Archived mini apps cannot be updated.", 409);
    if (current.revision !== parsed.expectedRevision) {
      throw serviceError("MINI_APP_REVISION_CONFLICT", "Mini app changed since the expected revision.", 409, {
        expectedRevision: parsed.expectedRevision,
        currentRevision: current.revision,
      });
    }
    const prepared = await this.prepare(instance, current.revision + 1, {
      ...(parsed.frontendPath ? { frontendPath: parsed.frontendPath } : { frontendDigest: current.frontend.digest }),
      ...(parsed.instancePath === null
        ? { instanceDigest: null }
        : parsed.instancePath
          ? { instancePath: parsed.instancePath }
          : current.instance
            ? { instanceDigest: current.instance.digest }
            : {}),
    });
    const record = await this.repository.commitRevision(instanceId, appId, parsed.expectedRevision, {
      ...(parsed.frontendPath ? { frontend: prepared.frontend } : {}),
      ...(parsed.instancePath === null
        ? { instance: null }
        : parsed.instancePath
          ? { instance: prepared.instance! }
          : {}),
    });
    void this.publishChanged(instanceId, record.id, record.stateRevision);
    return record;
  }

  async settings(instanceId: string) {
    this.state.requireInstance(instanceId);
    return this.repository.settings(instanceId);
  }

  async updateSettings(instanceId: string, input: MiniAppSettingsUpdateInput) {
    this.state.requireInstance(instanceId);
    const settings = await this.repository.updateSettings(instanceId, MiniAppSettingsUpdateInputSchema.parse(input));
    void this.publishSnapshotChanged(instanceId);
    return settings;
  }

  async archive(instanceId: string, appId: string) {
    const record = await this.repository.archive(instanceId, appId);
    void this.publishChanged(instanceId, record.id, record.stateRevision);
    return record;
  }

  async restore(instanceId: string, appId: string) {
    const record = await this.repository.restore(instanceId, appId);
    void this.publishChanged(instanceId, record.id, record.stateRevision);
    return record;
  }

  async remove(instanceId: string, appId: string) {
    const record = await this.repository.delete(instanceId, appId);
    void this.publishChanged(instanceId, record.id, record.stateRevision + 1);
    void this.collectGarbage(instanceId).catch(() => undefined);
    return record;
  }

  async collectGarbage(instanceId: string) {
    const instance = this.requireInstance(instanceId);
    const live = await this.repository.liveArtifactDigests(instanceId);
    return MiniAppPackageGcResultSchema.parse(await this.instanceRequest(
      instance,
      "/api/internal/node-agent/mini-apps/gc",
      {
        method: "POST",
        body: MiniAppPackageGcInputSchema.parse({
          liveFrontendDigests: live.frontendDigests,
          liveInstanceDigests: live.instanceDigests,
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

  async reconcileRetention() {
    const archived = await this.repository.reconcileRetention();
    for (const record of archived) void this.publishChanged(record.instanceId, record.id, record.stateRevision);
    return archived;
  }

  async frontendDelivery(instanceId: string, appId: string): Promise<MiniAppFrontendDelivery> {
    const instance = this.requireInstance(instanceId);
    const record = await this.repository.get(instanceId, appId);
    if (!record) throw serviceError("MINI_APP_NOT_FOUND", "Mini app was not found.", 404);
    if (record.status !== "active") throw serviceError("MINI_APP_ARCHIVED", "Archived mini apps cannot be opened.", 409);
    const delivery = await this.instanceRequest(instance, `/api/internal/node-agent/mini-apps/frontends/${encodeURIComponent(record.frontend.digest)}`);
    const parsed = MiniAppFrontendDeliverySchema.parse(delivery);
    if (
      parsed.ref.digest !== record.frontend.digest
      || parsed.ref.manifestDigest !== record.frontend.manifestDigest
      || parsed.ref.sizeBytes !== record.frontend.sizeBytes
      || parsed.ref.fileCount !== record.frontend.fileCount
    ) {
      throw serviceError("MINI_APP_FRONTEND_MISMATCH", "The instance returned a different frontend package than the App revision requires.", 502);
    }
    return parsed;
  }

  async frontendFile(instanceId: string, appId: string, filePath: string, expected: MiniAppFrontendFileExpectation) {
    const instance = this.requireInstance(instanceId);
    const record = await this.repository.get(instanceId, appId);
    if (!record) throw serviceError("MINI_APP_NOT_FOUND", "Mini app was not found.", 404);
    if (record.status !== "active") throw serviceError("MINI_APP_ARCHIVED", "Archived mini apps cannot be opened.", 409);
    this.assertFrontendFileExpectation(record, expected);
    const base = await this.resolveInstanceWeb(instance);
    const url = `${base}/api/internal/node-agent/mini-apps/frontends/${encodeURIComponent(expected.digest)}/files/${filePath.split("/").map(encodeURIComponent).join("/")}`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: { authorization: `Bearer ${instance.registrationToken}` },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw serviceError("MINI_APP_INSTANCE_UNAVAILABLE", "The controlled instance could not deliver the frontend package.", 503, {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
    if (!response.ok) {
      const payload = await response.json().catch(() => ({})) as { error?: { code?: string; message?: string } };
      throw serviceError(
        payload.error?.code || "MINI_APP_FRONTEND_UNAVAILABLE",
        payload.error?.message || `The controlled instance returned HTTP ${response.status}.`,
        response.status,
      );
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const digest = `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}`;
    const current = await this.repository.get(instanceId, appId);
    if (!current) throw serviceError("MINI_APP_NOT_FOUND", "Mini app was not found.", 404);
    this.assertFrontendFileExpectation(current, expected);
    const delivery = MiniAppFrontendDeliverySchema.parse(await this.instanceRequest(
      instance,
      `/api/internal/node-agent/mini-apps/frontends/${encodeURIComponent(expected.digest)}`,
    ));
    if (
      delivery.ref.digest !== current.frontend.digest
      || delivery.ref.manifestDigest !== current.frontend.manifestDigest
      || delivery.ref.sizeBytes !== current.frontend.sizeBytes
      || delivery.ref.fileCount !== current.frontend.fileCount
    ) {
      throw serviceError("MINI_APP_FRONTEND_MISMATCH", "The instance returned a different frontend package than the App revision requires.", 502);
    }
    const file = delivery.files.find((entry) => entry.path === filePath);
    if (!file || file.digest !== digest || file.sizeBytes !== bytes.length) {
      throw serviceError("MINI_APP_FRONTEND_MISMATCH", "The delivered frontend file does not match the verified package index.", 502);
    }
    return {
      bytes,
      contentType: response.headers.get("content-type") || "application/octet-stream",
      digest,
    };
  }

  private assertFrontendFileExpectation(
    record: { revision: number; frontend: { digest: string } },
    expected: MiniAppFrontendFileExpectation,
  ) {
    if (record.revision === expected.revision && record.frontend.digest === expected.digest) return;
    throw serviceError("MINI_APP_REVISION_CONFLICT", "Mini app changed since the frontend package was requested.", 409, {
      expectedRevision: expected.revision,
      currentRevision: record.revision,
      expectedFrontendDigest: expected.digest,
      currentFrontendDigest: record.frontend.digest,
    });
  }

  async createBridgeSession(instanceId: string, appId: string, input: MiniAppBridgeStartRequest): Promise<MiniAppBridgeSession> {
    const instance = this.requireInstance(instanceId);
    const record = await this.repository.get(instanceId, appId);
    if (!record) throw serviceError("MINI_APP_NOT_FOUND", "Mini app was not found.", 404);
    if (record.status !== "active") throw serviceError("MINI_APP_ARCHIVED", "Archived mini apps cannot be opened.", 409);
    if (record.revision !== input.expectedRevision) {
      throw serviceError("MINI_APP_REVISION_CONFLICT", "Mini app changed since the expected revision.", 409, {
        expectedRevision: input.expectedRevision,
        currentRevision: record.revision,
      });
    }
    if (record.frontend.digest !== input.frontendDigest) {
      throw serviceError("MINI_APP_PACKAGE_MISMATCH", "The requested frontend package does not match the App revision.", 409);
    }
    const binding = MiniAppBridgeBindingSchema.parse({
      sessionId: input.sessionId,
      actorRef: input.actorRef,
      appId: record.id,
      viewId: input.viewId,
      revision: record.revision,
      frontendDigest: record.frontend.digest,
      ...(record.instance ? { instanceDigest: record.instance.digest } : {}),
      ...(record.storyId ? { storyId: record.storyId } : {}),
    });
    return MiniAppBridgeSessionSchema.parse(await this.instanceRequest(
      instance,
      `/api/internal/node-agent/mini-apps/${encodeURIComponent(record.id)}/bridge/sessions`,
      { method: "POST", body: binding },
    ));
  }

  async readBridgeFile(instanceId: string, appId: string, binding: MiniAppBridgeBinding, input: MiniAppBridgeFileReadInput) {
    const authoritative = await this.authoritativeBridgeBinding(instanceId, appId, binding);
    return MiniAppBridgeFileReadResultSchema.parse(await this.instanceRequest(
      this.requireInstance(instanceId),
      this.bridgeRoute(appId, binding.sessionId, "files/read"),
      { method: "POST", body: { binding: authoritative, input } },
    ));
  }

  async listBridgeAiSessions(instanceId: string, appId: string, binding: MiniAppBridgeBinding, input: MiniAppBridgeAiSessionListInput) {
    const authoritative = await this.authoritativeBridgeBinding(instanceId, appId, binding);
    return MiniAppBridgeAiSessionListResultSchema.parse(await this.instanceRequest(
      this.requireInstance(instanceId),
      this.bridgeRoute(appId, binding.sessionId, "ai-sessions/list"),
      { method: "POST", body: { binding: authoritative, input } },
    ));
  }

  async readBridgeAiSession(instanceId: string, appId: string, binding: MiniAppBridgeBinding, input: MiniAppBridgeAiSessionReadInput) {
    const authoritative = await this.authoritativeBridgeBinding(instanceId, appId, binding);
    return MiniAppBridgeAiSessionReadResultSchema.parse(await this.instanceRequest(
      this.requireInstance(instanceId),
      this.bridgeRoute(appId, binding.sessionId, "ai-sessions/read"),
      { method: "POST", body: { binding: authoritative, input } },
    ));
  }

  async readBridgeAiSessionTurn(instanceId: string, appId: string, binding: MiniAppBridgeBinding, input: MiniAppBridgeAiSessionTurnReadInput) {
    const authoritative = await this.authoritativeBridgeBinding(instanceId, appId, binding);
    return MiniAppBridgeAiSessionTurnReadResultSchema.parse(await this.instanceRequest(
      this.requireInstance(instanceId),
      this.bridgeRoute(appId, binding.sessionId, "ai-sessions/turns/read"),
      { method: "POST", body: { binding: authoritative, input } },
    ));
  }

  async createBridgeAiSession(instanceId: string, appId: string, binding: MiniAppBridgeBinding, input: MiniAppBridgeAiSessionCreateInput) {
    const authoritative = await this.authoritativeBridgeBinding(instanceId, appId, binding);
    return MiniAppBridgeAiSessionCreateResultSchema.parse(await this.instanceRequest(
      this.requireInstance(instanceId),
      this.bridgeRoute(appId, binding.sessionId, "ai-sessions/create"),
      { method: "POST", body: { binding: authoritative, input } },
    ));
  }

  async executeBridgeScript(instanceId: string, appId: string, binding: MiniAppBridgeBinding, input: MiniAppBridgeScriptExecuteInput): Promise<MiniAppScriptRun> {
    const authoritative = await this.authoritativeBridgeBinding(instanceId, appId, binding);
    const parsedInput = MiniAppBridgeScriptExecuteInputSchema.parse(input);
    return MiniAppScriptRunSchema.parse(await this.instanceRequest(
      this.requireInstance(instanceId),
      this.bridgeRoute(appId, binding.sessionId, "scripts/execute"),
      { method: "POST", body: { binding: authoritative, input: parsedInput } },
    ));
  }

  async readBridgeScriptRun(instanceId: string, appId: string, binding: MiniAppBridgeBinding, input: MiniAppBridgeScriptRunInput): Promise<MiniAppScriptRun> {
    const authoritative = await this.authoritativeBridgeBinding(instanceId, appId, binding);
    const parsedInput = MiniAppBridgeScriptRunInputSchema.parse(input);
    return MiniAppScriptRunSchema.parse(await this.instanceRequest(
      this.requireInstance(instanceId),
      this.bridgeRoute(appId, binding.sessionId, "scripts/runs/read"),
      { method: "POST", body: { binding: authoritative, input: parsedInput } },
    ));
  }

  async cancelBridgeScriptRun(instanceId: string, appId: string, binding: MiniAppBridgeBinding, input: MiniAppBridgeScriptRunInput): Promise<MiniAppScriptRun> {
    const authoritative = await this.authoritativeBridgeBinding(instanceId, appId, binding);
    const parsedInput = MiniAppBridgeScriptRunInputSchema.parse(input);
    return MiniAppScriptRunSchema.parse(await this.instanceRequest(
      this.requireInstance(instanceId),
      this.bridgeRoute(appId, binding.sessionId, "scripts/runs/cancel"),
      { method: "POST", body: { binding: authoritative, input: parsedInput } },
    ));
  }

  async closeBridgeSession(instanceId: string, appId: string, binding: MiniAppBridgeBinding) {
    const parsed = MiniAppBridgeBindingSchema.parse(binding);
    if (parsed.appId !== appId) {
      throw serviceError("MINI_APP_BRIDGE_SESSION_MISMATCH", "Bridge session identity does not match the requested App.", 404);
    }
    return MiniAppBridgeCloseResultSchema.parse(await this.instanceRequest(
      this.requireInstance(instanceId),
      this.bridgeRoute(appId, binding.sessionId, ""),
      { method: "DELETE", body: { binding: parsed } },
    ));
  }

  async acquireOpening(instanceId: string, appId: string, input: Parameters<MiniAppRepository["acquireOpening"]>[2]) {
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

  private async authoritativeBridgeBinding(instanceId: string, appId: string, binding: MiniAppBridgeBinding) {
    const record = await this.repository.get(instanceId, appId);
    if (!record) throw serviceError("MINI_APP_NOT_FOUND", "Mini app was not found.", 404);
    if (record.status !== "active") throw serviceError("MINI_APP_ARCHIVED", "Archived mini apps cannot be opened.", 409);
    const parsed = MiniAppBridgeBindingSchema.parse(binding);
    if (parsed.appId !== record.id || parsed.revision !== record.revision || parsed.frontendDigest !== record.frontend.digest
      || parsed.instanceDigest !== record.instance?.digest || parsed.storyId !== record.storyId) {
      throw serviceError("MINI_APP_BRIDGE_BINDING_STALE", "The Bridge session no longer matches the authoritative App revision.", 409);
    }
    return parsed;
  }

  private bridgeRoute(appId: string, sessionId: string, suffix: string) {
    const base = `/api/internal/node-agent/mini-apps/${encodeURIComponent(appId)}/bridge/sessions/${encodeURIComponent(sessionId)}`;
    return suffix ? `${base}/${suffix}` : base;
  }

  private async prepare(instance: ControlledInstance, revision: number, source: {
    frontendPath?: string;
    frontendDigest?: string;
    instancePath?: string;
    instanceDigest?: string | null;
  }) {
    const frontendPath = source.frontendPath
      ? requireRuntimePath(source.frontendPath, "frontendPath")
      : undefined;
    const instancePath = source.instancePath
      ? requireRuntimePath(source.instancePath, "instancePath")
      : undefined;
    if (!frontendPath && !source.frontendDigest) {
      throw serviceError("MINI_APP_UPDATE_EMPTY", "At least one package source must be provided.", 400);
    }
    const prepared = await this.instanceRequest(instance, "/api/internal/node-agent/mini-apps/prepare", {
      method: "POST",
      body: {
        revision,
        ...(frontendPath ? { frontendPath } : { frontendDigest: source.frontendDigest }),
        ...(instancePath ? { instancePath } : {}),
        ...(source.instanceDigest !== undefined ? { instanceDigest: source.instanceDigest } : {}),
      },
    });
    return MiniAppAppRevisionSchema.parse(prepared);
  }

  private async instanceRequest(instance: ControlledInstance, route: string, options: { method?: string; body?: unknown } = {}) {
    if (!instance.registrationToken) throw serviceError("MINI_APP_INSTANCE_UNAVAILABLE", "The controlled instance has no registration token.", 503);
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
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw serviceError("MINI_APP_INSTANCE_UNAVAILABLE", "The controlled instance is unavailable.", 503, {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
    const payload = await response.json().catch(() => ({})) as { data?: unknown; error?: { code?: string; message?: string; path?: string } };
    if (!response.ok) {
      throw serviceError(
        payload.error?.code || "MINI_APP_INSTANCE_REQUEST_FAILED",
        payload.error?.message || `The controlled instance returned HTTP ${response.status}.`,
        response.status,
        payload.error?.path ? { path: payload.error.path } : undefined,
      );
    }
    return payload.data;
  }

  private async publishSnapshotChanged(instanceId: string) {
    const snapshot = await this.repository.snapshot(instanceId);
    this.publish({ type: "mini-app.snapshot-changed", instanceId, revision: snapshot.revision });
  }

  private async publishChanged(instanceId: string, appId: string, stateRevision: number) {
    const event = await this.repository.eventForStateRevision(instanceId, appId, stateRevision);
    if (event) this.publish({ type: "mini-app.changed", event });
  }
}
