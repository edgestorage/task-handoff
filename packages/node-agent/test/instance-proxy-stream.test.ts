import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import Fastify from "fastify";
import { createInstanceProxyMetrics, registerInstanceProxyRoutes } from "../src/instances/proxy-routes.ts";

async function startProxy(context: TestContext, instanceBase: string, fetchImpl = fetch) {
  const app = Fastify();
  const metrics = createInstanceProxyMetrics();
  registerInstanceProxyRoutes(app, {
    fetchImpl,
    metrics,
    instanceBase: () => instanceBase,
    syncModelEnvironment: async () => undefined,
    diagnostic: () => undefined,
  });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  context.after(() => app.close());
  const request = (range: string) => fetch(`${origin}/api/node-agent/instances/inst_test/proxy/stream`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      method: "GET",
      path: "/api/ai-sessions/ais_test/runtime-files/content?path=video.mp4",
      headers: { range },
    }),
  });
  return { metrics, request };
}

test("switching video ranges cancels only the open stream and serves the next range", { timeout: 5000 }, async (context) => {
  const closed = Promise.withResolvers<void>();
  const upstream = createServer((request, response) => {
    const initial = request.headers.range === "bytes=0-";
    if (!initial && request.headers.range !== "bytes=4-7") {
      response.writeHead(416).end();
      return;
    }
    response.writeHead(206, {
      "content-type": "video/mp4",
      "content-range": initial ? "bytes 0-7/8" : "bytes 4-7/8",
      "content-length": initial ? 8 : 4,
    });
    if (initial) {
      response.once("close", closed.resolve);
      response.write("head");
    } else {
      response.end("tail");
    }
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  context.after(() => {
    upstream.close();
    upstream.closeAllConnections();
  });
  const { port } = upstream.address() as AddressInfo;
  const { metrics, request } = await startProxy(context, `http://127.0.0.1:${port}`);
  const first = await request("bytes=0-");
  assert.equal(first.status, 206);
  const reader = first.body!.getReader();
  assert.equal(Buffer.from((await reader.read()).value!).toString(), "head");
  await reader.cancel();
  const next = await request("bytes=4-7");
  assert.equal(next.status, 206);
  assert.equal(next.headers.get("content-range"), "bytes 4-7/8");
  assert.equal(await next.text(), "tail");
  await closed.promise;
  assert.equal(metrics.aborted, 1);
  assert.equal(metrics.completed, 1);
  assert.equal(metrics.active, 0);
});

test("an upstream read error fails only its response and a completed response is not aborted", { timeout: 5000 }, async (context) => {
  let completedSignal: AbortSignal | null | undefined;
  const { metrics, request } = await startProxy(context, "http://instance.test", async (_url, init) => {
    if (new Headers(init?.headers).get("range") === "bytes=0-") {
      return new Response(new ReadableStream({
        start(controller) { controller.error(new Error("upstream read failed")); },
      }));
    }
    completedSignal = init?.signal;
    return new Response("tail", { status: 206 });
  });
  const failed = await request("bytes=0-");
  assert.equal(failed.status, 500);
  await failed.body?.cancel();
  const next = await request("bytes=4-7");
  assert.equal(await next.text(), "tail");
  assert.equal(completedSignal?.aborted, false);
  assert.equal(metrics.aborted, 1);
  assert.equal(metrics.completed, 1);
  assert.equal(metrics.active, 0);
});
