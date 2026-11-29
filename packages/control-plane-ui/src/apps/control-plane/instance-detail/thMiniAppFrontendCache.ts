import { ThMiniAppFrontendDeliverySchema, type ThMiniAppFrontendDelivery } from "@task-handoff/protocol/th-mini-apps";
import { sha256Hex } from "@task-handoff/protocol/crypto";

export type ThMiniAppFrontendCacheKey = {
  instanceId: string;
  appId: string;
  revision: number;
  digest: string;
};

export type ThMiniAppFrontendCacheRead = {
  delivery: ThMiniAppFrontendDelivery;
};

export interface ThMiniAppFrontendCache {
  read(key: ThMiniAppFrontendCacheKey): Promise<ThMiniAppFrontendCacheRead | undefined>;
  readFile(key: ThMiniAppFrontendCacheKey, path: string): Promise<Uint8Array | undefined>;
  beginWrite(key: ThMiniAppFrontendCacheKey, delivery: ThMiniAppFrontendDelivery): Promise<string>;
  writeFile(token: string, path: string, bytes: Uint8Array): Promise<void>;
  commitWrite(token: string): Promise<void>;
  abortWrite(token: string): Promise<void>;
  remove(key: ThMiniAppFrontendCacheKey): Promise<void>;
  clear(): Promise<void>;
}

const CACHE_DATABASE = "task-handoff-th-mini-app-frontend";
const CACHE_VERSION = 1;
const PACKAGES_STORE = "packages";
const FILES_STORE = "files";
const PACKAGE_FILES_INDEX = "packageId";
const DEFAULT_CACHE_BUDGET_BYTES = 256 * 1024 * 1024;
const MAX_CACHE_BUDGET_BYTES = 512 * 1024 * 1024;
const MIN_CACHE_BUDGET_BYTES = 64 * 1024 * 1024;

type PackageRecord = {
  id: string;
  version: number;
  delivery: ThMiniAppFrontendDelivery;
  totalBytes: number;
  createdAt: number;
  lastAccessAt: number;
};

type FileRecord = {
  id: string;
  packageId: string;
  path: string;
  bytes: Uint8Array;
};

type WriteState = {
  key: ThMiniAppFrontendCacheKey;
  packageId: string;
  delivery: ThMiniAppFrontendDelivery;
  expectedPaths: Set<string>;
  writtenPaths: Set<string>;
};

export function thMiniAppFrontendCacheId(key: ThMiniAppFrontendCacheKey) {
  return sha256Hex(`${key.instanceId}\u0000${key.appId}\u0000${key.revision}\u0000${key.digest}`);
}

function fileRecordId(packageId: string, path: string) {
  return `${packageId}\u0000${path}`;
}

function requestResult<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
  });
}

function transactionDone(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || new Error("IndexedDB transaction was aborted."));
    transaction.onerror = () => reject(transaction.error || new Error("IndexedDB transaction failed."));
  });
}

async function cacheBudgetBytes() {
  try {
    const estimate = await globalThis.navigator?.storage?.estimate?.();
    const quota = estimate?.quota || 0;
    if (quota <= 0) return DEFAULT_CACHE_BUDGET_BYTES;
    return Math.max(MIN_CACHE_BUDGET_BYTES, Math.min(MAX_CACHE_BUDGET_BYTES, Math.floor(quota * 0.2)));
  } catch {
    return DEFAULT_CACHE_BUDGET_BYTES;
  }
}

function randomToken() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function createNoopThMiniAppFrontendCache(): ThMiniAppFrontendCache {
  return {
    async read() { return undefined; },
    async readFile() { return undefined; },
    async beginWrite() { return ""; },
    async writeFile() {},
    async commitWrite() {},
    async abortWrite() {},
    async remove() {},
    async clear() {},
  };
}

