import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import WebSocket from "ws";
import {
  AppManagementSnapshotSchema,
  type AppManagementJob,
  type AppManagementSnapshot,
  type ControlledInstance,
  type ManagedAppProjection,
} from "@task-handoff/protocol/control-plane";
import { THCTL_INSTANCE_CLI_MANAGED_VERSION } from "@task-handoff/protocol/internal/thctl-instance-cli";
import { ThctlManagedAppConvergence } from "../src/instances/thctl-managed-app-convergence.ts";
import { NodeAgentInstanceEventForwarder } from "../src/events.ts";

const INSTANCE = {
  id: "instance_alpha",
  status: "running",
  targetStatus: "reachable",
  registrationToken: "registration-token",
  processIncarnationId: "incarnation_one",
};

function snapshot(options: {
  app?: Partial<ManagedAppProjection>;
  nodeState?: "host" | "private" | "missing";
  activeJobs?: AppManagementJob[];
  recentJobs?: AppManagementJob[];
} = {}): AppManagementSnapshot {
  return AppManagementSnapshotSchema.parse({
    streamId: "app_stream",
    sequence: 1,
    capabilities: {
      platform: "linux",
      arch: "x64",
      installers: ["npm"],
      privilege: "user",
      installerAccess: { npmGlobalWritable: true },
    },
    apps: [{
      id: "thctl",
      name: "thctl",
      kind: "tty",
      state: "not-installed",
      managementSource: "none",
      canInstall: true,
      canUninstall: false,
      canUpdate: false,
      ...options.app,
    }],
    activeJobs: options.activeJobs || [],
    recentJobs: options.recentJobs || [],
    installEnvironment: {
      revision: 1,
      settings: { profile: "official", custom: {} },
      effective: {},
      node: {
        state: options.nodeState || "private",
        version: "24.19.0",
        npmVersion: "11.6.2",
        minimumVersion: "24.15.0",
        managedVersion: "24.19.0",
      },
      observedAt: "2026-11-26T10:00:00.000Z",
    },
    observedAt: "2026-11-26T10:00:00.000Z",
  });
}

function successfulJob(operation: "install" | "update", requestId?: string): AppManagementJob {
  return {
    id: `job_${operation}`,
    ...(requestId ? { requestId } : {}),
    appId: "thctl",
    operation,
    state: "succeeded",
    requestedAt: "2026-11-26T10:00:00.000Z",
    startedAt: "2026-11-26T10:00:01.000Z",
    finishedAt: "2026-11-26T10:00:02.000Z",
    updatedAt: "2026-11-26T10:00:02.000Z",
  };
}

function fixture(responses: Array<(url: string, init?: RequestInit) => unknown>, options: { desiredVersion?: string } = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const index = calls.length - 1;
    const route = responses[index];
    if (!route) throw new Error(`Unexpected request ${url}`);
    const body = route(url, init);
    return new Response(JSON.stringify({ data: body }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const convergence = new ThctlManagedAppConvergence({
    ...(options.desiredVersion ? { desiredVersion: options.desiredVersion } : {}),
    resolveInstanceWeb: async () => `http://127.0.0.1:43123/`,
    fetchImpl,
    logger: { info() {}, warn() {} },
  });
  return { calls, convergence };
}

test("an exact installed version converges without starting an install", async () => {
  const { calls, convergence } = fixture([
    () => snapshot({ app: { state: "installed", managementSource: "recipe", version: THCTL_INSTANCE_CLI_MANAGED_VERSION } }),
  ]);

  assert.equal(await convergence.prepareForAccess(INSTANCE), "converged");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "http://127.0.0.1:43123/api/apps/management");

  assert.equal(await convergence.appManagementChanged(INSTANCE), undefined);
  assert.equal(calls.length, 1);
});

test("a later invitation rechecks a manually uninstalled CLI; app notifications alone never reinstall it", async () => {
  const { calls, convergence } = fixture([
    () => snapshot({ app: { state: "installed", version: THCTL_INSTANCE_CLI_MANAGED_VERSION } }),
    () => snapshot(),
    () => ({ job: { ...successfulJob("install"), state: "queued" } }),
  ]);
  assert.equal(await convergence.prepareForAccess(INSTANCE), "converged");
  await convergence.appManagementChanged(INSTANCE, "uninstall");
  assert.equal(calls.length, 1);
  assert.equal(await convergence.prepareForAccess(INSTANCE), "installing");
  assert.equal(new URL(calls[2]!.url).pathname, "/api/apps/thctl/install");
});

test("missing private Node and thctl are prepared and installed outside an execution request", async () => {
  const { calls, convergence } = fixture([
    () => snapshot({ nodeState: "host" }),
    () => ({
      environment: snapshot({ nodeState: "private" }).installEnvironment,
    }),
    () => snapshot({ nodeState: "private" }),
    () => ({ job: successfulJob("install") }),
    () => snapshot({
      app: {
        state: "installed",
        managementSource: "recipe",
        version: THCTL_INSTANCE_CLI_MANAGED_VERSION,
      },
    }),
  ]);

  assert.equal(await convergence.prepareForAccess(INSTANCE), "converged");
  assert.deepEqual(calls.map((call) => new URL(call.url).pathname), [
    "/api/apps/management",
    "/api/apps/install-environment/prepare",
    "/api/apps/management",
    "/api/apps/thctl/install",
    "/api/apps/management",
  ]);
  assert.deepEqual(JSON.parse(String(calls[1]?.init?.body)), { requirePrivateNodeRuntime: true });
  const installBody = JSON.parse(String(calls[3]?.init?.body)) as { requestId?: string };
  assert.match(installBody.requestId || "", /^thctljob_[a-z0-9]{13}$/);
});

test("private Node preparation is not interrupted by the short management timeout", async () => {
  const calls: string[] = [];
  let managementCalls = 0;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const pathname = new URL(String(input)).pathname;
    calls.push(pathname);
    let data: unknown;
    if (pathname === "/api/apps/management") {
      managementCalls += 1;
      data = managementCalls === 1
        ? snapshot({ nodeState: "host" })
        : managementCalls === 2
          ? snapshot({ nodeState: "private" })
          : snapshot({
              app: {
                state: "installed",
                managementSource: "recipe",
                version: THCTL_INSTANCE_CLI_MANAGED_VERSION,
              },
            });
    } else if (pathname === "/api/apps/install-environment/prepare") {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 80);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(init.signal?.reason);
        }, { once: true });
      });
      data = { environment: snapshot({ nodeState: "private" }).installEnvironment };
    } else if (pathname === "/api/apps/thctl/install") {
      data = { job: successfulJob("install") };
    } else {
      throw new Error(`Unexpected request ${pathname}`);
    }
    return new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const convergence = new ThctlManagedAppConvergence({
    resolveInstanceWeb: async () => "http://127.0.0.1:43123/",
    fetchImpl,
    requestTimeoutMs: 10,
    prepareTimeoutMs: 1_000,
    logger: { info() {}, warn() {} },
  });

  assert.equal(await convergence.prepareForAccess(INSTANCE), "converged");
  assert.deepEqual(calls, [
    "/api/apps/management",
    "/api/apps/install-environment/prepare",
    "/api/apps/management",
    "/api/apps/thctl/install",
    "/api/apps/management",
  ]);
});

