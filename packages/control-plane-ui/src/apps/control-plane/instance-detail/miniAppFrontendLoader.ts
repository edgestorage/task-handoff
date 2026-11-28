import type { ControlPlaneMiniAppsApi } from "@task-handoff/control-plane-client";
import {
  MiniAppFrontendDeliverySchema,
  assertSafeMiniAppRelativePath,
  type MiniAppArtifactFile,
  type MiniAppFrontendDelivery,
} from "@task-handoff/protocol/mini-apps";
import { sha256Hex } from "@task-handoff/protocol/crypto";
import type { MiniAppFrontendCache, MiniAppFrontendCacheKey } from "./miniAppFrontendCache.ts";

export type MiniAppPackageFile = {
  path: string;
  bytes: Uint8Array;
};

export type MiniAppFrontendPackage = {
  delivery: MiniAppFrontendDelivery;
  files: MiniAppPackageFile[];
};

export type MiniAppFrontendLoadErrorCode =
  | "revision_mismatch"
  | "entry_missing"
  | "delivery_incomplete"
  | "file_integrity";

export class MiniAppFrontendLoadError extends Error {
  readonly code: MiniAppFrontendLoadErrorCode;
  readonly path?: string;

  constructor(code: MiniAppFrontendLoadErrorCode, path?: string) {
    super(path ? `Mini-app frontend ${code}: ${path}` : `Mini-app frontend ${code}`);
    this.name = "MiniAppFrontendLoadError";
    this.code = code;
    this.path = path;
  }
}

type PendingTask = {
  fingerprint: string;
  refs: number;
  controller: AbortController;
  promise: Promise<MiniAppFrontendPackage>;
  completion: Promise<void>;
  settled: boolean;
};

type DownloadedFile = {
  body: Uint8Array;
  digest?: string;
};

export type MiniAppFrontendLoaderOptions = {
  api: Pick<ControlPlaneMiniAppsApi, "frontend" | "frontendFile">;
  cache: MiniAppFrontendCache;
  downloadConcurrency?: number;
  cacheConcurrency?: number;
  onCacheError?: (error: unknown) => void;
};

export function miniAppFrontendCacheFingerprint(key: MiniAppFrontendCacheKey) {
  return sha256Hex(`${key.instanceId}\u0000${key.appId}\u0000${key.revision}\u0000${key.digest}`);
}

function abortError(signal?: AbortSignal) {
  if (signal?.reason instanceof Error) return signal.reason;
  return Object.assign(new Error("The mini-app frontend load was cancelled."), { name: "AbortError" });
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError(signal);
}

function isAbortError(error: unknown) {
  return error instanceof Error && error.name === "AbortError";
}

async function digestHex(bytes: Uint8Array) {
  if (globalThis.crypto?.subtle) {
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes.slice().buffer));
    return [...digest].map((value) => value.toString(16).padStart(2, "0")).join("");
  }
  return sha256Hex(bytes);
}

export async function verifyMiniAppFrontendFile(file: MiniAppArtifactFile, downloaded: DownloadedFile) {
  if (downloaded.body.byteLength !== file.sizeBytes) {
    throw new MiniAppFrontendLoadError("file_integrity", file.path);
  }
  if (downloaded.digest && downloaded.digest !== file.digest) {
    throw new MiniAppFrontendLoadError("file_integrity", file.path);
  }
  if (`sha256:${await digestHex(downloaded.body)}` !== file.digest) {
    throw new MiniAppFrontendLoadError("file_integrity", file.path);
  }
}

export function validateMiniAppFrontendDelivery(delivery: MiniAppFrontendDelivery, key: MiniAppFrontendCacheKey) {
  if (delivery.ref.kind !== "frontend" || delivery.ref.digest !== key.digest) {
    throw new MiniAppFrontendLoadError("revision_mismatch");
  }
  const paths = new Set<string>();
  let totalBytes = 0;
  for (const file of delivery.files) {
    assertSafeMiniAppRelativePath(file.path);
    if (paths.has(file.path)) throw new MiniAppFrontendLoadError("delivery_incomplete", file.path);
    paths.add(file.path);
    totalBytes += file.sizeBytes;
  }
  if (!paths.has(delivery.entry)) throw new MiniAppFrontendLoadError("entry_missing", delivery.entry);
  if (delivery.files.length !== delivery.ref.fileCount || totalBytes !== delivery.ref.sizeBytes) {
    throw new MiniAppFrontendLoadError("delivery_incomplete");
  }
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
) {
  if (!Number.isInteger(limit) || limit < 1) throw new Error("Concurrency limit must be a positive integer.");
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failure: unknown;
  const workerCount = Math.min(limit, items.length);
  const run = async () => {
    while (!failure) {
      throwIfAborted(signal);
      const index = nextIndex++;
      if (index >= items.length) return;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        failure ??= error;
      }
    }
  };
  await Promise.all(Array.from({ length: workerCount }, run));
  if (failure) throw failure;
  return results;
}

