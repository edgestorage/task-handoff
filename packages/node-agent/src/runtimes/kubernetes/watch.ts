import type { KubernetesObject, Watch } from "@kubernetes/client-node";

type WatchObject = KubernetesObject & { metadata: { name: string; uid: string; resourceVersion: string } };
type ListPage = { metadata: { resourceVersion?: string; _continue?: string }; items: KubernetesObject[] };
export type KubernetesWatchSnapshot = {
  objects: ReadonlyMap<string, WatchObject>;
  resourceVersion?: string;
  stale: boolean;
};

type WatchOptions = {
  watch: Pick<Watch, "watch">;
  path: string;
  labelSelector: string;
  list(cursor?: string): Promise<ListPage>;
  changed(snapshot: KubernetesWatchSnapshot, instanceLabels?: ReadonlySet<string>): void;
  /** Secret payloads are stripped before they enter a cache or callback. */
  metadataOnly?: boolean;
  retryBaseMs?: number;
  retryMaxMs?: number;
};

/** One instance per kind: resourceVersion is an opaque, kind-local cursor. */
export class KubernetesResourceWatch {
  private objects = new Map<string, WatchObject>();
  private resourceVersion?: string;
  private stale = true;
  private stopped = false;
  private active?: Promise<void>;
  private controller?: AbortController;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private wakeRetry?: () => void;
  private endWatch?: () => void;

  private readonly options: WatchOptions;

  constructor(options: WatchOptions) { this.options = options; }

  isStale() { return this.stale; }

  snapshot(): KubernetesWatchSnapshot {
    return { objects: new Map([...this.objects].map(([key, value]) => [key, structuredClone(value)])), resourceVersion: this.resourceVersion, stale: this.stale };
  }

  start() {
    if (!this.active && !this.stopped) this.active = this.run();
    return this;
  }

  async stop() {
    this.stopped = true;
    this.stale = true;
    this.controller?.abort();
    this.endWatch?.();
    this.wakeRetry?.();
    await this.active;
  }

  private clean(input: KubernetesObject): WatchObject {
    if (!input.metadata?.name || !input.metadata.uid || !input.metadata.resourceVersion) {
      throw new Error("Kubernetes watch object is missing its authoritative identity.");
    }
    const object = this.options.metadataOnly
      ? { apiVersion: input.apiVersion, kind: input.kind, metadata: {
        name: input.metadata.name, namespace: input.metadata.namespace,
        uid: input.metadata.uid, resourceVersion: input.metadata.resourceVersion,
        labels: input.metadata.labels, deletionTimestamp: input.metadata.deletionTimestamp,
      } }
      : input;
    return structuredClone(object) as WatchObject;
  }

  private setStale(stale: boolean) {
    if (this.stale === stale) return;
    this.stale = stale;
    this.options.changed(this.snapshot());
  }

  private async relist() {
    const objects = new Map<string, WatchObject>();
    let cursor: string | undefined;
    let version: string | undefined;
    do {
      const page = await this.options.list(cursor);
      if (this.stopped) return;
      if (!page.metadata.resourceVersion || (version !== undefined && version !== page.metadata.resourceVersion)) {
        throw new Error("Kubernetes list pages do not describe one consistent snapshot.");
      }
      version = page.metadata.resourceVersion;
      for (const input of page.items) {
        const object = this.clean(input);
        objects.set(object.metadata.name, object);
      }
      cursor = page.metadata._continue || undefined;
    } while (cursor);
    this.objects = objects;
    this.resourceVersion = version;
  }

  private async subscribe() {
    let established = false;
    let listening = true;
    let resolve!: () => void;
    const ended = new Promise<void>((complete) => { resolve = complete; });
    const finish = () => {
      if (!listening) return;
      listening = false;
      resolve();
      this.setStale(true);
    };
    this.endWatch = finish;
    try {
      const controller = await this.options.watch.watch(this.options.path, {
        labelSelector: this.options.labelSelector,
        resourceVersion: this.resourceVersion,
        allowWatchBookmarks: true,
      }, (phase, input) => {
        if (this.stopped || !listening) return;
        try {
          if (phase === "ERROR") {
            // 410 and all disconnects go through a fresh list. An error event
            // must never clear the last known snapshot or mean DELETED.
            finish();
            return;
          }
          if (phase === "BOOKMARK") {
            if (typeof input.metadata?.resourceVersion === "string") this.resourceVersion = input.metadata.resourceVersion;
            return;
          }
          if (!["ADDED", "MODIFIED", "DELETED"].includes(phase)) {
            finish();
            return;
          }
          const object = this.clean(input);
          const previous = this.objects.get(object.metadata.name);
          if (phase === "DELETED") {
            // A delayed deletion for an older same-name object cannot remove
            // its replacement. No numeric comparison of resourceVersions.
            if (previous?.metadata.uid === object.metadata.uid) this.objects.delete(object.metadata.name);
          } else {
            this.objects.set(object.metadata.name, object);
          }
          this.resourceVersion = object.metadata.resourceVersion;
          if (!established) return;
          const labels = new Set<string>();
          for (const item of [previous, object]) {
            const label = item?.metadata.labels?.["taskhandoff.com/instance-id"];
            if (label) labels.add(label);
          }
          this.options.changed(this.snapshot(), labels);
        } catch {
          finish();
        }
      }, () => finish());
      this.controller = controller;
      established = listening && !this.stopped && !controller.signal.aborted;
      if (established) {
        this.setStale(false);
        await ended;
      }
    } finally {
      listening = false;
      this.controller?.abort();
      this.controller = undefined;
      this.endWatch = undefined;
    }
    return established;
  }

  private retry(delay: number) {
    return new Promise<void>((resolve) => {
      this.wakeRetry = () => {
        if (this.retryTimer) clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
        this.wakeRetry = undefined;
        resolve();
      };
      this.retryTimer = setTimeout(this.wakeRetry, delay);
      this.retryTimer.unref?.();
    });
  }

  private async run() {
    let failures = 0;
    while (!this.stopped) {
      try {
        await this.relist();
        if (this.stopped) break;
        if (await this.subscribe()) failures = 0;
      } catch {
        // API errors contain response bodies, including Secret data. Only the
        // stale state crosses this boundary; callers add non-sensitive hints.
      }
      if (this.stopped) break;
      this.setStale(true);
      const base = this.options.retryBaseMs ?? 1_000;
      const max = this.options.retryMaxMs ?? 30_000;
      await this.retry(Math.min(max, base * 2 ** Math.min(failures++, 8)));
    }
  }
}
