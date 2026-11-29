import assert from "node:assert/strict";
import test from "node:test";
import { sha256Hex } from "@task-handoff/protocol/crypto";
import {
  createThMiniAppFrontendLoader,
  ThMiniAppFrontendLoadError,
} from "../src/apps/control-plane/instance-detail/thMiniAppFrontendLoader.ts";
import {
  createNoopThMiniAppFrontendCache,
  thMiniAppFrontendCacheId,
} from "../src/apps/control-plane/instance-detail/thMiniAppFrontendCache.ts";

const encoder = new TextEncoder();

function digest(bytes) {
  return `sha256:${sha256Hex(bytes)}`;
}

function key(revision = 1, value = "a") {
  return {
    instanceId: "ins_1",
    appId: "mia_1",
    revision,
    digest: `sha256:${value.repeat(64)}`,
  };
}

function packageData(fileCount = 2) {
  const files = Array.from({ length: fileCount }, (_, index) => {
    const path = index === 0 ? "index.html" : `assets/file-${index}.js`;
    const bytes = encoder.encode(index === 0 ? "<!doctype html><div id=app></div>" : `console.log(${index});`);
    return { path, bytes, meta: { path, sizeBytes: bytes.byteLength, digest: digest(bytes) } };
  });
  const ref = {
    kind: "frontend",
    digest: key().digest,
    sizeBytes: files.reduce((total, file) => total + file.bytes.byteLength, 0),
    fileCount: files.length,
  };
  return {
    files,
    delivery: { ref, entry: "index.html", files: files.map((file) => file.meta) },
  };
}

class MemoryCache {
  constructor() {
    this.packages = new Map();
    this.writes = new Map();
    this.failWrites = false;
  }

  seed(cacheKey, data) {
    this.packages.set(thMiniAppFrontendCacheId(cacheKey), {
      delivery: data.delivery,
      files: new Map(data.files.map((file) => [file.path, file.bytes])),
    });
  }

  async read(cacheKey) {
    const value = this.packages.get(thMiniAppFrontendCacheId(cacheKey));
    return value ? { delivery: value.delivery } : undefined;
  }

  async readFile(cacheKey, path) {
    return this.packages.get(thMiniAppFrontendCacheId(cacheKey))?.files.get(path);
  }

  async beginWrite(cacheKey, delivery) {
    if (this.failWrites) throw new Error("cache write failed");
    const token = `write-${this.writes.size}`;
    this.writes.set(token, { cacheKey, delivery, files: new Map() });
    return token;
  }

  async writeFile(token, path, bytes) {
    this.writes.get(token)?.files.set(path, bytes);
  }

  async commitWrite(token) {
    const write = this.writes.get(token);
    if (!write) return;
    this.packages.set(thMiniAppFrontendCacheId(write.cacheKey), {
      delivery: write.delivery,
      files: write.files,
    });
    this.writes.delete(token);
  }

  async abortWrite(token) {
    this.writes.delete(token);
  }

  async remove(cacheKey) {
    this.packages.delete(thMiniAppFrontendCacheId(cacheKey));
  }

  async clear() {
    this.packages.clear();
    this.writes.clear();
  }
}

function apiFor(data, options = {}) {
  const calls = { frontend: 0, files: 0, active: 0, maxActive: 0 };
  return {
    calls,
    api: {
      async frontend() {
        calls.frontend += 1;
        if (options.frontendDelay) await new Promise((resolve) => setTimeout(resolve, options.frontendDelay));
        return data.delivery;
      },
      async frontendFile(_instanceId, _appId, path) {
        calls.files += 1;
        calls.active += 1;
        calls.maxActive = Math.max(calls.maxActive, calls.active);
        try {
          if (options.fileDelay) await new Promise((resolve) => setTimeout(resolve, options.fileDelay));
          const file = data.files.find((entry) => entry.path === path);
          return { body: options.tamperPath === path ? encoder.encode("tampered") : file.bytes };
        } finally {
          calls.active -= 1;
        }
      },
    },
  };
}

test("th-mini-app frontend loader reuses a verified cache hit without network access", async () => {
  const data = packageData();
  const cache = new MemoryCache();
  cache.seed(key(), data);
  const loader = createThMiniAppFrontendLoader({
    cache,
    api: {
      async frontend() { throw new Error("frontend must not be requested"); },
      async frontendFile() { throw new Error("frontendFile must not be requested"); },
    },
  });

  const loaded = await loader.load(key());
  assert.equal(loaded.delivery.entry, "index.html");
  assert.deepEqual(loaded.files.map((file) => file.path), data.files.map((file) => file.path));
});

test("th-mini-app frontend loader downloads, verifies and persists a cache miss", async () => {
  const data = packageData();
  const cache = new MemoryCache();
  const { api, calls } = apiFor(data);
  const loader = createThMiniAppFrontendLoader({ cache, api });

  const loaded = await loader.load(key());
  assert.equal(loaded.files.length, data.files.length);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(calls.frontend, 1);
  assert.equal(calls.files, data.files.length);
  assert.ok(cache.packages.has(thMiniAppFrontendCacheId(key())));

  const cached = await loader.load(key());
  assert.deepEqual(cached.files.map((file) => file.path), data.files.map((file) => file.path));
  assert.equal(calls.frontend, 1);
  assert.equal(calls.files, data.files.length);
});

