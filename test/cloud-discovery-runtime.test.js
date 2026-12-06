const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  CloudDiscoveryError,
  CloudEndpointResolver,
  parseCloudDiscoveryRecord,
} = require("../shared/cloud-discovery.cjs");

const CONFIG = Object.freeze({
  record: "_cloud.example.test",
  fallbackOrigin: "https://primary.discovery.test",
  allowedHostSuffixes: Object.freeze(["discovery.test"]),
});

function txtResponse(record) {
  return new Response(JSON.stringify({ Answer: [{ type: 16, data: record }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function writeDiscoveryCache(cachePath, fetchedAt, recordText = "v1 primary.discovery.test backup.discovery.test") {
  fs.writeFileSync(cachePath, `${JSON.stringify({
    record: CONFIG.record,
    recordText,
    origins: ["https://primary.discovery.test", "https://backup.discovery.test"],
    fetchedAt,
    lastGoodOrigin: "https://primary.discovery.test",
  }, null, 2)}\n`);
}

test("cloud discovery records accept HTTPS hosts under the configured suffixes", () => {
  assert.deepEqual(parseCloudDiscoveryRecord("v1 primary.discovery.test backup.discovery.test", CONFIG), {
    version: "v1",
    origins: ["https://primary.discovery.test", "https://backup.discovery.test"],
  });
  assert.throws(() => parseCloudDiscoveryRecord("v1 primary.evil.test", CONFIG), CloudDiscoveryError);
  assert.throws(() => parseCloudDiscoveryRecord("v1 192.0.2.10", { allowedHostSuffixes: ["0.2.10"] }), /IP addresses/);
  assert.throws(() => parseCloudDiscoveryRecord("v2 primary.discovery.test", CONFIG), /Unsupported/);
});

test("cloud discovery selects the first healthy TXT endpoint and keeps the full candidate list", async () => {
  const calls = [];
  const resolver = new CloudEndpointResolver({
    config: CONFIG,
    fallbackOrigin: CONFIG.fallbackOrigin,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      calls.push(url.href);
      if (url.hostname === "dns.alidns.com") return txtResponse("v1 primary.discovery.test backup.discovery.test");
      if (url.pathname === "/api/v1/auth/providers") return new Response("", { status: url.hostname.startsWith("primary.") ? 503 : 200 });
      return new Response("", { status: 200 });
    },
  });

  await resolver.initialize();
  assert.equal(resolver.activeOrigin, "https://backup.discovery.test");
  assert.deepEqual(resolver.endpoints, ["https://primary.discovery.test", "https://backup.discovery.test"]);
  assert.equal(resolver.currentSource, "txt");
  assert.ok(calls.includes("https://primary.discovery.test/api/v1/auth/providers"));
  assert.ok(calls.includes("https://backup.discovery.test/api/v1/auth/providers"));
});

test("cloud discovery selects the first successful health response without waiting for slower candidates", { timeout: 1_000 }, async () => {
  let primaryAborted = false;
  const resolver = new CloudEndpointResolver({
    config: CONFIG,
    fallbackOrigin: CONFIG.fallbackOrigin,
    healthTimeoutMs: 5_000,
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === "dns.alidns.com") return txtResponse("v1 primary.discovery.test backup.discovery.test");
      if (url.pathname === "/api/v1/auth/providers" && url.hostname === "primary.discovery.test") {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            primaryAborted = true;
            reject(new Error("aborted"));
          }, { once: true });
        });
      }
      if (url.pathname === "/api/v1/auth/providers" && url.hostname === "backup.discovery.test") {
        return new Response("", { status: 200 });
      }
      return new Response("", { status: 404 });
    },
  });

  await resolver.initialize();
  assert.equal(resolver.activeOrigin, "https://backup.discovery.test");
  assert.equal(primaryAborted, true);
});

