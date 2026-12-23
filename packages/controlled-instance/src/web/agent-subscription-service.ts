import crypto from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  AgentSubscriptionAdapter,
  AgentSubscriptionStatus,
  AgentSubscriptionUsage,
} from "@task-handoff/ai-session-runtime";
import {
  AgentSubscriptionCatalogDiffQuerySchema,
  AgentSubscriptionCatalogDiffSchema,
  AgentSubscriptionCatalogPageSchema,
  AgentSubscriptionEventPayloadSchema,
  AgentSubscriptionLoginExchangeSchema,
  AgentSubscriptionSnapshotSchema,
  AgentSubscriptionUsageSnapshotSchema,
  type AgentSubscriptionCatalogDiff,
  type AgentSubscriptionCatalogDiffQuery,
  type AgentSubscriptionCatalogModel,
  type AgentSubscriptionCatalogPage,
  type AgentSubscriptionCatalogQuery,
  type AgentSubscriptionEventPayload,
  type AgentSubscriptionLoginExchange,
  type AgentSubscriptionLoginStartInput,
  type AgentSubscriptionLogoutResult,
  type AgentSubscriptionReloadInput,
  type AgentSubscriptionReloadResult,
  type AgentSubscriptionSnapshot,
  type AgentSubscriptionUsageSnapshot,
} from "@task-handoff/protocol/agent-subscription";

export type AgentSubscriptionRegistry = {
  subscription(agent: string): AgentSubscriptionAdapter | undefined;
};

export type AgentSubscriptionServiceOptions = {
  instanceId: string;
  registry: AgentSubscriptionRegistry;
  publish: (payload: AgentSubscriptionEventPayload, agent: string) => void;
  now?: () => Date;
  streamId?: (agent: string) => string;
};

type SubscriptionStream = {
  agent: string;
  adapter: AgentSubscriptionAdapter;
  streamId: string;
  revision: number;
  modelsRevision: number;
  usageRevision: number;
  initialized: boolean;
  snapshot: AgentSubscriptionSnapshot;
  catalogSnapshots: Map<number, AgentSubscriptionCatalogModel[]>;
  catalogPages: Map<string, AgentSubscriptionCatalogModel[]>;
  catalogPagesRevision: number;
  usage?: AgentSubscriptionUsage;
  unsubscribe?: () => void;
  tail: Promise<void>;
  disposed: boolean;
};

function subscriptionError(code: string, message: string, statusCode = 400) {
  return Object.assign(new Error(message), { code, statusCode });
}

function parseResponse<T>(schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } }, value: unknown, label: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw subscriptionError("AGENT_SUBSCRIPTION_INVALID_RESPONSE", `The agent subscription adapter returned an invalid ${label}.`, 502);
  }
  return parsed.data;
}

function snapshotFingerprint(snapshot: AgentSubscriptionSnapshot) {
  return JSON.stringify({
    state: snapshot.state,
    loginPending: snapshot.loginPending,
    reloadRequired: snapshot.reloadRequired,
    account: snapshot.account ?? null,
    modelsRevision: snapshot.modelsRevision ?? 0,
    usageRevision: snapshot.usageRevision ?? 0,
  });
}

export class AgentSubscriptionService {
  private readonly streams = new Map<string, SubscriptionStream>();
  private readonly instanceId: string;
  private readonly registry: AgentSubscriptionRegistry;
  private readonly publish: (payload: AgentSubscriptionEventPayload, agent: string) => void;
  private readonly now: () => Date;
  private readonly createStreamId: (agent: string) => string;

  constructor(options: AgentSubscriptionServiceOptions) {
    this.instanceId = options.instanceId;
    this.registry = options.registry;
    this.publish = options.publish;
    this.now = options.now ?? (() => new Date());
    this.createStreamId = options.streamId ?? ((agent) => `ags_${this.instanceId}_${agent}_${crypto.randomUUID()}`);
  }

  snapshot(agent: string) {
    const stream = this.ensureStream(agent);
    return this.enqueue(stream, async () => {
      this.assertActive(stream);
      if (!stream.initialized) {
        await this.initialize(stream);
      } else {
        const status = await stream.adapter.readStatus();
        this.assertActive(stream);
        this.applyStatus(stream, status);
      }
      return AgentSubscriptionSnapshotSchema.parse(stream.snapshot);
    });
  }

