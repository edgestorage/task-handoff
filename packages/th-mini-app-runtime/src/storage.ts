import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type ThMiniAppStorageLimits = {
  maxKeyBytes: number;
  maxValueBytes: number;
  maxEntries: number;
  maxTotalBytes: number;
};

export const DEFAULT_TH_MINI_APP_STORAGE_LIMITS: ThMiniAppStorageLimits = Object.freeze({
  maxKeyBytes: 240,
  maxValueBytes: 256 * 1024,
  maxEntries: 2_000,
  maxTotalBytes: 8 * 1024 * 1024,
});

export interface ThMiniAppStorageProvider {
  get(appId: string, key: string): Promise<unknown | undefined>;
  set(appId: string, key: string, value: unknown): Promise<void>;
  delete(appId: string, key: string): Promise<boolean>;
  keys(appId: string): Promise<string[]>;
}

function byteLength(value: unknown) {
  const serialized = JSON.stringify(value);
  return Buffer.byteLength(serialized === undefined ? "null" : serialized, "utf8");
}

function assertStorageValue(limits: ThMiniAppStorageLimits, key: string, value: unknown) {
  if (Buffer.byteLength(key, "utf8") > limits.maxKeyBytes) throw new Error("Storage key exceeds the size limit.");
  const bytes = byteLength(value);
  if (bytes > limits.maxValueBytes) throw new Error("Storage value exceeds the size limit.");
  return bytes;
}

/** Process-local provider for tests and hosts that do not need persistence. */
export class InMemoryThMiniAppStorage implements ThMiniAppStorageProvider {
  private readonly apps = new Map<string, Map<string, { value: unknown; bytes: number }>>();
  private readonly limits: ThMiniAppStorageLimits;

  constructor(limits: Partial<ThMiniAppStorageLimits> = {}) {
    this.limits = { ...DEFAULT_TH_MINI_APP_STORAGE_LIMITS, ...limits };
  }

  async get(appId: string, key: string) {
    return this.apps.get(appId)?.get(key)?.value;
  }

  async set(appId: string, key: string, value: unknown) {
    const bytes = assertStorageValue(this.limits, key, value);
    const app = this.apps.get(appId) || new Map<string, { value: unknown; bytes: number }>();
    const previous = app.get(key)?.bytes || 0;
    let total = [...app.values()].reduce((sum, entry) => sum + entry.bytes, 0) - previous + bytes;
    if (!app.has(key) && app.size >= this.limits.maxEntries) throw new Error("Storage entry limit exceeded.");
    if (total > this.limits.maxTotalBytes) throw new Error("Storage capacity exceeded.");
    app.set(key, { value: structuredClone(value), bytes });
    this.apps.set(appId, app);
  }

  async delete(appId: string, key: string) {
    return this.apps.get(appId)?.delete(key) === true;
  }

  async keys(appId: string) {
    return [...(this.apps.get(appId)?.keys() || [])].sort();
  }
}

/** File-backed storage scoped by an opaque hash of the App ID, never by a caller path. */
export class FileThMiniAppStorage implements ThMiniAppStorageProvider {
  private readonly root: string;
  private readonly limits: ThMiniAppStorageLimits;

  constructor(root: string, limits: Partial<ThMiniAppStorageLimits> = {}) {
    this.root = path.resolve(root);
    this.limits = { ...DEFAULT_TH_MINI_APP_STORAGE_LIMITS, ...limits };
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    fs.chmodSync(this.root, 0o700);
  }

  private appFile(appId: string) {
    const name = crypto.createHash("sha256").update(appId).digest("hex");
    return path.join(this.root, `${name}.json`);
  }

  private read(appId: string): Record<string, unknown> {
    try {
      const value = JSON.parse(fs.readFileSync(this.appFile(appId), "utf8"));
      return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return {};
      throw error;
    }
  }

  private write(appId: string, value: Record<string, unknown>) {
    const file = this.appFile(appId);
    const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(temporary, file);
  }

  async get(appId: string, key: string) {
    return this.read(appId)[key];
  }

  async set(appId: string, key: string, value: unknown) {
    const app = this.read(appId);
    const next = { ...app, [key]: structuredClone(value) };
    const keys = Object.keys(next);
    const bytes = keys.reduce((sum, item) => sum + Buffer.byteLength(item, "utf8") + byteLength(next[item]), 0);
    assertStorageValue(this.limits, key, value);
    if (keys.length > this.limits.maxEntries) throw new Error("Storage entry limit exceeded.");
    if (bytes > this.limits.maxTotalBytes) throw new Error("Storage capacity exceeded.");
    this.write(appId, next);
  }

  async delete(appId: string, key: string) {
    const app = this.read(appId);
    if (!Object.hasOwn(app, key)) return false;
    delete app[key];
    this.write(appId, app);
    return true;
  }

  async keys(appId: string) {
    return Object.keys(this.read(appId)).sort();
  }
}