test("th-mini-app frontend loader coalesces concurrent opens and bounds file downloads", async () => {
  const data = packageData(12);
  const { api, calls } = apiFor(data, { frontendDelay: 5, fileDelay: 5 });
  const loader = createThMiniAppFrontendLoader({ cache: createNoopThMiniAppFrontendCache(), api, downloadConcurrency: 4 });

  const [first, second] = await Promise.all([loader.load(key()), loader.load(key())]);
  assert.equal(calls.frontend, 1);
  assert.equal(calls.files, data.files.length);
  assert.ok(calls.maxActive <= 4, `expected at most 4 active downloads, saw ${calls.maxActive}`);
  assert.deepEqual(first.files.map((file) => file.path), second.files.map((file) => file.path));
});

test("th-mini-app frontend loader rejects tampered files without writing the cache", async () => {
  const data = packageData();
  const cache = new MemoryCache();
  const { api } = apiFor(data, { tamperPath: "assets/file-1.js" });
  const loader = createThMiniAppFrontendLoader({ cache, api });

  await assert.rejects(
    loader.load(key()),
    (error) => error instanceof ThMiniAppFrontendLoadError
      && error.code === "file_integrity"
      && error.path === "assets/file-1.js",
  );
  assert.equal(cache.packages.size, 0);
});

test("th-mini-app frontend loader invalidates an incomplete cache entry and redownloads it", async () => {
  const data = packageData();
  const cache = new MemoryCache();
  cache.seed(key(), data);
  cache.packages.get(thMiniAppFrontendCacheId(key())).files.delete("assets/file-1.js");
  const { api, calls } = apiFor(data);
  const loader = createThMiniAppFrontendLoader({ cache, api });

  const loaded = await loader.load(key());
  assert.equal(loaded.files.length, data.files.length);
  assert.equal(calls.frontend, 1);
  assert.equal(calls.files, data.files.length);
});

test("th-mini-app frontend loader rejects a same-size corrupted cache file and redownloads it", async () => {
  const data = packageData();
  const cache = new MemoryCache();
  cache.seed(key(), data);
  const corrupted = new Uint8Array(data.files[1].bytes);
  corrupted[0] ^= 1;
  cache.packages.get(thMiniAppFrontendCacheId(key())).files.set("assets/file-1.js", corrupted);
  const { api, calls } = apiFor(data);
  const loader = createThMiniAppFrontendLoader({ cache, api });

  const loaded = await loader.load(key());
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(calls.files, data.files.length);
  assert.equal(cache.packages.get(thMiniAppFrontendCacheId(key())).delivery.entry, "index.html");
  assert.deepEqual(loaded.files[1].bytes, data.files[1].bytes);
});

test("th-mini-app frontend loader keeps rendering when cache persistence fails", async () => {
  const data = packageData();
  const cache = new MemoryCache();
  cache.failWrites = true;
  const { api } = apiFor(data);
  const cacheErrors = [];
  const loader = createThMiniAppFrontendLoader({ cache, api, onCacheError: (error) => cacheErrors.push(error) });

  const loaded = await loader.load(key());
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(loaded.files.length, data.files.length);
  assert.equal(cacheErrors.length, 1);
});

test("th-mini-app frontend loader keeps a shared load alive until the last consumer aborts", async () => {
  const data = packageData();
  const { api } = apiFor(data, { frontendDelay: 20, fileDelay: 10 });
  const loader = createThMiniAppFrontendLoader({ cache: createNoopThMiniAppFrontendCache(), api });
  const aborted = new AbortController();
  const active = new AbortController();

  const first = loader.load(key(), aborted.signal);
  const second = loader.load(key(), active.signal);
  aborted.abort();
  await assert.rejects(first, (error) => error?.name === "AbortError");
  const loaded = await second;
  assert.equal(loaded.files.length, data.files.length);
});

test("th-mini-app frontend loader clear waits for an in-flight cache write", async () => {
  const data = packageData();
  let allowWrite;
  let markWriteStarted;
  const writeStarted = new Promise((resolve) => { markWriteStarted = resolve; });
  const writeGate = new Promise((resolve) => { allowWrite = resolve; });
  class SlowMemoryCache extends MemoryCache {
    async writeFile(token, path, bytes) {
      markWriteStarted();
      await writeGate;
      await super.writeFile(token, path, bytes);
    }
  }
  const cache = new SlowMemoryCache();
  const { api } = apiFor(data);
  const loader = createThMiniAppFrontendLoader({ cache, api });

  const loaded = await loader.load(key());
  await writeStarted;
  const clearing = loader.clear();
  allowWrite();
  await clearing;

  assert.equal(loaded.files.length, data.files.length);
  assert.equal(cache.packages.size, 0);
  assert.equal(cache.writes.size, 0);
});
