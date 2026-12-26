import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { gzipSync } from "node:zlib";
import ky from "ky";
import { createControlPlaneClient } from "@task-handoff/control-plane-client";
import { ApiError } from "../src/api/client.ts";
import { createWebControlPlaneTransport } from "../src/api/sharedClient.ts";

test("a node trust read does not retry an unavailable connection", async () => {
  let requests = 0;
  const transport = createWebControlPlaneTransport(ky.create({
    prefixUrl: "https://example.invalid/api",
    fetch: async () => {
      requests++;
      return Response.json({ error: { code: "UNAVAILABLE", message: "Disconnected" } }, { status: 503 });
    },
  }));
  await assert.rejects(createControlPlaneClient(transport).nodeAdmin.listControlPlaneTrust("node_a"), { status: 503 });
  assert.equal(requests, 1);
});

async function withServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("Web transport downloads non-JSON frontend files with response metadata", async () => {
  const bytes = new Uint8Array([0, 1, 2, 3, 250, 255]);
  let requestHeaders;
  await withServer((request, response) => {
    requestHeaders = request.headers;
    response.writeHead(200, {
      "content-type": "text/javascript; charset=utf-8",
      "content-disposition": "attachment; filename*=UTF-8''app%20bundle.js",
      "x-th-mini-app-file-digest": `sha256:${"a".repeat(64)}`,
    });
    response.end(bytes);
  }, async (origin) => {
    const transport = createWebControlPlaneTransport(ky.create({ prefixUrl: `${origin}/api` }));
    const downloaded = await createControlPlaneClient(transport).thMiniApps.frontendFile(
      "ins_1",
      "app_1",
      "assets/app.js",
      { revision: 7, digest: `sha256:${"a".repeat(64)}` },
    );

    assert.deepEqual([...downloaded.body], [...bytes]);
    assert.equal(downloaded.filename, "app bundle.js");
    assert.equal(downloaded.contentType, "text/javascript; charset=utf-8");
    assert.equal(downloaded.digest, `sha256:${"a".repeat(64)}`);
    assert.match(requestHeaders.accept, /application\/octet-stream/);
  });
});

test("Web transport accepts compressed frontend files and returns the uncompressed bytes", async () => {
  const bytes = new TextEncoder().encode("console.log('compressed frontend');");
  await withServer((_request, response) => {
    response.writeHead(200, {
      "content-type": "text/javascript; charset=utf-8",
      "content-encoding": "gzip",
    });
    response.end(gzipSync(bytes));
  }, async (origin) => {
    const transport = createWebControlPlaneTransport(ky.create({ prefixUrl: `${origin}/api` }));
    const downloaded = await createControlPlaneClient(transport).thMiniApps.frontendFile(
      "ins_1",
      "app_1",
      "assets/app.js",
      { revision: 7, digest: `sha256:${"a".repeat(64)}` },
    );
    assert.deepEqual([...downloaded.body], [...bytes]);
  });
});

test("Web transport preserves structured Control Plane errors for binary downloads", async () => {
  await withServer((_request, response) => {
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({
      error: {
        code: "TH_MINI_APP_NOT_FOUND",
        message: "TH Mini App was not found.",
        retryable: false,
        requestId: "req_1",
      },
    }));
  }, async (origin) => {
    const transport = createWebControlPlaneTransport(ky.create({ prefixUrl: `${origin}/api` }));
    await assert.rejects(
      transport.requestBinary("/api/instances/ins_1/th-mini-apps/missing/frontend/files/index.html"),
      (error) => error instanceof ApiError
        && error.code === "TH_MINI_APP_NOT_FOUND"
        && error.status === 404
        && error.requestId === "req_1",
    );
  });
});
