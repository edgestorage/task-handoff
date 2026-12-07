import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { registerSessionRoutes } from "../src/control-plane/http/session-routes.ts";

test("tool image proxy forwards opaque activity identity and streams bytes or an unavailable response", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const activityId = "provider/call #1";
  const read = (id) => app.inject({ url: `/api/controlled-instances/instance_1/ai-sessions/session_1/turns/turn_1/tool-activity/${encodeURIComponent(id)}/image?path=ignored` });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNiQAAAAASUVORK5CYII=", "base64");
  const calls = [];
  registerSessionRoutes({
    app,
    service: {
      async proxyInstanceHttp(instanceId, route, init) {
        calls.push([instanceId, route, init.method]);
        const response = route.endsWith("/missing/image")
          ? Response.json({ error: { code: "AI_SESSION_TOOL_IMAGE_UNAVAILABLE" } }, { status: 404 })
          : new Response(png, { headers: { "content-type": "image/png", "x-content-type-options": "nosniff" } });
        return { status: response.status, headers: Object.fromEntries(response.headers), body: response.body };
      },
    },
    events: {}, appSessionAggregator: {}, aiSessionAggregator: {}, aiSessionAttachments: {}, aiSessionAttachmentCache: {},
  });
  const response = await read(activityId);
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["content-type"], "image/png");
  assert.equal(response.headers["x-content-type-options"], "nosniff");
  assert.deepEqual(response.rawPayload, png);
  assert.deepEqual(calls, [["instance_1", `/api/ai-sessions/session_1/turns/turn_1/tool-activity/${encodeURIComponent(activityId)}/image`, "GET"]]);
  const missing = await read("missing");
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error.code, "AI_SESSION_TOOL_IMAGE_UNAVAILABLE");
});