  startLogin(agent: string, input: AgentSubscriptionLoginStartInput) {
    const stream = this.ensureStream(agent);
    return this.enqueue(stream, async () => {
      this.assertActive(stream);
      if (!stream.initialized) {
        await this.initialize(stream);
      } else {
        const status = await stream.adapter.readStatus();
        this.assertActive(stream);
        this.applyStatus(stream, status);
      }
      if (!stream.adapter.startLogin) {
        throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", `${stream.agent} does not support native subscription login.`);
      }
      if (stream.snapshot.state === "authenticated" && !input.confirmReauthorize) {
        throw subscriptionError("AGENT_SUBSCRIPTION_REAUTH_REQUIRED", "Reauthorizing replaces the active subscription account for this instance. Confirm before continuing.", 409);
      }
      const interaction = parseResponse<AgentSubscriptionLoginExchange>(
        AgentSubscriptionLoginExchangeSchema,
        await stream.adapter.startLogin(input.interaction ? { interaction: input.interaction } : undefined),
        "login interaction",
      );
      this.assertActive(stream);
      this.applyStatus(stream, {
        state: stream.snapshot.state,
        ...(stream.snapshot.account ? { account: stream.snapshot.account } : {}),
        loginPending: true,
        reloadRequired: stream.snapshot.reloadRequired,
      });
      return interaction;
    });
  }

  cancelLogin(agent: string) {
    const stream = this.ensureStream(agent);
    return this.enqueue(stream, async () => {
      this.assertActive(stream);
      if (!stream.initialized) await this.initialize(stream);
      if (!stream.adapter.cancelLogin) {
        throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", `${stream.agent} does not support login cancellation.`);
      }
      await stream.adapter.cancelLogin();
      this.assertActive(stream);
      this.applyStatus(stream, {
        state: stream.snapshot.state,
        ...(stream.snapshot.account ? { account: stream.snapshot.account } : {}),
        loginPending: false,
        reloadRequired: stream.snapshot.reloadRequired,
      });
      return { canceled: true };
    });
  }

  reload(agent: string, input: AgentSubscriptionReloadInput): Promise<AgentSubscriptionReloadResult> {
    const stream = this.ensureStream(agent);
    return this.enqueue(stream, async () => {
      this.assertActive(stream);
      if (!input.confirmReload) {
        throw subscriptionError("AGENT_SUBSCRIPTION_RELOAD_CONFIRMATION_REQUIRED", "Confirm reloading the Codex shared process before continuing.", 409);
      }
      if (!stream.initialized) {
        await this.initialize(stream);
      } else {
        const status = await stream.adapter.readStatus();
        this.assertActive(stream);
        this.applyStatus(stream, status);
      }
      if (!stream.snapshot.reloadRequired) {
        return { snapshot: AgentSubscriptionSnapshotSchema.parse(stream.snapshot) };
      }
      if (!stream.adapter.reload) {
        throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", `${stream.agent} does not support reloading the native shared process.`);
      }
      const status = await stream.adapter.reload();
      this.assertActive(stream);
      this.applyStatus(stream, status);
      return { snapshot: AgentSubscriptionSnapshotSchema.parse(stream.snapshot) };
    });
  }

  async cancelPendingLoginIfAny(agent: string): Promise<void> {
    const normalized = agent.trim();
    if (!normalized) return;
    const stream = this.streams.get(normalized);
    if (!stream || stream.disposed) return;
    await this.enqueue(stream, async () => {
      this.assertActive(stream);
      if (!stream.snapshot.loginPending) return;
      if (stream.adapter.cancelLogin) {
        await stream.adapter.cancelLogin();
        this.assertActive(stream);
      }
      this.applyStatus(stream, {
        state: stream.snapshot.state,
        ...(stream.snapshot.account ? { account: stream.snapshot.account } : {}),
        loginPending: false,
        reloadRequired: stream.snapshot.reloadRequired,
      });
    });
  }

  logout(agent: string): Promise<AgentSubscriptionLogoutResult> {
    const stream = this.ensureStream(agent);
    return this.enqueue(stream, async () => {
      this.assertActive(stream);
      if (!stream.initialized) await this.initialize(stream);
      if (!stream.adapter.logout) {
        throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", `${stream.agent} does not support native subscription logout.`);
      }
      await stream.adapter.logout();
      this.assertActive(stream);
      const status = await stream.adapter.readStatus();
      this.assertActive(stream);
      this.applyStatus(stream, status);
      return { snapshot: AgentSubscriptionSnapshotSchema.parse(stream.snapshot) };
    });
  }

  /** Last authoritative snapshot, or undefined before the first read. */
  cachedSnapshot(agent: string) {
    const stream = this.streams.get(agent.trim().toLowerCase());
    return stream?.initialized ? AgentSubscriptionSnapshotSchema.parse(stream.snapshot) : undefined;
  }