test("cloud discovery keeps probing after one candidate fails", async () => {
  const resolver = new CloudEndpointResolver({
    config: CONFIG,
    fallbackOrigin: CONFIG.fallbackOrigin,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname === "dns.alidns.com") return txtResponse("v1 primary.discovery.test backup.discovery.test");
      if (url.pathname === "/api/v1/auth/providers" && url.hostname === "primary.discovery.test") {
        return new Response("", { status: 503 });
      }
      if (url.pathname === "/api/v1/auth/providers" && url.hostname === "backup.discovery.test") {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return new Response("", { status: 200 });
      }
      return new Response("", { status: 404 });
    },
  });

  await resolver.initialize();
  assert.equal(resolver.activeOrigin, "https://backup.discovery.test");
});

test("cloud discovery treats transient HTTP statuses as origin failures", async () => {
  for (const status of [408, 425, 429, 503]) {
    const calls = [];
    const resolver = new CloudEndpointResolver({
      config: CONFIG,
      fallbackOrigin: CONFIG.fallbackOrigin,
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        calls.push(url.href);
        if (url.hostname === "dns.alidns.com") return txtResponse("v1 primary.discovery.test backup.discovery.test");
        if (url.pathname === "/api/v1/auth/providers") return new Response("", { status: 200 });
        if (url.hostname === "primary.discovery.test") return new Response("", { status });
        return new Response("", { status: 200 });
      },
    });

    await resolver.initialize();
    const response = await resolver.request("/api/read", { method: "GET" });
    assert.equal(response.status, 200);
    assert.equal(resolver.activeOrigin, "https://backup.discovery.test");
    assert.ok(calls.includes("https://primary.discovery.test/api/read"));
    assert.ok(calls.includes("https://backup.discovery.test/api/read"));
  }
});

test("cloud discovery marks an unsafe request failed without replaying it", async () => {
  const calls = [];
  const resolver = new CloudEndpointResolver({
    config: CONFIG,
    fallbackOrigin: CONFIG.fallbackOrigin,
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      calls.push(`${init?.method ?? "GET"} ${url.href}`);
      if (url.hostname === "dns.alidns.com") return txtResponse("v1 primary.discovery.test backup.discovery.test");
      if (url.pathname === "/api/v1/auth/providers") return new Response("", { status: 200 });
      if (url.hostname === "primary.discovery.test") return new Response("", { status: 429 });
      return new Response("", { status: 200 });
    },
  });

  await resolver.initialize();
  const response = await resolver.request("/api/write", { method: "POST", body: "{}" });
  assert.equal(response.status, 429);
  assert.equal(resolver.activeOrigin, "https://backup.discovery.test");
  assert.ok(calls.includes("POST https://primary.discovery.test/api/write"));
  assert.equal(calls.includes("POST https://backup.discovery.test/api/write"), false);
});

test("cloud response context retains its source across safe failover and unsafe failures", async (t) => {
  for (const method of ["GET", "POST"]) {
    await t.test(method, async () => {
      const primaryResponse = new Response("unavailable", { status: 503 });
      const backupResponse = Response.json({ data: {} });
      const resolver = new CloudEndpointResolver({
        config: CONFIG,
        fallbackOrigin: CONFIG.fallbackOrigin,
        fetchImpl: async (input) => {
          const url = new URL(String(input));
          if (url.hostname === "dns.alidns.com") return txtResponse("v1 primary.discovery.test backup.discovery.test");
          if (url.pathname === "/api/v1/auth/providers") return Response.json({});
          return url.origin === CONFIG.fallbackOrigin ? primaryResponse : backupResponse;
        },
      });
      const result = await resolver.requestWithOrigin("/api/read", { method });
      assert.equal(result.origin, method === "GET" ? "https://backup.discovery.test" : CONFIG.fallbackOrigin);
      assert.equal(result.response, method === "GET" ? backupResponse : primaryResponse);
      // Selecting another transport later must not change the response's source.
      resolver.markSuccess("https://backup.discovery.test");
      assert.equal(result.origin, method === "GET" ? "https://backup.discovery.test" : CONFIG.fallbackOrigin);
    });
  }
});

