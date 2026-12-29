import assert from "node:assert/strict";
import test from "node:test";
import {
  TH_MINI_APP_SDK_CHANNEL,
  TH_MINI_APP_SDK_CHANNEL_VERSION,
  ThMiniAppSdkRequestSchema,
  type ThMiniAppBackendStatus,
  type ThMiniAppSdkRequest,
} from "@task-handoff/th-mini-app-protocol";
import {
  ThMiniAppSdkError,
  createMessagePortThMiniAppTransport,
  createThMiniAppSdk,
  installThMiniAppSdk,
  type ThMiniAppSdkTransport,
} from "../src/index.ts";

const status: ThMiniAppBackendStatus = {
  available: true,
  methods: [
    {
      id: "items.list",
      inputSchema: {
        type: "object",
        properties: { limit: { type: "integer", minimum: 1 } },
        required: ["limit"],
        additionalProperties: false,
      },
      outputSchema: {
        type: "object",
        properties: { items: { type: "array", items: { type: "string" } } },
        required: ["items"],
        additionalProperties: false,
      },
      effect: "read",
      capabilities: ["storage"],
      idempotent: true,
      timeoutMs: 10_000,
      maxOutputBytes: 1024 * 1024,
    },
  ],
  capabilities: [{ capability: "storage", available: true }],
};

function fakeTransport(handler: (request: ThMiniAppSdkRequest) => Promise<unknown> | unknown) {
  const requests: ThMiniAppSdkRequest[] = [];
  const cancelled: string[] = [];
  const transport: ThMiniAppSdkTransport = {
    async request(request) {
      requests.push(request);
      return await handler(request);
    },
    cancel(requestId) {
      cancelled.push(requestId);
    },
  };
  return { transport, requests, cancelled };
}

function successResponse(request: ThMiniAppSdkRequest, result: unknown) {
  return {
    channel: TH_MINI_APP_SDK_CHANNEL,
    version: TH_MINI_APP_SDK_CHANNEL_VERSION,
    type: "response",
    requestId: request.requestId,
    ok: true,
    result,
  };
}

test("SDK installs a single read-only thapp global", () => {
  const target: Record<string, unknown> = {};
  const sdk = createThMiniAppSdk({ catalog: status });
  installThMiniAppSdk(target, sdk);
  assert.deepEqual(Object.getOwnPropertyNames(target), ["thapp"]);
  assert.equal(target.thapp, sdk);
  assert.equal(Reflect.set(target, "thapp", null), false);
});

test("SDK exposes only the injected method and capability catalog", async () => {
  const fake = fakeTransport((request) => successResponse(request, { items: ["a"] }));
  const sdk = createThMiniAppSdk({ transport: fake.transport, catalog: status, requestIdFactory: () => "request-1" });
  assert.equal(sdk.available, true);
  assert.equal(sdk.backend.hasMethod("items.list"), true);
  assert.equal(sdk.backend.hasMethod("scripts.execute"), false);
  assert.equal("scripts" in sdk.backend, false);
  const result = await sdk.backend.invoke<{ items: string[] }>("items.list", { limit: 2 });
  assert.deepEqual(result, { items: ["a"] });
  assert.equal(fake.requests.length, 1);
  assert.equal(fake.requests[0]?.operation, "backend.invoke");
  assert.equal(JSON.stringify(fake.requests[0]).includes("provider"), false);
  assert.equal(JSON.stringify(fake.requests[0]).includes("contextId"), false);
  assert.equal(JSON.stringify(fake.requests[0]).includes("serviceCode"), false);
});

test("SDK rejects unknown methods and invalid inputs before reaching the transport", async () => {
  const fake = fakeTransport((request) => successResponse(request, { items: [] }));
  const sdk = createThMiniAppSdk({ transport: fake.transport, catalog: status });
  await assert.rejects(
    sdk.backend.invoke("admin.deleteAll", {}),
    (error: unknown) => error instanceof ThMiniAppSdkError && error.code === "method_not_found",
  );
  await assert.rejects(
    sdk.backend.invoke("items.list", { limit: 0 }),
    (error: unknown) => error instanceof ThMiniAppSdkError && error.code === "input_invalid",
  );
  await assert.rejects(
    sdk.backend.invoke("items.list", { limit: 1 }, { providerId: "remote" } as never),
    (error: unknown) => error instanceof ThMiniAppSdkError && error.code === "input_invalid",
  );
  assert.equal(fake.requests.length, 0);
});

test("SDK validates host output and never leaks unvalidated data", async () => {
  const fake = fakeTransport((request) => successResponse(request, { items: [1] }));
  const sdk = createThMiniAppSdk({ transport: fake.transport, catalog: status });
  await assert.rejects(
    sdk.backend.invoke("items.list", { limit: 1 }),
    (error: unknown) => error instanceof ThMiniAppSdkError && error.code === "output_invalid",
  );
});

test("SDK works as a static deployment with no host", async () => {
  const sdk = createThMiniAppSdk({ catalog: status });
  assert.equal(sdk.available, false);
  assert.equal(sdk.backend.available, false);
  assert.deepEqual(sdk.capabilities, []);
  await assert.rejects(
    sdk.backend.invoke("items.list", { limit: 1 }),
    (error: unknown) => error instanceof ThMiniAppSdkError && error.code === "transport_unavailable",
  );
});

test("SDK cancellation informs the host transport", async () => {
  const controller = new AbortController();
  const fake = fakeTransport(() => new Promise((_resolve, reject) => {
    controller.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
  }));
  const sdk = createThMiniAppSdk({ transport: fake.transport, catalog: status, requestIdFactory: () => "cancel-request" });
  const invocation = sdk.backend.invoke("items.list", { limit: 1 }, { signal: controller.signal });
  controller.abort();
  await assert.rejects(invocation, (error: unknown) => error instanceof ThMiniAppSdkError && error.code === "cancelled");
  assert.deepEqual(fake.cancelled, ["cancel-request"]);
});

test("SDK transport errors remain structured and are never retried automatically", async () => {
  let calls = 0;
  const fake = fakeTransport(() => {
    calls += 1;
    throw new Error("transport offline");
  });
  const sdk = createThMiniAppSdk({ transport: fake.transport, catalog: status });
  await assert.rejects(
    sdk.backend.invoke("items.list", { limit: 1 }, { clientRequestId: "retry-safe" }),
    (error: unknown) => error instanceof ThMiniAppSdkError && error.code === "transport_unavailable",
  );
  assert.equal(calls, 1);
});

test("MessagePort transport uses the shared SDK wire contract", async () => {
  const channel = new MessageChannel();
  channel.port1.onmessage = (event) => {
    const request = ThMiniAppSdkRequestSchema.parse(event.data);
    channel.port1.postMessage(successResponse(request, { items: ["port"] }));
  };
  const sdk = createThMiniAppSdk({ transport: createMessagePortThMiniAppTransport(channel.port2), catalog: status });
  const result = await sdk.backend.invoke<{ items: string[] }>("items.list", { limit: 1 });
  assert.deepEqual(result, { items: ["port"] });
  sdk.dispose();
  channel.port1.close();
});
