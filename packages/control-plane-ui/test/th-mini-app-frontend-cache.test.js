import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { sha256Hex } from "@task-handoff/protocol/crypto";
import { createWebThMiniAppFrontendCache } from "../src/apps/control-plane/instance-detail/thMiniAppFrontendCache.ts";

const encoder = new TextEncoder();

function digest(bytes) {
  return `sha256:${sha256Hex(bytes)}`;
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
    { path: "index.html", bytes: encoder.encode("<!doctype html><div id=app></div>") },
    { path: "assets/app.js", bytes: encoder.encode("document.querySelector('#app').textContent = 'ready';") },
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

function cache() {
  return createWebThMiniAppFrontendCache({ databaseName: `th-mini-app-cache-test-${randomUUID()}` });
}

test("Web frontend cache persists metadata and files by revision and digest", async () => {
  const store = cache();
  const data = packageData();
  const token = await store.beginWrite(key(), data.delivery);
  for (const file of data.files) await store.writeFile(token, file.path, file.bytes);
  await store.commitWrite(token);

  const metadata = await store.read(key());
  assert.equal(metadata?.delivery.entry, "index.html");
  assert.deepEqual([...(await store.readFile(key(), "assets/app.js"))], [...data.files[1].bytes]);
  assert.equal(await store.readFile(key("c"), "assets/app.js"), undefined);
  assert.equal((await store.read(key("c")))?.delivery.entry, undefined);

  await store.remove(key());
  assert.equal(await store.read(key()), undefined);
  assert.equal(await store.readFile(key(), "index.html"), undefined);
});

test("Web frontend cache does not expose an incomplete package", async () => {
  const store = cache();
  const data = packageData();
  const token = await store.beginWrite(key(), data.delivery);
  await store.writeFile(token, data.files[0].path, data.files[0].bytes);

  await assert.rejects(store.commitWrite(token), /incomplete/);
  assert.equal(await store.read(key()), undefined);
});

test("Web frontend cache clear removes all cached packages", async () => {
  const store = cache();
  const first = packageData();
  const secondTokenKey = key("c");
  const second = packageData();
  second.delivery.ref.digest = secondTokenKey.digest;

  const firstToken = await store.beginWrite(key(), first.delivery);
  for (const file of first.files) await store.writeFile(firstToken, file.path, file.bytes);
  await store.commitWrite(firstToken);

  const secondToken = await store.beginWrite(secondTokenKey, second.delivery);
  for (const file of second.files) await store.writeFile(secondToken, file.path, file.bytes);
  await store.commitWrite(secondToken);

  await store.clear();
  assert.equal(await store.read(key()), undefined);
  assert.equal(await store.read(secondTokenKey), undefined);
});