test("cloud discovery keeps an origin active for ordinary API rejection", async () => {
  const calls = [];
  const resolver = new CloudEndpointResolver({
    config: CONFIG,
    fallbackOrigin: CONFIG.fallbackOrigin,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      calls.push(url.href);
      if (url.hostname === "dns.alidns.com") return txtResponse("v1 primary.discovery.test backup.discovery.test");
      if (url.pathname === "/api/v1/auth/providers") return new Response("", { status: 200 });
      if (url.hostname === "primary.discovery.test") return new Response("", { status: 401 });
      return new Response("", { status: 200 });
    },
  });

  await resolver.initialize();
  const response = await resolver.request("/api/read", { method: "GET" });
  assert.equal(response.status, 401);
  assert.equal(resolver.activeOrigin, "https://primary.discovery.test");
  assert.equal(calls.includes("https://backup.discovery.test/api/read"), false);
});

test("cloud discovery health checks reject throttling and timeout statuses", async () => {
  for (const status of [408, 425, 429, 503]) {
    const resolver = new CloudEndpointResolver({
      config: CONFIG,
      fallbackOrigin: CONFIG.fallbackOrigin,
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        if (url.hostname === "dns.alidns.com") return txtResponse("v1 primary.discovery.test backup.discovery.test");
        if (url.pathname === "/api/v1/auth/providers" && url.hostname === "primary.discovery.test") return new Response("", { status });
        return new Response("", { status: 200 });
      },
    });

    await resolver.initialize();
    assert.equal(resolver.activeOrigin, "https://backup.discovery.test");
  }
});