test("an installed older version is updated to the exact managed version", async () => {
  const { calls, convergence } = fixture([
    () => snapshot({
      app: {
        state: "installed",
        managementSource: "recipe",
        version: "0.0.61",
        canInstall: false,
        canUpdate: true,
      },
    }),
    () => ({ job: successfulJob("update") }),
    () => snapshot({
      app: {
        state: "installed",
        managementSource: "recipe",
        version: THCTL_INSTANCE_CLI_MANAGED_VERSION,
      },
    }),
  ]);

  assert.equal(await convergence.prepareForAccess(INSTANCE), "converged");
  assert.equal(new URL(calls[1]!.url).pathname, "/api/apps/thctl/update");
});

test("an existing 0.0.63 managed thctl converges to a newer injected release without repeating updates", async () => {
  const targetVersion = "0.0.77";
  const { calls, convergence } = fixture([
    () => snapshot({
      app: {
        state: "installed",
        managementSource: "recipe",
        version: "0.0.63",
        canInstall: false,
        canUpdate: true,
      },
    }),
    () => ({ job: successfulJob("update") }),
    () => snapshot({
      app: {
        state: "installed",
        managementSource: "recipe",
        version: targetVersion,
        canInstall: false,
        canUpdate: false,
      },
    }),
  ], { desiredVersion: targetVersion });

  assert.equal(await convergence.prepareForAccess(INSTANCE), "converged");
  assert.deepEqual(calls.map(({ url }) => new URL(url).pathname), [
    "/api/apps/management",
    "/api/apps/thctl/update",
    "/api/apps/management",
  ]);
  await convergence.appManagementChanged(INSTANCE);
  assert.equal(calls.length, 3);
});

test("platform-unsupported thctl remains a visible unsupported result", async () => {
  const { calls, convergence } = fixture([
    () => snapshot({
      app: {
        state: "unsupported",
        canInstall: false,
        installReason: { code: "UNSUPPORTED_PLATFORM", message: "Windows is not supported." },
      },
    }),
  ]);

  assert.equal(await convergence.prepareForAccess(INSTANCE), "unsupported");
  assert.equal(calls.length, 1);
});

test("a failure stays idle until a new access request", async () => {
  const { calls, convergence } = fixture([
    () => snapshot({
      app: {
        canInstall: false,
        installReason: { code: "INSTALLER_UNAVAILABLE", message: "npm is unavailable." },
      },
    }),
  ]);

  assert.equal(await convergence.prepareForAccess(INSTANCE), "failed");
  await convergence.appManagementChanged(INSTANCE);
  assert.equal(calls.length, 1);
});

