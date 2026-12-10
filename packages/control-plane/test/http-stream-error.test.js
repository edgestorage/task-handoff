import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { createControlPlaneApp } from "../src/control-plane/http/server.ts";

async function createApp(context) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-stream-error-"));
  const app = await createControlPlaneApp({
    dataDir,
    logger: false,
    staticDir: path.join(dataDir, "missing-ui"),
    auth: { mode: "disabled" },
    cloudConnectivityEnabled: false,
  });
  context.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return app;
}

test("a failed binary stream before headers are sent returns the normal JSON error", async (context) => {
  const app = await createApp(context);
  app.get("/api/test-stream", async (_request, reply) => {
    const source = Readable.from((async function* () {
      throw new Error("Upstream stream failed");
    })());
    return reply.type("image/png").headers({
      "content-disposition": "attachment; filename=tool.png",
      "content-encoding": "gzip",
      "content-length": 128,
    }).send(source);
  });

  const response = await app.inject({ url: "/api/test-stream" });
  assert.equal(response.statusCode, 500);
  assert.match(response.headers["content-type"], /^application\/json\b/);
  assert.equal(response.headers["content-disposition"], undefined);
  assert.equal(response.headers["content-encoding"], undefined);
  assert.equal(Number(response.headers["content-length"]), response.rawPayload.length);
  assert.equal(response.json().error.code, "CONTROL_PLANE_INTERNAL_ERROR");
});

test("a failure after the binary response has started closes only that response", async (context) => {
  const app = await createApp(context);
  app.get("/api/test-stream", async (_request, reply) => {
    reply.raw.writeHead(200, { "content-type": "image/png" });
    reply.raw.write(Buffer.from("partial image"));
    throw new Error("Upstream stream failed");
  });

  await assert.rejects(app.inject({ url: "/api/test-stream" }), { code: "LIGHT_ECONNRESET" });
  const health = await app.inject({ url: "/api/health" });
  assert.equal(health.statusCode, 200);
  assert.equal(health.json().data.ok, true);
});