test("cloud discovery falls back safely and reuses a validated cache", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-cloud-discovery-"));
  const cachePath = path.join(directory, "cloud-discovery.json");
  const now = Date.parse("2026-10-20T00:00:00Z");
  try {
    const initial = new CloudEndpointResolver({
      config: CONFIG,
      fallbackOrigin: CONFIG.fallbackOrigin,
      cachePath,
      now: () => now,
      fetchImpl: async (input) => new URL(String(input)).hostname === "dns.alidns.com"
        ? txtResponse("v1 backup.discovery.test")
        : new Response("", { status: 200 }),
    });
    await initial.initialize();
    assert.equal(initial.activeOrigin, "https://backup.discovery.test");
    assert.equal(fs.statSync(cachePath).mode & 0o777, 0o600);

    const cached = new CloudEndpointResolver({
      config: CONFIG,
      fallbackOrigin: CONFIG.fallbackOrigin,
      cachePath,
      now: () => now + 1_000,
      fetchImpl: async () => { throw new Error("DNS unavailable"); },
    });
    await cached.initialize();
    assert.equal(cached.activeOrigin, "https://backup.discovery.test");
    assert.equal(cached.currentSource, "cache");

    const unavailable = new CloudEndpointResolver({
      config: CONFIG,
      fallbackOrigin: CONFIG.fallbackOrigin,
      now: () => now,
      fetchImpl: async () => { throw new Error("DNS unavailable"); },
    });
    await unavailable.initialize();
    assert.equal(unavailable.activeOrigin, CONFIG.fallbackOrigin);
    assert.equal(unavailable.currentSource, "fallback");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("cloud discovery startup returns from a valid cache before background refresh completes", { timeout: 2_000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-cloud-discovery-startup-"));
  const cachePath = path.join(directory, "cloud-discovery.json");
  const now = Date.parse("2026-10-20T00:00:00Z");
  const dnsGate = deferred();
  const healthGate = deferred();
  let dnsCompleted = false;
  let healthCompleted = false;
  try {
    writeDiscoveryCache(cachePath, now);
    const resolver = new CloudEndpointResolver({
      config: CONFIG,
      fallbackOrigin: CONFIG.fallbackOrigin,
      cachePath,
      now: () => now,
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        if (url.hostname === "dns.alidns.com") {
          await dnsGate.promise;
          dnsCompleted = true;
          return txtResponse("v1 primary.discovery.test backup.discovery.test");
        }
        if (url.pathname === "/api/v1/auth/providers") {
          await healthGate.promise;
          healthCompleted = true;
          return new Response("", { status: 200 });
        }
        return new Response("", { status: 200 });
      },
    });

    await resolver.initializeForFirstRequest();
    assert.equal(resolver.activeOrigin, "https://primary.discovery.test");
    assert.equal(dnsCompleted, false);
    assert.equal(healthCompleted, false);

    dnsGate.resolve();
    healthGate.resolve();
    await resolver.initialize();
  } finally {
    dnsGate.resolve();
    healthGate.resolve();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("cloud discovery uses a valid cached endpoint before background discovery completes", { timeout: 2_000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-cloud-discovery-fast-path-"));
  const cachePath = path.join(directory, "cloud-discovery.json");
  const now = Date.parse("2026-10-20T00:00:00Z");
  const dnsGate = deferred();
  const healthGate = deferred();
  const calls = [];
  try {
    writeDiscoveryCache(cachePath, now);
    const resolver = new CloudEndpointResolver({
      config: CONFIG,
      fallbackOrigin: CONFIG.fallbackOrigin,
      cachePath,
      now: () => now,
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        if (url.hostname === "dns.alidns.com") {
          await dnsGate.promise;
          return txtResponse("v1 primary.discovery.test backup.discovery.test");
        }
        if (url.pathname === "/api/v1/auth/providers") {
          await healthGate.promise;
          return new Response("", { status: 200 });
        }
        calls.push(url.href);
        return Response.json({ data: { ok: true } });
      },
    });

    const result = await resolver.requestWithOrigin("/api/read", { method: "GET" });
    assert.equal(result.origin, "https://primary.discovery.test");
    assert.deepEqual(calls, ["https://primary.discovery.test/api/read"]);

    dnsGate.resolve();
    healthGate.resolve();
    await resolver.initialize();
  } finally {
    dnsGate.resolve();
    healthGate.resolve();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("cloud discovery waits for discovery before the first request without a valid cache", { timeout: 2_000 }, async () => {
  const dnsStarted = deferred();
  const dnsGate = deferred();
  const healthStarted = deferred();
  const healthGate = deferred();
  let apiCalls = 0;
  const resolver = new CloudEndpointResolver({
    config: CONFIG,
    fallbackOrigin: CONFIG.fallbackOrigin,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname === "dns.alidns.com") {
        dnsStarted.resolve();
        await dnsGate.promise;
        return txtResponse("v1 primary.discovery.test backup.discovery.test");
      }
      if (url.pathname === "/api/v1/auth/providers") {
        healthStarted.resolve();
        await healthGate.promise;
        return new Response("", { status: 200 });
      }
      apiCalls += 1;
      return Response.json({ data: { ok: true } });
    },
  });

  const request = resolver.requestWithOrigin("/api/read", { method: "GET" });
  await dnsStarted.promise;
  assert.equal(apiCalls, 0);
  dnsGate.resolve();
  await healthStarted.promise;
  assert.equal(apiCalls, 0);
  healthGate.resolve();
  const result = await request;
  assert.equal(result.origin, "https://primary.discovery.test");
  assert.equal(apiCalls, 1);
});

test("cloud discovery waits for discovery before retrying a failed cached endpoint", { timeout: 2_000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-cloud-discovery-fallback-"));
  const cachePath = path.join(directory, "cloud-discovery.json");
  const now = Date.parse("2026-10-20T00:00:00Z");
  const dnsGate = deferred();
  const firstAttempt = deferred();
  const apiCalls = [];
  try {
    writeDiscoveryCache(cachePath, now);
    const resolver = new CloudEndpointResolver({
      config: CONFIG,
      fallbackOrigin: CONFIG.fallbackOrigin,
      cachePath,
      now: () => now,
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        if (url.hostname === "dns.alidns.com") {
          await dnsGate.promise;
          return txtResponse("v1 primary.discovery.test backup.discovery.test");
        }
        if (url.pathname === "/api/v1/auth/providers") {
          return new Response("", { status: url.hostname === "primary.discovery.test" ? 503 : 200 });
        }
        apiCalls.push(url.href);
        if (url.hostname === "primary.discovery.test") {
          firstAttempt.resolve();
          throw new Error("connection reset");
        }
        return Response.json({ data: { ok: true } });
      },
    });

    const request = resolver.requestWithOrigin("/api/read", { method: "GET" });
    await firstAttempt.promise;
    dnsGate.resolve();
    const result = await request;
    assert.equal(result.origin, "https://backup.discovery.test");
    assert.deepEqual(apiCalls, [
      "https://primary.discovery.test/api/read",
      "https://backup.discovery.test/api/read",
    ]);
  } finally {
    dnsGate.resolve();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("cloud discovery replays only safely idempotent mutations after cached discovery", { timeout: 2_000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-cloud-discovery-replay-"));
  const cachePath = path.join(directory, "cloud-discovery.json");
  const now = Date.parse("2026-10-20T00:00:00Z");
  try {
    writeDiscoveryCache(cachePath, now);

    await t.test("idempotent Relay bootstrap", async () => {
      writeDiscoveryCache(cachePath, now);
      const dnsGate = deferred();
      const firstAttempt = deferred();
      const calls = [];
      const resolver = new CloudEndpointResolver({
        config: CONFIG,
        fallbackOrigin: CONFIG.fallbackOrigin,
        cachePath,
        now: () => now,
        fetchImpl: async (input) => {
          const url = new URL(String(input));
          if (url.hostname === "dns.alidns.com") {
            await dnsGate.promise;
            return txtResponse("v1 primary.discovery.test backup.discovery.test");
          }
          if (url.pathname === "/api/v1/auth/providers") {
            return new Response("", { status: url.hostname === "primary.discovery.test" ? 503 : 200 });
          }
          calls.push(url.href);
          if (url.hostname === "primary.discovery.test") firstAttempt.resolve();
          return new Response("", { status: url.hostname === "primary.discovery.test" ? 503 : 200 });
        },
      });

      const request = resolver.requestWithOrigin("/api/v1/relay-sessions/bootstrap", {
        method: "POST",
        headers: { "Idempotency-Key": "relay_bootstrap_123456" },
        body: "{}",
      });
      await firstAttempt.promise;
      dnsGate.resolve();
      const result = await request;
      assert.equal(result.origin, "https://backup.discovery.test");
      assert.deepEqual(calls, [
        "https://primary.discovery.test/api/v1/relay-sessions/bootstrap",
        "https://backup.discovery.test/api/v1/relay-sessions/bootstrap",
      ]);
    });

    await t.test("legacy refresh without an idempotency boundary", async () => {
      writeDiscoveryCache(cachePath, now);
      const dnsGate = deferred();
      const calls = [];
      const resolver = new CloudEndpointResolver({
        config: CONFIG,
        fallbackOrigin: CONFIG.fallbackOrigin,
        cachePath,
        now: () => now,
        fetchImpl: async (input) => {
          const url = new URL(String(input));
          if (url.hostname === "dns.alidns.com") {
            await dnsGate.promise;
            return txtResponse("v1 primary.discovery.test backup.discovery.test");
          }
          if (url.pathname === "/api/v1/auth/providers") return new Response("", { status: 200 });
          calls.push(url.href);
          return new Response("", { status: 503 });
        },
      });

      const result = await resolver.requestWithOrigin("/api/v1/auth/refresh", {
        method: "POST",
        body: "{}",
      });
      assert.equal(result.response.status, 503);
      assert.equal(result.origin, "https://primary.discovery.test");
      assert.deepEqual(calls, ["https://primary.discovery.test/api/v1/auth/refresh"]);
      dnsGate.resolve();
      await resolver.initialize();
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
