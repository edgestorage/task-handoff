const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const CACHE_VERSION = 2;
const METADATA_FILE = "metadata.json";
const WRITES_DIRECTORY = ".writes";
const DEFAULT_MAX_BYTES = 1024 * 1024 * 1024;
const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;

function assertKey(key) {
  if (!key || typeof key !== "object") throw new Error("TH Mini App cache key is required.");
  for (const field of ["instanceId", "appId", "digest"]) {
    if (typeof key[field] !== "string" || !key[field].trim() || key[field].length > 512) {
      throw new Error(`TH Mini App cache key ${field} is invalid.`);
    }
  }
  if (!Number.isInteger(key.revision) || key.revision < 1) throw new Error("TH Mini App cache revision is invalid.");
  if (!DIGEST_PATTERN.test(key.digest)) throw new Error("TH Mini App cache digest is invalid.");
}

function sameKey(left, right) {
  return left.instanceId === right.instanceId
    && left.appId === right.appId
    && left.revision === right.revision
    && left.digest === right.digest;
}

function assertSafeRelativePath(value) {
  if (typeof value !== "string" || !value || value.length > 4096 || value.includes("\\") || value.includes("\0")) {
    throw new Error("TH Mini App cache path is invalid.");
  }
  const segments = value.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === ".." || /[\u0000-\u001f]/.test(segment))) {
    throw new Error("TH Mini App cache path escapes the package directory.");
  }
}

function assertDelivery(delivery, key) {
  if (!delivery || typeof delivery !== "object" || !delivery.ref || !Array.isArray(delivery.files)) {
    throw new Error("TH Mini App cache delivery is invalid.");
  }
  if (delivery.ref.kind !== "frontend" || delivery.ref.digest !== key.digest) {
    throw new Error("TH Mini App cache delivery does not match the cache key.");
  }
  assertSafeRelativePath(delivery.entry);
  const paths = new Set();
  let totalBytes = 0;
  for (const file of delivery.files) {
    if (!file || typeof file !== "object") throw new Error("TH Mini App cache file metadata is invalid.");
    assertSafeRelativePath(file.path);
    if (paths.has(file.path)) throw new Error("TH Mini App cache delivery contains a duplicate file path.");
    if (!Number.isInteger(file.sizeBytes) || file.sizeBytes < 0 || !DIGEST_PATTERN.test(file.digest || "")) {
      throw new Error("TH Mini App cache file metadata is invalid.");
    }
    paths.add(file.path);
    totalBytes += file.sizeBytes;
  }
  if (!paths.has(delivery.entry)) throw new Error("TH Mini App cache delivery entry is missing.");
  if (delivery.ref.fileCount !== delivery.files.length || delivery.ref.sizeBytes !== totalBytes) {
    throw new Error("TH Mini App cache delivery is incomplete.");
  }
  return new Map(delivery.files.map((file) => [file.path, file]));
}

function cacheKeyId(key) {
  return crypto.createHash("sha256")
    .update(`${key.instanceId}\0${key.appId}\0${key.revision}\0${key.digest}`)
    .digest("hex");
}

function resolveInside(root, relativePath) {
  assertSafeRelativePath(relativePath);
  const target = path.resolve(root, ...relativePath.split("/"));
  const prefix = `${path.resolve(root)}${path.sep}`;
  if (!target.startsWith(prefix)) throw new Error("TH Mini App cache path escapes the package directory.");
  return target;
}

function byteBuffer(value) {
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  throw new Error("TH Mini App cache file bytes are invalid.");
}

