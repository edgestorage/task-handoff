import { z } from "zod";
import {
  AgentSubscriptionCatalogDiffQuerySchema,
  AgentSubscriptionCatalogDiffSchema,
  AgentSubscriptionCatalogPageSchema,
  AgentSubscriptionCatalogQuerySchema,
  AgentSubscriptionEventFrameSchema,
  AgentSubscriptionEventPayloadSchema,
  AgentSubscriptionLoginCancelResultSchema,
  AgentSubscriptionLoginStartInputSchema,
  AgentSubscriptionLoginStartResultSchema,
  AgentSubscriptionLogoutResultSchema,
  AgentSubscriptionReloadInputSchema,
  AgentSubscriptionReloadResultSchema,
  AgentSubscriptionSnapshotSchema,
  AgentSubscriptionUsageSnapshotSchema,
  agentSubscriptionEventRevisionDisposition,
  type AgentSubscriptionCatalogDiff,
  type AgentSubscriptionCatalogDiffQuery,
  type AgentSubscriptionCatalogModel,
  type AgentSubscriptionCatalogPage,
  type AgentSubscriptionCatalogQuery,
  type AgentSubscriptionEventFrame,
  type AgentSubscriptionEventPayload,
  type AgentSubscriptionLoginCancelResult,
  type AgentSubscriptionLoginStartInput,
  type AgentSubscriptionLoginStartResult,
  type AgentSubscriptionLogoutResult,
  type AgentSubscriptionReloadInput,
  type AgentSubscriptionReloadResult,
  type AgentSubscriptionSnapshot,
  type AgentSubscriptionUsageSnapshot,
  type AgentSubscriptionUsageWindow,
} from "@task-handoff/protocol/agent-subscription";
import type { ControlPlaneClientTransport } from "./transport.ts";
import { jsonRequest } from "./json-request.ts";

const DataSchema = <T extends z.ZodType>(schema: T) => z.object({ data: schema }).passthrough();

function subscriptionBase(instanceId: string, agent: string) {
  return `/api/controlled-instances/${encodeURIComponent(instanceId)}/agent-subscriptions/${encodeURIComponent(agent)}`;
}

export function createControlPlaneAgentSubscriptionsApi(transport: ControlPlaneClientTransport) {
  const requestData = async <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => (
    await transport.request(path, DataSchema(schema), init)
  ).data;
  return {
    snapshot(instanceId: string, agent: string, signal?: AbortSignal) {
      return requestData(subscriptionBase(instanceId, agent), AgentSubscriptionSnapshotSchema, { signal });
    },
    models(instanceId: string, agent: string, query: AgentSubscriptionCatalogQuery = {}, signal?: AbortSignal) {
      const parsed = AgentSubscriptionCatalogQuerySchema.parse(query);
      const search = new URLSearchParams();
      if (parsed.cursor) search.set("cursor", parsed.cursor);
      if (parsed.streamId) search.set("streamId", parsed.streamId);
      if (parsed.modelsRevision !== undefined) search.set("modelsRevision", String(parsed.modelsRevision));
      const suffix = search.size ? `?${search.toString()}` : "";
      return requestData(`${subscriptionBase(instanceId, agent)}/models${suffix}`, AgentSubscriptionCatalogPageSchema, { signal });
    },
    modelsDiff(instanceId: string, agent: string, query: AgentSubscriptionCatalogDiffQuery, signal?: AbortSignal) {
      const parsed = AgentSubscriptionCatalogDiffQuerySchema.parse(query);
      const search = new URLSearchParams();
      if (parsed.streamId) search.set("streamId", parsed.streamId);
      search.set("fromRevision", String(parsed.fromRevision));
      return requestData(`${subscriptionBase(instanceId, agent)}/models/diff?${search.toString()}`, AgentSubscriptionCatalogDiffSchema, { signal });
    },
    usage(instanceId: string, agent: string, signal?: AbortSignal) {
      return requestData(`${subscriptionBase(instanceId, agent)}/usage`, AgentSubscriptionUsageSnapshotSchema, { signal });
    },
    login(instanceId: string, agent: string, input: AgentSubscriptionLoginStartInput = { confirmReauthorize: false }, signal?: AbortSignal) {
      return requestData(
        `${subscriptionBase(instanceId, agent)}/login`,
        AgentSubscriptionLoginStartResultSchema,
        jsonRequest("POST", AgentSubscriptionLoginStartInputSchema.parse(input), signal),
      );
    },
    cancelLogin(instanceId: string, agent: string, signal?: AbortSignal) {
      return requestData(`${subscriptionBase(instanceId, agent)}/login/cancel`, AgentSubscriptionLoginCancelResultSchema, jsonRequest("POST", undefined, signal));
    },
    logout(instanceId: string, agent: string, signal?: AbortSignal) {
      return requestData(`${subscriptionBase(instanceId, agent)}/logout`, AgentSubscriptionLogoutResultSchema, jsonRequest("POST", undefined, signal));
    },
    reload(instanceId: string, agent: string, input: AgentSubscriptionReloadInput = { confirmReload: false }, signal?: AbortSignal) {
      return requestData(
        `${subscriptionBase(instanceId, agent)}/reload`,
        AgentSubscriptionReloadResultSchema,
        jsonRequest("POST", AgentSubscriptionReloadInputSchema.parse(input), signal),
      );
    },
  };
}