function normalizedCacheBytes(bytes: Uint8Array | ArrayBuffer | undefined) {
  if (!bytes) return undefined;
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

export function createMiniAppFrontendLoader(options: MiniAppFrontendLoaderOptions) {
  const downloadConcurrency = options.downloadConcurrency ?? 6;
  const cacheConcurrency = options.cacheConcurrency ?? 8;
  const pending = new Map<string, PendingTask>();

  async function readCached(key: MiniAppFrontendCacheKey, signal: AbortSignal) {
    try {
      const cached = await options.cache.read(key);
      if (!cached) return undefined;
      const parsed = MiniAppFrontendDeliverySchema.safeParse(cached.delivery);
      if (!parsed.success) throw new MiniAppFrontendLoadError("delivery_incomplete");
      validateMiniAppFrontendDelivery(parsed.data, key);
      const files = await mapWithConcurrency(parsed.data.files, cacheConcurrency, async (file) => {
        const bytes = normalizedCacheBytes(await options.cache.readFile(key, file.path));
        if (!bytes || bytes.byteLength !== file.sizeBytes) throw new Error("cached frontend file is missing");
        await verifyMiniAppFrontendFile(file, { body: bytes });
        return { path: file.path, bytes };
      }, signal);
      return { delivery: parsed.data, files } satisfies MiniAppFrontendPackage;
    } catch (error) {
      if (isAbortError(error)) throw error;
      await options.cache.remove(key).catch(() => undefined);
      options.onCacheError?.(error);
      return undefined;
    }
  }

  async function persist(key: MiniAppFrontendCacheKey, pkg: MiniAppFrontendPackage, signal: AbortSignal) {
    let token = "";
    try {
      throwIfAborted(signal);
      token = await options.cache.beginWrite(key, pkg.delivery);
      if (!token) return;
      await mapWithConcurrency(pkg.files, downloadConcurrency, async (file) => {
        await options.cache.writeFile(token, file.path, file.bytes);
      }, signal);
      await options.cache.commitWrite(token);
    } catch (error) {
      if (token) await options.cache.abortWrite(token).catch(() => undefined);
      if (!isAbortError(error)) options.onCacheError?.(error);
    }
  }

  async function download(key: MiniAppFrontendCacheKey, signal: AbortSignal) {
    const delivery = await options.api.frontend(key.instanceId, key.appId, signal);
    validateMiniAppFrontendDelivery(delivery, key);
    const files = await mapWithConcurrency(delivery.files, downloadConcurrency, async (file) => {
      const downloaded = await options.api.frontendFile(
        key.instanceId,
        key.appId,
        file.path,
        { revision: key.revision, digest: delivery.ref.digest },
        signal,
      );
      await verifyMiniAppFrontendFile(file, downloaded);
      return { path: file.path, bytes: downloaded.body };
    }, signal);
    return { delivery, files } satisfies MiniAppFrontendPackage;
  }

  async function loadInternal(key: MiniAppFrontendCacheKey, signal: AbortSignal) {
    throwIfAborted(signal);
    const cached = await readCached(key, signal);
    if (cached) return cached;
    throwIfAborted(signal);
    return download(key, signal);
  }

  function release(task: PendingTask) {
    task.refs -= 1;
    if (task.refs > 0 || task.settled) return;
    task.controller.abort();
    if (pending.get(task.fingerprint) === task) pending.delete(task.fingerprint);
  }

  function subscribe(task: PendingTask, signal?: AbortSignal) {
    if (!signal) return task.promise;
    if (signal.aborted) {
      release(task);
      return Promise.reject(abortError(signal));
    }
    return new Promise<MiniAppFrontendPackage>((resolve, reject) => {
      const cleanup = () => signal.removeEventListener("abort", handleAbort);
      const handleAbort = () => {
        cleanup();
        release(task);
        reject(abortError(signal));
      };
      signal.addEventListener("abort", handleAbort, { once: true });
      task.promise.then((value) => {
        cleanup();
        resolve(value);
      }, (error) => {
        cleanup();
        reject(error);
      });
    });
  }

  return {
    load(key: MiniAppFrontendCacheKey, signal?: AbortSignal) {
      if (signal?.aborted) return Promise.reject(abortError(signal));
      const fingerprint = miniAppFrontendCacheFingerprint(key);
      const existing = pending.get(fingerprint);
      if (existing) {
        existing.refs += 1;
        return subscribe(existing, signal);
      }
      const controller = new AbortController();
      const task: PendingTask = {
        fingerprint,
        refs: 1,
        controller,
        promise: Promise.resolve({} as MiniAppFrontendPackage),
        completion: Promise.resolve(),
        settled: false,
      };
      pending.set(fingerprint, task);
      task.promise = loadInternal(key, controller.signal).then((pkg) => {
        task.settled = true;
        task.completion = persist(key, pkg, controller.signal).finally(() => {
          if (pending.get(fingerprint) === task) pending.delete(fingerprint);
        });
        void task.completion;
        return pkg;
      }, (error) => {
        task.settled = true;
        if (pending.get(fingerprint) === task) pending.delete(fingerprint);
        task.completion = Promise.resolve();
        throw error;
      });
      void task.promise.catch(() => undefined);
      return subscribe(task, signal);
    },

    async clear() {
      const tasks = [...pending.values()];
      for (const task of tasks) task.controller.abort();
      pending.clear();
      await Promise.allSettled(tasks.map((task) => task.completion));
    },
  };
}

export type MiniAppFrontendLoader = ReturnType<typeof createMiniAppFrontendLoader>;