export function createWebThMiniAppFrontendCache(options: {
  databaseName?: string;
  factory?: IDBFactory;
} = {}): ThMiniAppFrontendCache {
  const factory = options.factory || globalThis.indexedDB;
  if (!factory) return createNoopThMiniAppFrontendCache();
  const databaseName = options.databaseName || CACHE_DATABASE;
  const writes = new Map<string, WriteState>();
  let databasePromise: Promise<IDBDatabase | undefined> | undefined;

  function openDatabase() {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise<IDBDatabase | undefined>((resolve) => {
      let request: IDBOpenDBRequest;
      try {
        request = factory.open(databaseName, CACHE_VERSION);
      } catch {
        resolve(undefined);
        return;
      }
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(PACKAGES_STORE)) {
          database.createObjectStore(PACKAGES_STORE, { keyPath: "id" });
        }
        if (!database.objectStoreNames.contains(FILES_STORE)) {
          const files = database.createObjectStore(FILES_STORE, { keyPath: "id" });
          files.createIndex(PACKAGE_FILES_INDEX, "packageId", { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(undefined);
      request.onblocked = () => resolve(undefined);
    });
    return databasePromise;
  }

  async function deletePackage(database: IDBDatabase, packageId: string) {
    const transaction = database.transaction([PACKAGES_STORE, FILES_STORE], "readwrite");
    const done = transactionDone(transaction);
    transaction.objectStore(PACKAGES_STORE).delete(packageId);
    const files = transaction.objectStore(FILES_STORE);
    const cursorRequest = files.index(PACKAGE_FILES_INDEX).openKeyCursor(IDBKeyRange.only(packageId));
    await new Promise<void>((resolve, reject) => {
      cursorRequest.onerror = () => reject(cursorRequest.error || new Error("IndexedDB cursor failed."));
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) {
          resolve();
          return;
        }
        files.delete(cursor.primaryKey);
        cursor.continue();
      };
    });
    await done;
  }

  async function touchPackage(database: IDBDatabase, record: PackageRecord) {
    if (Date.now() - record.lastAccessAt < 5 * 60_000) return;
    const transaction = database.transaction(PACKAGES_STORE, "readwrite");
    const done = transactionDone(transaction);
    transaction.objectStore(PACKAGES_STORE).put({ ...record, lastAccessAt: Date.now() });
    await done;
  }

  async function prune(database: IDBDatabase) {
    const budget = await cacheBudgetBytes();
    const metadataTransaction = database.transaction(PACKAGES_STORE, "readonly");
    const metadataDone = transactionDone(metadataTransaction);
    const records = (await requestResult(metadataTransaction.objectStore(PACKAGES_STORE).getAll())) as PackageRecord[];
    await metadataDone;
    records.sort((left, right) => left.lastAccessAt - right.lastAccessAt);
    let totalBytes = records.reduce((total, record) => total + record.totalBytes, 0);
    for (const record of records) {
      if (totalBytes <= budget) break;
      await deletePackage(database, record.id);
      totalBytes -= record.totalBytes;
    }
  }

  return {
    async read(key) {
      const database = await openDatabase();
      if (!database) return undefined;
      const packageId = thMiniAppFrontendCacheId(key);
      const transaction = database.transaction(PACKAGES_STORE, "readonly");
      const done = transactionDone(transaction);
      const record = (await requestResult(transaction.objectStore(PACKAGES_STORE).get(packageId))) as PackageRecord | undefined;
      await done;
      if (!record || record.version !== CACHE_VERSION || record.id !== packageId) return undefined;
      const delivery = ThMiniAppFrontendDeliverySchema.safeParse(record.delivery);
      if (!delivery.success || delivery.data.ref.digest !== key.digest) return undefined;
      void touchPackage(database, record).catch(() => undefined);
      return { delivery: delivery.data };
    },

    async readFile(key, path) {
      const database = await openDatabase();
      if (!database) return undefined;
      const packageId = thMiniAppFrontendCacheId(key);
      const transaction = database.transaction(FILES_STORE, "readonly");
      const done = transactionDone(transaction);
      const record = (await requestResult(transaction.objectStore(FILES_STORE).get(fileRecordId(packageId, path)))) as FileRecord | undefined;
      await done;
      if (!record || record.packageId !== packageId || record.path !== path) return undefined;
      return record.bytes instanceof Uint8Array ? record.bytes : new Uint8Array(record.bytes);
    },

    async beginWrite(key, delivery) {
      const database = await openDatabase();
      if (!database) return "";
      const budget = await cacheBudgetBytes();
      if (delivery.ref.sizeBytes > budget) throw new Error("The frontend package exceeds the Web cache budget.");
      const packageId = thMiniAppFrontendCacheId(key);
      await deletePackage(database, packageId);
      const token = `${packageId}:${randomToken()}`;
      writes.set(token, {
        key,
        packageId,
        delivery,
        expectedPaths: new Set(delivery.files.map((file) => file.path)),
        writtenPaths: new Set(),
      });
      return token;
    },

    async writeFile(token, path, bytes) {
      const state = writes.get(token);
      if (!state) return;
      if (!state.expectedPaths.has(path)) throw new Error("The frontend cache file is not part of the package.");
      const database = await openDatabase();
      if (!database) return;
      const transaction = database.transaction(FILES_STORE, "readwrite");
      const done = transactionDone(transaction);
      transaction.objectStore(FILES_STORE).put({
        id: fileRecordId(state.packageId, path),
        packageId: state.packageId,
        path,
        bytes,
      } satisfies FileRecord);
      await done;
      state.writtenPaths.add(path);
    },

    async commitWrite(token) {
      const state = writes.get(token);
      if (!state) return;
      writes.delete(token);
      if (state.writtenPaths.size !== state.expectedPaths.size) {
        const database = await openDatabase();
        if (database) await deletePackage(database, state.packageId);
        throw new Error("The frontend cache package is incomplete.");
      }
      const database = await openDatabase();
      if (!database) return;
      const record: PackageRecord = {
        id: state.packageId,
        version: CACHE_VERSION,
        delivery: state.delivery,
        totalBytes: state.delivery.ref.sizeBytes,
        createdAt: Date.now(),
        lastAccessAt: Date.now(),
      };
      const transaction = database.transaction(PACKAGES_STORE, "readwrite");
      const done = transactionDone(transaction);
      transaction.objectStore(PACKAGES_STORE).put(record);
      await done;
      void prune(database).catch(() => undefined);
    },

    async abortWrite(token) {
      const state = writes.get(token);
      if (!state) return;
      writes.delete(token);
      const database = await openDatabase();
      if (database) await deletePackage(database, state.packageId);
    },

    async remove(key) {
      const database = await openDatabase();
      if (!database) return;
      await deletePackage(database, thMiniAppFrontendCacheId(key));
    },

    async clear() {
      writes.clear();
      const database = await openDatabase();
      if (!database) return;
      const transaction = database.transaction([PACKAGES_STORE, FILES_STORE], "readwrite");
      const done = transactionDone(transaction);
      transaction.objectStore(PACKAGES_STORE).clear();
      transaction.objectStore(FILES_STORE).clear();
      await done;
    },
  };
}