export type ControlPlaneAgentSubscriptionsApi = ReturnType<typeof createControlPlaneAgentSubscriptionsApi>;

export function consumeAgentSubscriptionEvent(input: unknown): {
  instanceId: string;
  agent: string;
  payload: AgentSubscriptionEventPayload;
} | undefined {
  const parsed = AgentSubscriptionEventFrameSchema.safeParse(input);
  if (!parsed.success) return undefined;
  return {
    instanceId: parsed.data.scope.instanceId,
    agent: parsed.data.scope.agent,
    payload: parsed.data.payload,
  };
}

export type AgentSubscriptionScope = { instanceId: string; agent: string };

export function codexMenuLimits(windows: readonly AgentSubscriptionUsageWindow[] = []) {
  const codex = windows.filter((entry) => entry.id?.startsWith("codex:"));
  const limits = codex.length ? codex : windows.filter((entry) => !entry.id?.includes(":"));
  return limits.flatMap(({ usedPercent, windowDurationMinutes }) => {
    if (usedPercent == null) return [];
    const remaining = Math.round(100 - Math.min(100, Math.max(0, usedPercent)));
    return [{ minutes: windowDurationMinutes, remaining }];
  }).slice(0, 2);
}

export type AgentSubscriptionClientState = {
  scope: AgentSubscriptionScope;
  snapshot?: AgentSubscriptionSnapshot;
  models?: AgentSubscriptionCatalogModel[];
  modelsRevision?: number;
  usage?: AgentSubscriptionUsageSnapshot;
  usageRevision?: number;
};

export type AgentSubscriptionEventApplyResult = {
  disposition: "ignored" | "stale" | "gap" | "applied";
  snapshot?: AgentSubscriptionSnapshot;
};

type ScopeRecord = {
  generation: number;
  snapshot?: AgentSubscriptionSnapshot;
  models?: Map<string, AgentSubscriptionCatalogModel>;
  modelsRevision?: number;
  usage?: AgentSubscriptionUsageSnapshot;
  usageRevision?: number;
  tail: Promise<void>;
};

type PreviousCatalogState = {
  snapshot?: AgentSubscriptionSnapshot;
  modelsLoaded: boolean;
  modelsRevision?: number;
  usageLoaded: boolean;
  usageRevision?: number;
};

function scopeKey(scope: AgentSubscriptionScope) {
  return `${scope.instanceId}\u0000${scope.agent}`;
}

function statusFromEvent(previous: AgentSubscriptionSnapshot, payload: AgentSubscriptionEventPayload): AgentSubscriptionSnapshot {
  return AgentSubscriptionSnapshotSchema.parse({
    ...previous,
    account: payload.state === "authenticated" ? previous.account : undefined,
    revision: payload.revision,
    state: payload.state,
    loginPending: payload.loginPending,
    reloadRequired: payload.reloadRequired,
    modelsRevision: payload.modelsRevision ?? previous.modelsRevision,
    usageRevision: payload.usageRevision ?? previous.usageRevision,
    updatedAt: payload.updatedAt,
  });
}

function applyCatalogDiff(current: Map<string, AgentSubscriptionCatalogModel>, diff: AgentSubscriptionCatalogDiff) {
  for (const key of diff.removed) current.delete(key);
  for (const model of diff.upserted) current.set(model.modelUpstreamName, model);
  return current;
}