function createThMiniAppFrontendCache(options) {
  if (!options || typeof options.root !== "string" || !options.root) throw new Error("TH Mini App cache root is required.");
  const root = path.resolve(options.root);
  const writesRoot = path.join(root, WRITES_DIRECTORY);
  const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : DEFAULT_MAX_BYTES;
  const writes = new Map();
  let initialized;

  async function initialize() {
    initialized ||= (async () => {
      await fs.mkdir(root, { recursive: true });
      await fs.rm(writesRoot, { recursive: true, force: true });
      await fs.mkdir(writesRoot, { recursive: true });
    })();
    return initialized;
  }

  function packageDirectory(key) {
    return path.join(root, cacheKeyId(key));
  }

  function metadataPath(directory) {
    return path.join(directory, METADATA_FILE);
  }

  async function discardPackage(directory) {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }

  async function readMetadata(directory, key) {
    let source;
    try {
      source = await fs.readFile(metadataPath(directory), "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return undefined;
      throw error;
    }
    let metadata;
    try {
      metadata = JSON.parse(source);
    } catch {
      await discardPackage(directory);
      return undefined;
    }
    try {
      if (!metadata || metadata.version !== CACHE_VERSION || metadata.id !== cacheKeyId(key)) throw new Error("incompatible");
      assertKey(metadata.key);
      if (!sameKey(metadata.key, key)) throw new Error("incompatible");
      return { metadata, expectedFiles: assertDelivery(metadata.delivery, key) };
    } catch {
      await discardPackage(directory);
      return undefined;
    }
  }

  async function touch(directory) {
    try {
      const stats = await fs.stat(directory);
      if (Date.now() - stats.mtimeMs < 5 * 60_000) return;
      const now = new Date();
      await fs.utimes(directory, now, now);
    } catch {
      // Cache access timestamps are best effort.
    }
  }

  async function prune() {
    const entries = await fs.readdir(root, { withFileTypes: true });
    const packages = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === WRITES_DIRECTORY) continue;
      const directory = path.join(root, entry.name);
      try {
        const metadata = JSON.parse(await fs.readFile(metadataPath(directory), "utf8"));
        if (!metadata || metadata.version !== CACHE_VERSION || !metadata.key || typeof metadata.delivery?.ref?.sizeBytes !== "number") continue;
        const stats = await fs.stat(directory);
        packages.push({ directory, sizeBytes: metadata.delivery.ref.sizeBytes, mtimeMs: stats.mtimeMs });
      } catch {
        // A broken cache entry is ignored by reads and left for explicit cleanup.
      }
    }
    packages.sort((left, right) => left.mtimeMs - right.mtimeMs);
    let totalBytes = packages.reduce((total, entry) => total + entry.sizeBytes, 0);
    for (const entry of packages) {
      if (totalBytes <= maxBytes) break;
      await fs.rm(entry.directory, { recursive: true, force: true });
      totalBytes -= entry.sizeBytes;
    }
  }

  return {
    async read(key) {
      assertKey(key);
      await initialize();
      const directory = packageDirectory(key);
      const value = await readMetadata(directory, key);
      if (!value) return undefined;
      void touch(directory);
      return { delivery: value.metadata.delivery };
    },

    async readFile(key, relativePath) {
      assertKey(key);
      await initialize();
      const target = resolveInside(packageDirectory(key), relativePath);
      try {
        const stats = await fs.lstat(target);
        if (!stats.isFile() || stats.isSymbolicLink()) return undefined;
        return new Uint8Array(await fs.readFile(target));
      } catch (error) {
        if (error?.code === "ENOENT") return undefined;
        throw error;
      }
    },

    async beginWrite(key, delivery) {
      assertKey(key);
      const expectedFiles = assertDelivery(delivery, key);
      if (delivery.ref.sizeBytes > maxBytes) throw new Error("The th-mini-app frontend package exceeds the desktop cache budget.");
      await initialize();
      const writeId = crypto.randomUUID();
      const temporaryDirectory = path.join(writesRoot, writeId);
      await fs.mkdir(temporaryDirectory, { recursive: true });
      writes.set(writeId, {
        key,
        delivery,
        expectedFiles,
        writtenPaths: new Set(),
        temporaryDirectory,
      });
      return writeId;
    },

    async writeFile(writeId, relativePath, bytes) {
      const write = writes.get(writeId);
      if (!write) throw new Error("TH Mini App cache write is not active.");
      const expected = write.expectedFiles.get(relativePath);
      if (!expected) throw new Error("TH Mini App cache file is not part of the package.");
      const buffer = byteBuffer(bytes);
      if (buffer.byteLength !== expected.sizeBytes) throw new Error("TH Mini App cache file size does not match the delivery.");
      const digest = `sha256:${crypto.createHash("sha256").update(buffer).digest("hex")}`;
      if (digest !== expected.digest) throw new Error("TH Mini App cache file digest does not match the delivery.");
      const target = resolveInside(write.temporaryDirectory, relativePath);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, buffer);
      write.writtenPaths.add(relativePath);
    },

    async commitWrite(writeId) {
      const write = writes.get(writeId);
      if (!write) throw new Error("TH Mini App cache write is not active.");
      if (write.writtenPaths.size !== write.expectedFiles.size) {
        await fs.rm(write.temporaryDirectory, { recursive: true, force: true });
        writes.delete(writeId);
        throw new Error("TH Mini App cache package is incomplete.");
      }
      await fs.writeFile(metadataPath(write.temporaryDirectory), JSON.stringify({
        version: CACHE_VERSION,
        id: cacheKeyId(write.key),
        key: write.key,
        delivery: write.delivery,
        createdAt: new Date().toISOString(),
      }));
      const target = packageDirectory(write.key);
      await fs.rm(target, { recursive: true, force: true });
      await fs.rename(write.temporaryDirectory, target);
      writes.delete(writeId);
      void prune().catch(() => undefined);
    },

    async abortWrite(writeId) {
      const write = writes.get(writeId);
      if (!write) return;
      writes.delete(writeId);
      await fs.rm(write.temporaryDirectory, { recursive: true, force: true });
    },

    async remove(key) {
      assertKey(key);
      await initialize();
      await fs.rm(packageDirectory(key), { recursive: true, force: true });
    },

    async clear() {
      writes.clear();
      await fs.rm(root, { recursive: true, force: true });
      initialized = undefined;
      await initialize();
    },
  };
}

module.exports = { createThMiniAppFrontendCache, cacheKeyId };
