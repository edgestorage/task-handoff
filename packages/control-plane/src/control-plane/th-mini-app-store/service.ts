import { createId } from "@task-handoff/runtime-shared/persistence/store";
import {
  ThMiniAppCatalogSnapshotSchema,
  ThMiniAppCatalogChangedEventSchema,
  type ThMiniAppCatalogDocument,
  type ThMiniAppCatalogChangedEvent,
  type ThMiniAppCatalogSnapshot,
  type ThMiniAppCatalogSource,
  type ThMiniAppCatalogSourceCreateInput,
} from "@task-handoff/protocol/th-mini-app-catalog";
import type { ThMiniAppResolvedCatalogEntry } from "@task-handoff/protocol/th-mini-app-store-internal";
import type {
  ControlPlaneThMiniAppCatalogRepository,
  ControlPlaneThMiniAppCatalogSourceResult,
} from "../persistence/database/repository.ts";
import type {
  ThMiniAppCatalogSnapshotRecord,
  ThMiniAppCatalogSourceRecord,
} from "../persistence/database/th-mini-app-catalog-records.ts";
import {
  aggregateThMiniAppCatalog,
  fetchThMiniAppCatalogDocument,
  normalizeThMiniAppCatalogSourceUrl,
  officialThMiniAppCatalogSource,
  projectCatalogSnapshot,
  ThMiniAppCatalogError,
  type ThMiniAppCatalogAggregate,
} from "./catalog.ts";

export type ThMiniAppCatalogMutationResult = {
  snapshot: ThMiniAppCatalogSnapshot;
  changed: boolean;
};

type LoadedCatalog = {
  snapshot: ThMiniAppCatalogSnapshot;
  aggregate: ThMiniAppCatalogAggregate;
};

function sourceSort(left: ThMiniAppCatalogSourceRecord, right: ThMiniAppCatalogSourceRecord) {
  return Number(right.kind === "official") - Number(left.kind === "official")
    || left.createdAt.localeCompare(right.createdAt)
    || left.id.localeCompare(right.id);
}

export class ThMiniAppCatalogService {
  private readonly repository: ControlPlaneThMiniAppCatalogRepository;
  private readonly fetchImpl: typeof fetch;
  private readonly allowLoopbackDev: boolean;
  private readonly now: () => string;
  private readonly onCatalogChanged: ((event: ThMiniAppCatalogChangedEvent) => void) | undefined;
  private readonly sourceRefreshes = new Map<string, Promise<ControlPlaneThMiniAppCatalogSourceResult>>();
  private lastPublishedRevision = 0;

  constructor(options: {
    repository: ControlPlaneThMiniAppCatalogRepository;
    fetchImpl?: typeof fetch;
    allowLoopbackDev?: boolean;
    now?: () => string;
    onCatalogChanged?: (event: ThMiniAppCatalogChangedEvent) => void;
  }) {
    this.repository = options.repository;
    this.fetchImpl = options.fetchImpl || fetch;
    this.allowLoopbackDev = options.allowLoopbackDev ?? process.env.TASK_HANDOFF_TH_MINI_APP_STORE_ALLOW_LOOPBACK === "1";
    this.now = options.now || (() => new Date().toISOString());
    this.onCatalogChanged = options.onCatalogChanged;
  }

  async snapshot(): Promise<ThMiniAppCatalogSnapshot> {
    return (await this.loadCatalog({ refreshPending: true })).snapshot;
  }

  async resolveEntry(miniAppId: string): Promise<ThMiniAppResolvedCatalogEntry> {
    const { aggregate } = await this.loadCatalog({ refreshPending: true });
    const candidate = aggregate.candidates.find((entry) => entry.miniAppId === miniAppId);
    if (candidate?.conflict) {
      throw new ThMiniAppCatalogError(
        "TH_MINI_APP_STORE_ENTRY_CONFLICT",
        candidate.conflict.message,
        409,
      );
    }
    const resolved = aggregate.resolved.get(miniAppId);
    if (!resolved) {
      throw new ThMiniAppCatalogError(
        "TH_MINI_APP_STORE_ENTRY_NOT_FOUND",
        "No enabled catalog source provides this TH Mini App.",
        404,
      );
    }
    return resolved;
  }