/**
 * Shared revision-aware view for Web and mobile consumers. It never polls:
 * callers restore on connect/reconnect, then pass only WS subscription events.
 */
export class AgentSubscriptionSharedStore {
  private readonly scopes = new Map<string, ScopeRecord>();
  private readonly api: Pick<
    ControlPlaneAgentSubscriptionsApi,
    "snapshot" | "models" | "modelsDiff" | "usage"
  >;
  private readonly onChange?: (scope: AgentSubscriptionScope) => void;

  constructor(
    api: Pick<
      ControlPlaneAgentSubscriptionsApi,
      "snapshot" | "models" | "modelsDiff" | "usage"
    >,
    onChange?: (scope: AgentSubscriptionScope) => void,
  ) {
    this.api = api;
    this.onChange = onChange;
  }

  state(scope: AgentSubscriptionScope): AgentSubscriptionClientState {
    const record = this.scopes.get(scopeKey(scope));
    return {
      scope: { ...scope },
      ...(record?.snapshot ? { snapshot: record.snapshot } : {}),
      ...(record?.models ? { models: [...record.models.values()] } : {}),
      ...(record?.modelsRevision === undefined ? {} : { modelsRevision: record.modelsRevision }),
      ...(record?.usage ? { usage: record.usage } : {}),
      ...(record?.usageRevision === undefined ? {} : { usageRevision: record.usageRevision }),
    };
  }

  restore(scope: AgentSubscriptionScope): Promise<AgentSubscriptionSnapshot> {
    const record = this.record(scope);
    const generation = this.bumpGeneration(record);
    const previous = this.capturePrevious(record);
    return this.enqueue(record, () => this.restoreFromAuthority(scope, record, generation, previous));
  }

  refreshModels(scope: AgentSubscriptionScope, options: { ifMissing?: boolean } = {}): Promise<AgentSubscriptionCatalogModel[]> {
    return this.ready(scope).then(() => {
      const record = this.record(scope);
      const generation = record.generation;
      return this.enqueue(record, async () => {
        const snapshot = record.snapshot;
        if (generation !== record.generation || snapshot?.state !== "authenticated" || snapshot.loginPending || snapshot.reloadRequired) return [];
        if (options.ifMissing && record.models) return [...record.models.values()];
        const models = await this.loadFullCatalog(scope, snapshot, generation);
        this.notify(scope);
        return models ? [...models.values()] : [];
      });
    });
  }

  refreshUsage(scope: AgentSubscriptionScope, options: { ifMissing?: boolean } = {}): Promise<AgentSubscriptionUsageSnapshot> {
    return this.ready(scope).then(() => {
      const record = this.record(scope);
      const generation = record.generation;
      return this.enqueue(record, async () => {
        const snapshot = record.snapshot;
        if (generation !== record.generation || snapshot?.state !== "authenticated" || snapshot.loginPending || snapshot.reloadRequired) {
          return { streamId: "", usageRevision: 0, windows: [], updatedAt: new Date().toISOString() };
        }
        if (options.ifMissing && record.usage) return record.usage;
        const usage = await this.api.usage(scope.instanceId, scope.agent);
        if (record.generation !== generation) return record.usage ?? usage;
        record.usage = usage;
        record.usageRevision = usage.usageRevision;
        this.notify(scope);
        return usage;
      });
    });
  }