  /**
   * Last complete catalog cached from a paged read. `undefined` means the
   * catalog has not been loaded or the revision is no longer cached; callers
   * must not treat that as "no models".
   */
  cachedModels(agent: string): AgentSubscriptionCatalogModel[] | undefined {
    const stream = this.streams.get(agent.trim().toLowerCase());
    if (!stream?.initialized) return undefined;
    return stream.catalogSnapshots.get(stream.modelsRevision)?.slice();
  }

  models(agent: string, query: AgentSubscriptionCatalogQuery): Promise<AgentSubscriptionCatalogPage> {
    const stream = this.ensureStream(agent);
    return this.enqueue(stream, async () => {
      this.assertActive(stream);
      if (!stream.initialized) await this.initialize(stream);
      if (query.streamId && query.streamId !== stream.streamId) {
        throw subscriptionError("AGENT_SUBSCRIPTION_CATALOG_STALE", "The subscription stream changed. Reload the model catalog.", 409);
      }
      if (query.modelsRevision !== undefined && query.modelsRevision !== stream.modelsRevision) {
        throw subscriptionError("AGENT_SUBSCRIPTION_CATALOG_STALE", "The official model catalog changed. Reload the model catalog.", 409);
      }
      if (!stream.adapter.listModels) {
        throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", `${stream.agent} does not support official model discovery.`);
      }
      const page = await stream.adapter.listModels({ ...(query.cursor ? { cursor: query.cursor } : {}) });
      this.assertActive(stream);
      const parsed = parseResponse<AgentSubscriptionCatalogPage>(
        AgentSubscriptionCatalogPageSchema,
        {
          streamId: stream.streamId,
          modelsRevision: stream.modelsRevision,
          models: page.models,
          ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
          updatedAt: this.now().toISOString(),
        },
        "model catalog page",
      );
      this.recordCatalogPage(stream, query.cursor, parsed);
      return parsed;
    });
  }

  modelsDiff(agent: string, query: AgentSubscriptionCatalogDiffQuery): Promise<AgentSubscriptionCatalogDiff> {
    const stream = this.ensureStream(agent);
    return this.enqueue(stream, async () => {
      this.assertActive(stream);
      if (!stream.initialized) await this.initialize(stream);
      if (query.streamId && query.streamId !== stream.streamId) {
        throw subscriptionError("AGENT_SUBSCRIPTION_CATALOG_STALE", "The subscription stream changed. Reload the model catalog.", 409);
      }
      if (!stream.adapter.listModels) {
        throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", `${stream.agent} does not support official model discovery.`);
      }
      if (query.fromRevision > stream.modelsRevision) {
        throw subscriptionError("AGENT_SUBSCRIPTION_CATALOG_STALE", "The requested model catalog revision is not available.", 409);
      }
      if (query.fromRevision === stream.modelsRevision) {
        return AgentSubscriptionCatalogDiffSchema.parse({
          streamId: stream.streamId,
          fromRevision: query.fromRevision,
          modelsRevision: stream.modelsRevision,
          upserted: [],
          removed: [],
          updatedAt: this.now().toISOString(),
        });
      }
      const previous = stream.catalogSnapshots.get(query.fromRevision);
      if (!previous) {
        throw subscriptionError("AGENT_SUBSCRIPTION_CATALOG_RESET_REQUIRED", "The official model catalog changed across revisions that are no longer cached. Reload the full catalog.", 409);
      }
      let current = stream.catalogSnapshots.get(stream.modelsRevision);
      if (!current) {
        const revision = stream.modelsRevision;
        current = await this.loadFullCatalog(stream);
        this.assertActive(stream);
        if (revision !== stream.modelsRevision) {
          throw subscriptionError("AGENT_SUBSCRIPTION_CATALOG_STALE", "The official model catalog changed while loading it.", 409);
        }
        this.cacheCatalog(stream, revision, current);
      }
      const previousByKey = new Map(previous.map((model) => [model.modelUpstreamName, model]));
      const currentByKey = new Map(current.map((model) => [model.modelUpstreamName, model]));
      const upserted = current.filter((model) => {
        const old = previousByKey.get(model.modelUpstreamName);
        return !old || !isDeepStrictEqual(old, model);
      });
      const removed = [...previousByKey.keys()].filter((key) => !currentByKey.has(key));
      return parseResponse<AgentSubscriptionCatalogDiff>(
        AgentSubscriptionCatalogDiffSchema,
        {
          streamId: stream.streamId,
          fromRevision: query.fromRevision,
          modelsRevision: stream.modelsRevision,
          upserted,
          removed,
          updatedAt: this.now().toISOString(),
        },
        "model catalog diff",
      );
    });
  }