  async addSource(input: ThMiniAppCatalogSourceCreateInput): Promise<ThMiniAppCatalogMutationResult> {
    await this.ensureOfficialSource();
    const normalizedUrl = normalizeThMiniAppCatalogSourceUrl(input.url, { allowLoopbackDev: this.allowLoopbackDev });
    const timestamp = this.now();
    const source: ThMiniAppCatalogSourceRecord = {
      id: createId("th_mini_app_catalog_source"),
      kind: "third-party",
      url: normalizedUrl,
      enabled: true,
      status: "pending",
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const added = await this.repository.addSource(source);
    await this.refreshSourceRecord(source);
    return { snapshot: (await this.loadCatalog({ refreshPending: true })).snapshot, changed: added.changed };
  }

  async updateSourceEnabled(id: string, enabled: boolean): Promise<ThMiniAppCatalogMutationResult> {
    await this.ensureOfficialSource();
    const result = await this.repository.updateSourceEnabled(id, enabled, this.now());
    return {
      snapshot: (await this.loadCatalog({ refreshPending: true })).snapshot,
      changed: result.changed,
    };
  }

  async refreshSource(id: string): Promise<ThMiniAppCatalogMutationResult> {
    await this.ensureOfficialSource();
    const source = await this.requireSource(id);
    const result = await this.refreshSourceRecord(source);
    return {
      snapshot: (await this.loadCatalog({ refreshPending: true })).snapshot,
      changed: result.changed,
    };
  }

  async removeSource(id: string): Promise<ThMiniAppCatalogMutationResult> {
    await this.ensureOfficialSource();
    const result = await this.repository.removeSource(id);
    return { snapshot: (await this.loadCatalog({ refreshPending: true })).snapshot, changed: result.deleted };
  }

  private async requireSource(id: string) {
    const source = await this.repository.getSource(id);
    if (!source) {
      throw new ThMiniAppCatalogError(
        "TH_MINI_APP_CATALOG_SOURCE_NOT_FOUND",
        "The catalog source was not found.",
        404,
      );
    }
    return source;
  }

  private async ensureOfficialSource() {
    const timestamp = this.now();
    const official = officialThMiniAppCatalogSource();
    const source: ThMiniAppCatalogSourceRecord = {
      ...official,
      url: normalizeThMiniAppCatalogSourceUrl(official.url, { allowLoopbackDev: this.allowLoopbackDev }),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    return this.repository.ensureOfficialSource(source);
  }

  private refreshSourceRecord(source: ThMiniAppCatalogSourceRecord): Promise<ControlPlaneThMiniAppCatalogSourceResult> {
    const existing = this.sourceRefreshes.get(source.id);
    if (existing) return existing;
    const operation = (async () => {
      try {
        const document = await fetchThMiniAppCatalogDocument(source.url, {
          fetchImpl: this.fetchImpl,
          allowLoopbackDev: this.allowLoopbackDev,
        });
        return await this.repository.putSourceSnapshot(source.id, document, this.now());
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return await this.repository.recordSourceRefreshFailure(source.id, message, this.now());
      }
    })();
    this.sourceRefreshes.set(source.id, operation);
    void operation.finally(() => {
      if (this.sourceRefreshes.get(source.id) === operation) this.sourceRefreshes.delete(source.id);
    }).catch(() => undefined);
    return operation;
  }

  private async loadCatalog(options: { refreshPending?: boolean } = {}): Promise<LoadedCatalog> {
    await this.ensureOfficialSource();
    let sources = (await this.repository.listSources()).sort(sourceSort);
    if (options.refreshPending) {
      const pending = sources.filter((source) => source.status === "pending");
      if (pending.length) {
        await Promise.all(pending.map((source) => this.refreshSourceRecord(source)));
        sources = (await this.repository.listSources()).sort(sourceSort);
      }
    }
    const snapshots = await this.repository.listSnapshots();
    const snapshotsBySource = new Map<string, ThMiniAppCatalogSnapshotRecord>();
    for (const snapshot of snapshots) snapshotsBySource.set(snapshot.sourceId, snapshot);
    const loaded: Array<{ source: ThMiniAppCatalogSource; document?: ThMiniAppCatalogDocument }> = sources.map((source) => {
      const snapshot = snapshotsBySource.get(source.id);
      return {
        source: this.publicSource(source),
        ...(snapshot ? { document: snapshot.document } : {}),
      };
    });
    const aggregate = aggregateThMiniAppCatalog(loaded, "zh-CN");
    const snapshot = ThMiniAppCatalogSnapshotSchema.parse(projectCatalogSnapshot({
      catalogRevision: await this.repository.getRevision(),
      generatedAt: this.now(),
      defaultLanguage: aggregate.defaultLanguage,
      loaded,
      aggregate,
    }));
    this.publishRevision(snapshot.catalogRevision);
    return { snapshot, aggregate };
  }

  private publishRevision(catalogRevision: number) {
    if (catalogRevision <= this.lastPublishedRevision) return;
    this.lastPublishedRevision = catalogRevision;
    this.onCatalogChanged?.(ThMiniAppCatalogChangedEventSchema.parse({
      type: "th-mini-app-catalog.changed",
      catalogRevision,
    }));
  }

  private publicSource(source: ThMiniAppCatalogSourceRecord): ThMiniAppCatalogSource {
    return {
      id: source.id,
      kind: source.kind,
      url: source.url,
      enabled: source.enabled,
      status: source.status,
      ...(source.lastAttemptAt ? { lastAttemptAt: source.lastAttemptAt } : {}),
      ...(source.lastSuccessAt ? { lastSuccessAt: source.lastSuccessAt } : {}),
      ...(source.lastError ? { lastError: source.lastError } : {}),
    };
  }
}