  applyEvent(expected: AgentSubscriptionScope, input: unknown): Promise<AgentSubscriptionEventApplyResult> {
    const event = consumeAgentSubscriptionEvent(input);
    if (!event || event.instanceId !== expected.instanceId || event.agent !== expected.agent) {
      return Promise.resolve({ disposition: "ignored" });
    }
    const payload = AgentSubscriptionEventPayloadSchema.parse(event.payload);
    const record = this.record(expected);
    return this.enqueue(record, async () => {
      if (!record.snapshot) {
        const generation = record.generation;
        const restored = await this.restoreFromAuthority(expected, record, generation, this.capturePrevious(record));
        if (!record.snapshot) return { disposition: "gap", snapshot: restored };
      }
      const previous = record.snapshot!;
      const disposition = agentSubscriptionEventRevisionDisposition(previous, payload);
      if (disposition === "stale") return { disposition: "stale", snapshot: previous };
      if (disposition === "gap") {
        const generation = this.bumpGeneration(record);
        const before = this.capturePrevious(record);
        const snapshot = await this.restoreFromAuthority(expected, record, generation, before);
        return { disposition: "gap", snapshot };
      }
      const generation = record.generation;
      const next = statusFromEvent(previous, payload);
      record.snapshot = next;
      if (next.state !== "authenticated" || next.loginPending || next.reloadRequired) {
        this.clearAccountData(record);
        this.notify(expected);
        return { disposition: "applied", snapshot: next };
      }
      const oldModelsRevision = previous.modelsRevision ?? 0;
      const nextModelsRevision = payload.modelsRevision ?? oldModelsRevision;
      const oldUsageRevision = previous.usageRevision ?? 0;
      const nextUsageRevision = payload.usageRevision ?? oldUsageRevision;
      if (record.models && nextModelsRevision !== oldModelsRevision) {
        await this.reconcileModelsForRevision(expected, record, generation, next, oldModelsRevision, nextModelsRevision);
      }
      if (record.generation !== generation) return { disposition: "applied", snapshot: record.snapshot };
      if (record.modelsRevision !== undefined && nextModelsRevision !== record.modelsRevision) {
        record.modelsRevision = nextModelsRevision;
      }
      if (record.usage && nextUsageRevision > record.usage.usageRevision) {
        const usage = await this.api.usage(expected.instanceId, expected.agent);
        if (record.generation !== generation) return { disposition: "applied", snapshot: record.snapshot };
        record.usage = usage;
        record.usageRevision = usage.usageRevision;
      }
      if (previous.state !== "authenticated" || previous.loginPending || previous.reloadRequired) {
        await this.refreshSnapshotForAccount(expected, record, generation);
      }
      if (record.generation !== generation) return { disposition: "applied", snapshot: record.snapshot };
      this.notify(expected);
      return { disposition: "applied", snapshot: record.snapshot };
    });
  }

  private async ready(scope: AgentSubscriptionScope) {
    const record = this.record(scope);
    if (!record.snapshot) await this.restore(scope);
  }

  private async refreshSnapshotForAccount(scope: AgentSubscriptionScope, record: ScopeRecord, generation: number) {
    const previous = this.capturePrevious(record);
    const snapshot = await this.api.snapshot(scope.instanceId, scope.agent);
    if (record.generation !== generation) return;
    record.snapshot = snapshot;
    if (previous.modelsLoaded && previous.modelsRevision !== undefined) {
      await this.reconcileModelsForRevision(
        scope,
        record,
        generation,
        snapshot,
        previous.modelsRevision,
        snapshot.modelsRevision ?? previous.modelsRevision,
      );
    }
    if (previous.usageLoaded && previous.usageRevision !== undefined && previous.usageRevision !== snapshot.usageRevision) {
      const usage = await this.api.usage(scope.instanceId, scope.agent);
      if (record.generation === generation) {
        record.usage = usage;
        record.usageRevision = usage.usageRevision;
      }
    }
  }

  private async restoreFromAuthority(
    scope: AgentSubscriptionScope,
    record: ScopeRecord,
    generation: number,
    previous: PreviousCatalogState,
  ): Promise<AgentSubscriptionSnapshot> {
    const snapshot = await this.api.snapshot(scope.instanceId, scope.agent);
    if (record.generation !== generation) return record.snapshot ?? snapshot;
    const streamChanged = previous.snapshot?.streamId !== snapshot.streamId;
    record.snapshot = snapshot;
    if (snapshot.state !== "authenticated" || snapshot.loginPending || snapshot.reloadRequired) {
      this.clearAccountData(record);
      this.notify(scope);
      return snapshot;
    }
    if (streamChanged) this.clearAccountData(record);
    if (previous.modelsLoaded && previous.modelsRevision !== undefined) {
      if (streamChanged) {
        await this.loadFullCatalog(scope, snapshot, generation);
      } else if (previous.modelsRevision !== snapshot.modelsRevision) {
        await this.reconcileModelsForRevision(
          scope,
          record,
          generation,
          snapshot,
          previous.modelsRevision,
          snapshot.modelsRevision ?? previous.modelsRevision,
        );
      }
    }
    if (previous.usageLoaded && previous.usageRevision !== undefined) {
      if (streamChanged || previous.usageRevision !== snapshot.usageRevision) {
        const usage = await this.api.usage(scope.instanceId, scope.agent);
        if (record.generation === generation) {
          record.usage = usage;
          record.usageRevision = usage.usageRevision;
        }
      }
    }
    if (record.generation === generation) this.notify(scope);
    return record.snapshot ?? snapshot;
  }