  usage(agent: string): Promise<AgentSubscriptionUsageSnapshot> {
    const stream = this.ensureStream(agent);
    return this.enqueue(stream, async () => {
      this.assertActive(stream);
      if (!stream.initialized) await this.initialize(stream);
      if (!stream.adapter.readUsage) {
        throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", `${stream.agent} does not support subscription usage reads.`);
      }
      const usage = await stream.adapter.readUsage();
      this.assertActive(stream);
      this.applyUsage(stream, usage);
      return parseResponse<AgentSubscriptionUsageSnapshot>(
        AgentSubscriptionUsageSnapshotSchema,
        {
          streamId: stream.streamId,
          usageRevision: stream.usageRevision,
          windows: stream.usage?.windows ?? [],
          updatedAt: this.now().toISOString(),
        },
        "usage snapshot",
      );
    });
  }

  dispose() {
    for (const stream of this.streams.values()) {
      stream.disposed = true;
      try {
        stream.unsubscribe?.();
      } catch {
        // The stream is already being discarded on instance shutdown.
      }
    }
    this.streams.clear();
  }

  private ensureStream(agent: string) {
    const normalized = agent.trim();
    if (!normalized) {
      throw subscriptionError("AGENT_SUBSCRIPTION_AGENT_INVALID", "An agent is required for subscription operations.");
    }
    const existing = this.streams.get(normalized);
    if (existing) {
      if (existing.disposed) throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", "The subscription adapter is shutting down.", 503);
      return existing;
    }
    const adapter = this.registry.subscription(normalized);
    if (!adapter) {
      throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", `${normalized} does not support native subscription operations.`);
    }
    const streamId = this.createStreamId(normalized);
    const updatedAt = this.now().toISOString();
    const snapshot = AgentSubscriptionSnapshotSchema.parse({
      streamId,
      revision: 0,
      state: "unavailable",
      loginPending: false,
      reloadRequired: false,
      modelsRevision: 0,
      usageRevision: 0,
      updatedAt,
    });
    const stream: SubscriptionStream = {
      agent: normalized,
      adapter,
      streamId,
      revision: 0,
      modelsRevision: 0,
      usageRevision: 0,
      initialized: false,
      snapshot,
      catalogSnapshots: new Map(),
      catalogPages: new Map(),
      catalogPagesRevision: 0,
      tail: Promise.resolve(),
      disposed: false,
    };
    stream.unsubscribe = adapter.subscribe((notification) => {
      if (stream.disposed) return;
      void this.enqueue(stream, async () => {
        this.assertActive(stream);
        if (notification.type === "status") {
          if (!stream.initialized) await this.initialize(stream);
          this.applyStatus(stream, notification.status);
          return;
        }
        if (notification.type === "models-invalidated") {
          if (!stream.initialized) await this.initialize(stream);
          stream.modelsRevision += 1;
          this.pruneCatalogSnapshots(stream);
          this.commitSnapshot(stream, {
            ...stream.snapshot,
            modelsRevision: stream.modelsRevision,
          });
          return;
        }
        if (!stream.initialized) await this.initialize(stream);
        this.applyUsage(stream, notification.usage);
      }).catch(() => undefined);
    });
    this.streams.set(normalized, stream);
    return stream;
  }

  private async initialize(stream: SubscriptionStream) {
    const status = await stream.adapter.readStatus();
    this.assertActive(stream);
    stream.initialized = true;
    stream.snapshot = this.statusSnapshot(stream, status, stream.revision);
  }

  private applyStatus(stream: SubscriptionStream, status: AgentSubscriptionStatus) {
    if (!stream.initialized) {
      stream.initialized = true;
      stream.snapshot = this.statusSnapshot(stream, status, stream.revision);
      return;
    }
    this.commitSnapshot(stream, this.statusSnapshot(stream, status, stream.revision));
  }

  private statusSnapshot(
    stream: SubscriptionStream,
    status: AgentSubscriptionStatus,
    revision: number,
  ) {
    return AgentSubscriptionSnapshotSchema.parse({
      streamId: stream.streamId,
      revision,
      state: status.state,
      loginPending: status.loginPending ?? stream.snapshot.loginPending,
      reloadRequired: status.reloadRequired === true,
      ...(status.account ? { account: status.account } : {}),
      modelsRevision: stream.modelsRevision,
      usageRevision: stream.usageRevision,
      updatedAt: this.now().toISOString(),
    });
  }

