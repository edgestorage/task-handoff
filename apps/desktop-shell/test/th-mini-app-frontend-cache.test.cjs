const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createThMiniAppFrontendCache, cacheKeyId } = require("../src/th-mini-app-frontend-cache.cjs");

function digest(bytes) {
  return `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}`;
}

function key(value = "a") {
  return {
    instanceId: "ins_1",
    appId: "mia_1",
    revision: 1,
    digest: `sha256:${value.repeat(64)}`,
  };
}

function packageData() {
  const files = [
    { path: "index.html", bytes: Buffer.from("<!doctype html><div id=app></div>") },
    { path: "assets/app.js", bytes: Buffer.from("document.querySelector('#app').textContent = 'ready';") },
  ].map((file) => ({ ...file, digest: digest(file.bytes) }));
  return {
    files,
    delivery: {
      ref: {
        kind: "frontend",
        digest: key().digest,
        sizeBytes: files.reduce((total, file) => total + file.bytes.byteLength, 0),
        fileCount: files.length,
      },
      entry: "index.html",
      files: files.map((file) => ({ path: file.path, sizeBytes: file.bytes.byteLength, digest: file.digest })),
    },
  };
}

async function withCache(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "task-handoff-th-mini-app-cache-"));
  try {
    return await run(createThMiniAppFrontendCache({ root }), root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("desktop frontend cache writes atomically and serves verified package files", async () => {
  await withCache(async (cache) => {
    const data = packageData();
    const token = await cache.beginWrite(key(), data.delivery);
    for (const file of data.files) await cache.writeFile(token, file.path, file.bytes);
    await cache.commitWrite(token);

    const metadata = await cache.read(key());
    assert.equal(metadata.delivery.entry, "index.html");
    assert.deepEqual(Buffer.from(await cache.readFile(key(), "assets/app.js")), data.files[1].bytes);
    assert.equal(await cache.readFile(key("c"), "assets/app.js"), undefined);
    assert.equal(await cache.read(key("c")), undefined);

    await cache.remove(key());
    assert.equal(await cache.read(key()), undefined);
  });
});

test("desktop frontend cache rejects incomplete writes and path escapes", async () => {
  await withCache(async (cache) => {
    const data = packageData();
    const token = await cache.beginWrite(key(), data.delivery);
    await cache.writeFile(token, data.files[0].path, data.files[0].bytes);
    await assert.rejects(cache.writeFile(token, "../escape.js", Buffer.from("escape")), /escapes|not part/);
    await assert.rejects(cache.commitWrite(token), /incomplete/);
    assert.equal(await cache.read(key()), undefined);
  });
});

test("desktop frontend cache rejects bytes that do not match the delivery digest", async () => {
  await withCache(async (cache) => {
    const data = packageData();
    const token = await cache.beginWrite(key(), data.delivery);
    const corrupted = Buffer.from(data.files[0].bytes);
    corrupted[0] ^= 1;
    await assert.rejects(
      cache.writeFile(token, data.files[0].path, corrupted),
      /digest/,
    );
  });
});

test("desktop frontend cache aborts writes without publishing metadata", async () => {
  await withCache(async (cache) => {
    const data = packageData();
    const token = await cache.beginWrite(key(), data.delivery);
    await cache.writeFile(token, data.files[0].path, data.files[0].bytes);
    await cache.abortWrite(token);
    assert.equal(await cache.read(key()), undefined);
  });
});

test("desktop frontend cache clear removes every package", async () => {
  await withCache(async (cache) => {
    const data = packageData();
    const token = await cache.beginWrite(key(), data.delivery);
    for (const file of data.files) await cache.writeFile(token, file.path, file.bytes);
    await cache.commitWrite(token);
    await cache.clear();
    assert.equal(await cache.read(key()), undefined);
  });
});

test("desktop frontend cache removes an incompatible metadata version instead of returning a hit", async () => {
  await withCache(async (cache, root) => {
    const data = packageData();
    const token = await cache.beginWrite(key(), data.delivery);
    for (const file of data.files) await cache.writeFile(token, file.path, file.bytes);
    await cache.commitWrite(token);

    const metadataPath = path.join(root, cacheKeyId(key()), "metadata.json");
    const metadata = JSON.parse(await fs.readFile(metadataPath, "utf8"));
    metadata.version = 1;
    await fs.writeFile(metadataPath, JSON.stringify(metadata));

    assert.equal(await cache.read(key()), undefined);
    await assert.rejects(fs.readFile(metadataPath, "utf8"), { code: "ENOENT" });
  });
});