  private async reconcileModelsForRevision(
    scope: AgentSubscriptionScope,
    record: ScopeRecord,
    generation: number,
    snapshot: AgentSubscriptionSnapshot,
    fromRevision: number,
    toRevision: number,
  ) {
    if (toRevision <= fromRevision) return;
    try {
      const diff = await this.api.modelsDiff(scope.instanceId, scope.agent, {
        streamId: snapshot.streamId,
        fromRevision,
      });
      if (record.generation !== generation || record.snapshot?.streamId !== snapshot.streamId) return;
      if (!record.models) record.models = new Map();
      applyCatalogDiff(record.models, diff);
      record.modelsRevision = diff.modelsRevision;
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
      if (code !== "AGENT_SUBSCRIPTION_CATALOG_RESET_REQUIRED" && code !== "AGENT_SUBSCRIPTION_CATALOG_STALE") throw error;
      if (record.generation !== generation) return;
      await this.loadFullCatalog(scope, snapshot, generation);
    }
  }

  private async loadFullCatalog(
    scope: AgentSubscriptionScope,
    snapshot: AgentSubscriptionSnapshot,
    generation: number,
  ): Promise<Map<string, AgentSubscriptionCatalogModel> | undefined> {
    const models = new Map<string, AgentSubscriptionCatalogModel>();
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    let revision = snapshot.modelsRevision ?? 0;
    for (let pageNumber = 0; pageNumber < 100; pageNumber += 1) {
      const page = await this.api.models(scope.instanceId, scope.agent, {
        streamId: snapshot.streamId,
        modelsRevision: revision,
        ...(cursor ? { cursor } : {}),
      });
      if (this.record(scope).generation !== generation) return undefined;
      for (const model of page.models) models.set(model.modelUpstreamName, model);
      revision = page.modelsRevision;
      if (!page.nextCursor) {
        const record = this.record(scope);
        if (record.generation !== generation) return undefined;
        record.models = models;
        record.modelsRevision = revision;
        return models;
      }
      if (seenCursors.has(page.nextCursor)) {
        throw Object.assign(new Error("The official model catalog repeated a page cursor."), {
          code: "AGENT_SUBSCRIPTION_CATALOG_INVALID",
          statusCode: 502,
        });
      }
      seenCursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
    throw Object.assign(new Error("The official model catalog exceeded the supported page count."), {
      code: "AGENT_SUBSCRIPTION_CATALOG_INVALID",
      statusCode: 502,
    });
  }

  private clearAccountData(record: ScopeRecord) {
    record.models = undefined;
    record.modelsRevision = undefined;
    record.usage = undefined;
    record.usageRevision = undefined;
  }

  private record(scope: AgentSubscriptionScope) {
    const key = scopeKey(scope);
    let record = this.scopes.get(key);
    if (!record) {
      record = { generation: 0, tail: Promise.resolve() };
      this.scopes.set(key, record);
    }
    return record;
  }

  private bumpGeneration(record: ScopeRecord) {
    record.generation += 1;
    return record.generation;
  }

  private capturePrevious(record: ScopeRecord): PreviousCatalogState {
    return {
      ...(record.snapshot ? { snapshot: record.snapshot } : {}),
      modelsLoaded: Boolean(record.models),
      ...(record.modelsRevision === undefined ? {} : { modelsRevision: record.modelsRevision }),
      usageLoaded: Boolean(record.usage),
      ...(record.usageRevision === undefined ? {} : { usageRevision: record.usageRevision }),
    };
  }

  private notify(scope: AgentSubscriptionScope) {
    this.onChange?.({ ...scope });
  }

  private enqueue<T>(record: ScopeRecord, operation: () => Promise<T>): Promise<T> {
    const run = record.tail.catch(() => undefined).then(operation);
    record.tail = run.then(() => undefined, () => undefined);
    return run;
  }
}