  private commitSnapshot(stream: SubscriptionStream, next: AgentSubscriptionSnapshot) {
    if (snapshotFingerprint(stream.snapshot) === snapshotFingerprint(next)) return;
    stream.revision += 1;
    stream.snapshot = AgentSubscriptionSnapshotSchema.parse({
      ...next,
      revision: stream.revision,
      updatedAt: this.now().toISOString(),
    });
    const payload = AgentSubscriptionEventPayloadSchema.parse({
      streamId: stream.streamId,
      revision: stream.revision,
      state: stream.snapshot.state,
      loginPending: stream.snapshot.loginPending,
      reloadRequired: stream.snapshot.reloadRequired,
      modelsRevision: stream.snapshot.modelsRevision,
      usageRevision: stream.snapshot.usageRevision,
      updatedAt: stream.snapshot.updatedAt,
    });
    this.publish(payload, stream.agent);
  }

  private applyUsage(stream: SubscriptionStream, usage: AgentSubscriptionUsage) {
    if (stream.usage && isDeepStrictEqual(stream.usage, usage)) return;
    stream.usage = usage;
    stream.usageRevision += 1;
    this.commitSnapshot(stream, {
      ...stream.snapshot,
      usageRevision: stream.usageRevision,
    });
  }

  private cacheCatalog(stream: SubscriptionStream, revision: number, models: AgentSubscriptionCatalogModel[]) {
    stream.catalogSnapshots.set(revision, models);
    this.pruneCatalogSnapshots(stream);
  }

  /**
   * Assemble paged reads into a full catalog snapshot. The client still
   * receives only the requested page; the assembled copy is the instance's
   * local authority for resolving a selection or a default model.
   */
  private recordCatalogPage(
    stream: SubscriptionStream,
    cursor: string | undefined,
    page: AgentSubscriptionCatalogPage,
  ) {
    if (page.modelsRevision !== stream.modelsRevision) return;
    if (stream.catalogPagesRevision !== page.modelsRevision) {
      stream.catalogPages.clear();
      stream.catalogPagesRevision = page.modelsRevision;
    }
    const key = cursor ?? "";
    stream.catalogPages.set(key, page.models);
    if (page.nextCursor || !stream.catalogPages.has("")) return;
    const models: AgentSubscriptionCatalogModel[] = [];
    for (const modelsOnPage of stream.catalogPages.values()) models.push(...modelsOnPage);
    stream.catalogPages.clear();
    if (models.length <= 5000) this.cacheCatalog(stream, page.modelsRevision, models);
  }

  private pruneCatalogSnapshots(stream: SubscriptionStream) {
    const keepFrom = Math.max(0, stream.modelsRevision - 1);
    for (const revision of stream.catalogSnapshots.keys()) {
      if (revision < keepFrom) stream.catalogSnapshots.delete(revision);
    }
  }

  private async loadFullCatalog(stream: SubscriptionStream): Promise<AgentSubscriptionCatalogModel[]> {
    if (!stream.adapter.listModels) {
      throw subscriptionError("AGENT_SUBSCRIPTION_UNSUPPORTED", `${stream.agent} does not support official model discovery.`);
    }
    const models: AgentSubscriptionCatalogModel[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    while (true) {
      pages += 1;
      if (pages > 100) {
        throw subscriptionError("AGENT_SUBSCRIPTION_INVALID_RESPONSE", "The official model catalog exceeded the supported page count.", 502);
      }
      const page = await stream.adapter.listModels({ ...(cursor ? { cursor } : {}) });
      this.assertActive(stream);
      const parsed = parseResponse<AgentSubscriptionCatalogPage>(
        AgentSubscriptionCatalogPageSchema,
        {
          streamId: stream.streamId,
          modelsRevision: stream.modelsRevision,
          models: page.models,
          ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
          updatedAt: this.now().toISOString(),
        },
        "model catalog page",
      );
      models.push(...parsed.models);
      if (models.length > 5000) {
        throw subscriptionError("AGENT_SUBSCRIPTION_INVALID_RESPONSE", "The official model catalog exceeded the supported size.", 502);
      }
      if (!parsed.nextCursor) return models;
      if (seenCursors.has(parsed.nextCursor)) {
        throw subscriptionError("AGENT_SUBSCRIPTION_INVALID_RESPONSE", "The official model catalog repeated a page cursor.", 502);
      }
      seenCursors.add(parsed.nextCursor);
      cursor = parsed.nextCursor;
    }
  }

  private enqueue<T>(stream: SubscriptionStream, operation: () => Promise<T>) {
    const run = stream.tail.then(operation, operation);
    stream.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  private assertActive(stream: SubscriptionStream) {
    if (stream.disposed) {
      throw subscriptionError("AGENT_SUBSCRIPTION_UNAVAILABLE", "The subscription adapter is shutting down.", 503);
    }
  }
}