test("completion may arrive before the install response and still verifies the installed version", async () => {
  const job = successfulJob("install");
  const { calls, convergence } = fixture([
    () => snapshot(),
    () => ({ job: { ...job, state: "queued" } }),
    () => snapshot({
      app: { state: "installed", managementSource: "recipe", version: THCTL_INSTANCE_CLI_MANAGED_VERSION },
      recentJobs: [job],
    }),
  ]);

  const started = convergence.prepareForAccess(INSTANCE);
  const completion = convergence.appManagementChanged(INSTANCE, job.id);
  assert.equal(await started, "installing");
  assert.equal(await completion, "converged");
  assert.deepEqual(calls.map(({ url }) => new URL(url).pathname), [
    "/api/apps/management", "/api/apps/thctl/install", "/api/apps/management",
  ]);
});

test("a reconnect recovers a missed completion; unrelated events and routine reports do not read jobs", async () => {
  const job: AppManagementJob = { ...successfulJob("install"), state: "failed", error: { code: "npm_failed", message: "install failed", retryable: true } };
  const { calls, convergence } = fixture([
    () => snapshot({ activeJobs: [{ ...job, state: "running" }] }),
    () => snapshot({ recentJobs: [job] }),
  ]);

  assert.equal(await convergence.prepareForAccess(INSTANCE), "installing");
  assert.equal(await convergence.appManagementChanged(INSTANCE, "other_job"), undefined);
  assert.equal(calls.length, 1);
  assert.equal(await convergence.appManagementChanged(INSTANCE), "failed");
  assert.equal(await convergence.appManagementChanged(INSTANCE), undefined);
  assert.deepEqual(calls.map(({ url }) => new URL(url).pathname), ["/api/apps/management", "/api/apps/management"]);
});

test("the existing instance event connection delivers app completion without any control-plane output", async () => {
  const job = successfulJob("install");
  const installed = snapshot({ app: { state: "installed", version: THCTL_INSTANCE_CLI_MANAGED_VERSION }, recentJobs: [job] });
  const { calls, convergence } = fixture([
    () => snapshot(),
    () => ({ job: { ...job, state: "queued" } }),
    () => installed,
  ]);
  const input = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN,
    send(frame: string) { assert.ok(JSON.parse(frame).topics.includes("instance.thctl.prepare")); },
    close() {},
  });
  const instance = { ...INSTANCE, target: { api: "http://127.0.0.1:43123" } } as ControlledInstance;
  const notifications: Array<ReturnType<typeof convergence.appManagementChanged>> = [];
  const preparations: Array<ReturnType<typeof convergence.prepareForAccess>> = [];
  const forwarder = new NodeAgentInstanceEventForwarder({ listInstances: () => [instance] }, undefined, {
    createSocket: (url) => {
      assert.equal(new URL(url).pathname, "/api/events");
      return input as unknown as WebSocket;
    },
    appManagement: {
      accepts: () => true,
      prepareThctl: (target) => preparations.push(convergence.prepareForAccess(target)),
      changed: (instanceId, changedJob) => {
        assert.equal(instanceId, INSTANCE.id);
        notifications.push(convergence.appManagementChanged(instance, changedJob?.id));
      },
    },
  });
  const emitAppManagement = (sequence: number, payload: object) => input.emit("message", JSON.stringify({
    v: 1, id: `event_${sequence}`, seq: sequence, type: "app.management", topic: "apps", createdAt: installed.observedAt,
    payload: { type: "app-management", streamId: "app_stream", sequence, observedAt: installed.observedAt, ...payload },
  }));
  try {
    forwarder.start();
    input.emit("open");
    emitAppManagement(1, { snapshot: snapshot() });
    assert.equal(await notifications[0], undefined);
    assert.equal(calls.length, 0);
    input.emit("message", JSON.stringify({
      v: 1, id: "event_prepare", type: "instance.thctl.prepare", topic: "instances", createdAt: installed.observedAt, payload: {},
    }));
    assert.equal(await preparations[0], "installing");
    emitAppManagement(2, { job: { ...job, state: "running" } });
    assert.equal(notifications.length, 1);
    emitAppManagement(3, { job, snapshot: installed });
    assert.equal(await notifications[1], "converged");
    assert.deepEqual(calls.map(({ url }) => new URL(url).pathname), [
      "/api/apps/management", "/api/apps/thctl/install", "/api/apps/management",
    ]);
  } finally {
    forwarder.stop();
  }
});

test("concurrent access requests share one preparation", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { calls, convergence } = fixture([
    () => snapshot({ app: { state: "installed", managementSource: "recipe", version: THCTL_INSTANCE_CLI_MANAGED_VERSION } }),
  ]);
  const originalFetch = convergence["fetchImpl"];
  convergence["fetchImpl"] = (async (input: string | URL | Request, init?: RequestInit) => {
    await gate;
    return originalFetch(input, init);
  }) as typeof fetch;

  const first = convergence.prepareForAccess(INSTANCE);
  const second = convergence.prepareForAccess(INSTANCE);
  assert.equal(first, second);
  release();
  assert.equal(await first, "converged");
  assert.equal(calls.length, 1);
});
