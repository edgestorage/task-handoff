import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  THCTL_INSTANCE_BROKER_HTTP_PATH,
  THCTL_INSTANCE_CLI_CONTROL_PLANE_ENV,
  THCTL_INSTANCE_CLI_CREDENTIAL_ENV,
  THCTL_INSTANCE_CLI_ENDPOINT_ENV,
} from "@task-handoff/protocol/internal/thctl-instance-cli";
import { CLI_PROFILE_ENV, CliProfileStore } from "../src/config.ts";
import { instanceConnectionProvider } from "../src/instance-connection.ts";
import { runCli } from "../src/program.ts";
import { createFakeControlPlane } from "./helpers/fake-control-plane.js";

const ENDPOINT = "http://127.0.0.1:4321";

function capture() {
  const out = [];
  const err = [];
  return { streams: { stdout: (text) => out.push(text), stderr: (text) => err.push(text) }, stdout: () => out.join(""), stderr: () => err.join("") };
}

async function identityResponse(fake) {
  return await fake.fetchImpl(`${fake.origin}/api/control-plane/identity`);
}

function contextWith(fake, requests, options = {}) {
  const env = {
    [THCTL_INSTANCE_CLI_ENDPOINT_ENV]: ENDPOINT,
    [THCTL_INSTANCE_CLI_CREDENTIAL_ENV]: "i".repeat(43),
    ...(options.controlPlaneId ? { [THCTL_INSTANCE_CLI_CONTROL_PLANE_ENV]: options.controlPlaneId } : {}),
  };
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url);
    requests.push({ url: url.toString(), init });
    if (url.origin === ENDPOINT) {
      if (url.pathname === "/api/control-plane/identity") return await identityResponse(fake);
      if (url.pathname === THCTL_INSTANCE_BROKER_HTTP_PATH) {
        const forwarded = JSON.parse(String(init.body));
        if (forwarded.path === "/api/control-plane/identity") return await identityResponse(fake);
        if (options.broker) return await options.broker(forwarded);
        return new Response(JSON.stringify({ data: { ok: true } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
    }
    if (options.directFake && url.origin === options.directOrigin) {
      return await options.directFake.fetchImpl(input, init);
    }
    return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: `${url.pathname} not found` } }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  };
  return {
    env,
    fetchImpl,
    yes: false,
    signal: new AbortController().signal,
    sleep: async () => {},
    output: { json: false, warn() {} },
    store: new CliProfileStore(fs.mkdtempSync(path.join(os.tmpdir(), "thctl-instance-connection-"))),
  };
}

function brokerWhoami(fake) {
  return async (forwarded) => {
    if (forwarded.path === "/api/auth/session") {
      return Response.json({
        data: {
          mode: "password",
          enabled: true,
          requiresBootstrap: false,
          authenticated: true,
          user: fake.user,
          authorization: fake.authorization,
        },
      });
    }
    return Response.json({ error: { code: "NOT_FOUND", message: `${forwarded.method} ${forwarded.path} not found` } }, { status: 404 });
  };
}

async function directProfileContext(options = {}) {
  const brokerFake = createFakeControlPlane();
  const remoteOrigin = "http://remote.test";
  const remoteFake = createFakeControlPlane({ origin: remoteOrigin, controlPlaneId: "cp_remote000000" });
  const requests = [];
  const context = contextWith(brokerFake, requests, {
    directFake: remoteFake,
    directOrigin: remoteOrigin,
    ...(options.broker ? { broker: options.broker(brokerFake) } : {}),
  });
  const output = capture();
  const added = await runCli(["node", "thctl", "profile", "add", remoteOrigin], {
    store: context.store,
    streams: output.streams,
    fetchImpl: context.fetchImpl,
    env: context.env,
    isTty: false,
  });
  assert.equal(added, 0, output.stderr());
  const profile = context.store.findByOrigin(remoteOrigin);
  assert.ok(profile);
  context.store.secrets().write(profile.label, {
    sessionToken: remoteFake.state.sessionToken,
    sessionId: "csess_fake0000000",
    expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
    mode: "authorization",
    savedAt: new Date().toISOString(),
  });
  return { brokerFake, remoteFake, remoteOrigin, requests, context, profile };
}

test("ordinary thctl commands use the instance broker without a stored profile", async () => {
  const fake = createFakeControlPlane();
  const requests = [];
  const provider = instanceConnectionProvider(contextWith(fake, requests));
  assert.ok(provider);
  const connection = await provider();
  assert.equal(connection.profile.label, "instance-connection");

  requests.length = 0;
  await connection.client.auth.identity();
  const broker = requests.find((request) => new URL(request.url).pathname === THCTL_INSTANCE_BROKER_HTTP_PATH);
  assert.ok(broker);
  assert.equal(broker.init.method, "POST");
  assert.equal(new Headers(broker.init.headers).get("authorization"), `Bearer ${"i".repeat(43)}`);
  assert.deepEqual(JSON.parse(broker.init.body), {
    method: "GET",
    path: "/api/control-plane/identity",
    headers: { accept: "application/json" },
  });
});

test("instance environment is absent outside a managed thctl shell", () => {
  assert.equal(instanceConnectionProvider({ env: {}, store: {}, fetchImpl: async () => new Response() }), undefined);
});

test("whoami reports the approved instance actor without a stored CLI token", async () => {
  const fake = createFakeControlPlane();
  const context = contextWith(fake, [], {
    broker: async (forwarded) => {
      if (forwarded.path === "/api/auth/session") {
        return Response.json({
          data: {
            mode: "password",
            enabled: true,
            requiresBootstrap: false,
            authenticated: true,
            user: fake.user,
            authorization: fake.authorization,
          },
        });
      }
      return Response.json({ error: { code: "NOT_FOUND", message: `${forwarded.method} ${forwarded.path} not found` } }, { status: 404 });
    },
  });

  const output = capture();
  const code = await runCli(["node", "thctl", "whoami"], {
    store: context.store,
    streams: output.streams,
    fetchImpl: context.fetchImpl,
    env: context.env,
    isTty: false,
  });

  assert.equal(code, 0, output.stderr());
  const payload = JSON.parse(output.stdout());
  assert.equal(payload.profile, "instance-connection");
  assert.equal(payload.controlPlaneId, fake.identityPayload.controlPlaneId);
  assert.equal(payload.user.primaryUsername, "admin");
  assert.equal(payload.sessionMode, "instance-connection");
  assert.equal(payload.connectionRoute, "instance-broker");
  assert.equal(payload.sessionId, undefined);
  assert.equal(context.store.secrets().read("instance-connection"), undefined);
  assert.doesNotMatch(output.stderr(), /thctl login/);

  const human = capture();
  assert.equal(await runCli(["node", "thctl", "whoami", "--table"], {
    store: context.store,
    streams: human.streams,
    fetchImpl: context.fetchImpl,
    env: context.env,
    isTty: false,
  }), 0, human.stderr());
  assert.match(human.stdout(), /instance-broker/);
  assert.match(human.stdout(), /Connected through the approved instance connection as admin\./);
});

test("unsupported previews never connect, even with --yes; managed probes require explicit confirmation", async () => {
  const requests = [];
  const context = contextWith(createFakeControlPlane({ origin: ENDPOINT }), requests);
  for (const args of [["node", "check", "node_fake0000001"], ["instance", "exec", "instance_fake001", "--", "whoami"], ["node", "updates", "check", "node_fake0000001"]]) {
    for (const flags of [["--dry-run"], ["--yes", "--dry-run"], []]) {
      const errors = [];
      const code = await runCli(["node", "thctl", ...flags, ...args], {
        ...context, streams: { stdout() {}, stderr(text) { errors.push(text); } }, isTty: false,
      });
      assert.equal(code, flags.length ? 2 : 4, errors.join(""));
      assert.equal(JSON.parse(errors.join("")).error.code, flags.length ? "CLI_DRY_RUN_UNSUPPORTED" : "CLI_CONFIRMATION_REQUIRED");
      assert.equal(requests.length, 0);
    }
  }
});

test("interactive confirmation authorizes one managed request, not server permissions", async () => {
  const forwarded = [];
  const context = contextWith(createFakeControlPlane(), [], {
    broker: async (request) => {
      forwarded.push(request);
      return Response.json({ error: { code: "FORBIDDEN", message: "role denied" } }, { status: 403 });
    },
  });
  let prompts = 0;
  const output = capture();
  const code = await runCli(["node", "thctl", "instance", "stop", "instance_fake001"], {
    ...context, streams: output.streams, isTty: true, confirm: async () => { prompts += 1; return true; },
  });
  assert.equal(code, 6, output.stderr());
  assert.equal(prompts, 1);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].writeConfirmed, true);
  assert.equal(forwarded[0].path, "/api/controlled-instances/instance_fake001/stop");
});

test("mutating requests require --yes and forward the verified control plane and write confirmation", async () => {
  const fake = createFakeControlPlane();
  const requests = [];
  const context = contextWith(fake, requests, { controlPlaneId: "cp_fakecp0000000" });
  const connection = await instanceConnectionProvider(context)();
  requests.length = 0;

  await assert.rejects(connection.client.thctlConnections.decide("instance_one", "request_one", {
    decision: "approve",
    expectedGeneration: "generation_one",
    expectedRequestRevision: 1,
  }), (error) => {
    assert.equal(error.code, "CLI_CONFIRMATION_REQUIRED");
    return true;
  });
  assert.equal(requests.length, 0);

  context.yes = true;
  await assert.rejects(connection.client.thctlConnections.decide("instance_one", "request_one", {
    decision: "approve",
    expectedGeneration: "generation_one",
    expectedRequestRevision: 1,
  }));
  const broker = requests.find((request) => new URL(request.url).pathname === THCTL_INSTANCE_BROKER_HTTP_PATH);
  assert.ok(broker);
  const body = JSON.parse(broker.init.body);
  assert.equal(body.method, "POST");
  assert.equal(body.controlPlaneId, "cp_fakecp0000000");
  assert.equal(body.writeConfirmed, true);
  assert.match(body.path, /^\/api\/controlled-instances\/instance_one\/thctl-instance-connections\/requests\//);
});

test("terminal input uses the managed HTTP broker once with explicit confirmation", async () => {
  const forwarded = [];
  const context = contextWith(createFakeControlPlane(), [], {
    broker: async (request) => {
      forwarded.push(request);
      return Response.json({ data: { accepted: true } });
    },
  });
  const output = capture();
  const args = ["node", "thctl", "app-session", "terminal-input", "instance_one", "app_one", "--key", "ctrl-c"];
  const options = { env: context.env, store: context.store, fetchImpl: context.fetchImpl, streams: output.streams, isTty: false };
  assert.equal(await runCli(args, options), 4);
  assert.equal(forwarded.length, 0);
  assert.equal(await runCli([...args, "--yes"], options), 0, output.stderr());
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].writeConfirmed, true);
  assert.equal(forwarded[0].method, "POST");
  assert.equal(forwarded[0].path, "/api/controlled-instances/instance_one/apps/sessions/app_one/terminal-input");
  assert.deepEqual(JSON.parse(Buffer.from(forwarded[0].bodyBase64, "base64").toString()), { data: "\x03" });
});

test("managed writes wait for Web approval and retry the same request", async () => {
  const fake = createFakeControlPlane();
  const requests = [];
  const forwardedRequests = [];
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const context = contextWith(fake, requests, {
    broker: async (forwarded) => {
      forwardedRequests.push(forwarded);
      const headers = new Headers(forwarded.headers);
      if (forwarded.path === "/api/operation-approvals/approval_one/status") {
        return Response.json({ data: { id: "approval_one", status: "approved", expiresAt } });
      }
      if (forwarded.path === "/api/nodes/node_one/settings/external-listener" && forwarded.method === "PATCH") {
        if (!headers.has("x-task-handoff-approval-id")) {
          return Response.json({ data: { kind: "operation-approval", id: "approval_one", status: "pending", expiresAt } }, { status: 202 });
        }
        assert.equal(headers.get("x-task-handoff-approval-id"), "approval_one");
        return Response.json({ data: { bindScope: "all-ipv4", port: 8091, host: "0.0.0.0", status: "listening", source: "persisted" } });
      }
      return Response.json({ error: { code: "NOT_FOUND", message: `${forwarded.method} ${forwarded.path} not found` } }, { status: 404 });
    },
  });
  context.yes = true;
  const connection = await instanceConnectionProvider(context)();
  const listener = await connection.client.nodeAdmin.updateExternalListener("node_one", { bindScope: "all-ipv4", port: 8091 });

  assert.equal(listener.port, 8091);
  assert.deepEqual(forwardedRequests.map((request) => `${request.method} ${request.path}`), [
    "PATCH /api/nodes/node_one/settings/external-listener",
    "GET /api/operation-approvals/approval_one/status",
    "PATCH /api/nodes/node_one/settings/external-listener",
  ]);
  assert.equal(new Headers(forwardedRequests[0].headers).has("x-task-handoff-approval-id"), false);
  assert.equal(new Headers(forwardedRequests[2].headers).get("x-task-handoff-approval-id"), "approval_one");
});

test("explicit --profile bypasses the instance broker", async () => {
  const { context, profile, remoteOrigin, remoteFake, requests } = await directProfileContext();
  const output = capture();
  const code = await runCli(["node", "thctl", "whoami", "--profile", profile.label], {
    store: context.store,
    streams: output.streams,
    fetchImpl: context.fetchImpl,
    env: context.env,
    isTty: false,
  });

  assert.equal(code, 0, output.stderr());
  const payload = JSON.parse(output.stdout());
  assert.equal(payload.profile, profile.label);
  assert.equal(payload.origin, remoteOrigin);
  assert.equal(payload.connectionRoute, "profile");
  assert.equal(requests.some((request) => new URL(request.url).pathname === THCTL_INSTANCE_BROKER_HTTP_PATH), false);
  assert.ok(remoteFake.state.calls.some((call) => call.path === "/api/auth/session"));
});

test("TASK_HANDOFF_CLI_PROFILE bypasses the instance broker", async () => {
  const { context, profile, remoteOrigin, requests } = await directProfileContext();
  const output = capture();
  const env = { ...context.env, [CLI_PROFILE_ENV]: profile.label };
  const code = await runCli(["node", "thctl", "whoami"], {
    store: context.store,
    streams: output.streams,
    fetchImpl: context.fetchImpl,
    env,
    isTty: false,
  });

  assert.equal(code, 0, output.stderr());
  const payload = JSON.parse(output.stdout());
  assert.equal(payload.profile, profile.label);
  assert.equal(payload.origin, remoteOrigin);
  assert.equal(payload.connectionRoute, "profile");
  assert.equal(requests.some((request) => new URL(request.url).pathname === THCTL_INSTANCE_BROKER_HTTP_PATH), false);
});

test("--direct uses the default profile instead of the instance broker", async () => {
  const { context, profile, remoteOrigin, requests } = await directProfileContext();
  context.store.setDefault(profile.label);
  const output = capture();
  const code = await runCli(["node", "thctl", "whoami", "--direct"], {
    store: context.store,
    streams: output.streams,
    fetchImpl: context.fetchImpl,
    env: context.env,
    isTty: false,
  });

  assert.equal(code, 0, output.stderr());
  const payload = JSON.parse(output.stdout());
  assert.equal(payload.profile, profile.label);
  assert.equal(payload.origin, remoteOrigin);
  assert.equal(payload.connectionRoute, "profile");
  assert.equal(requests.some((request) => new URL(request.url).pathname === THCTL_INSTANCE_BROKER_HTTP_PATH), false);
});

test("--broker forces the instance broker and overrides TASK_HANDOFF_CLI_PROFILE", async () => {
  const { context, profile, remoteOrigin, requests } = await directProfileContext({ broker: brokerWhoami });
  requests.length = 0;
  const output = capture();
  const env = { ...context.env, [CLI_PROFILE_ENV]: profile.label };
  const code = await runCli(["node", "thctl", "whoami", "--broker"], {
    store: context.store,
    streams: output.streams,
    fetchImpl: context.fetchImpl,
    env,
    isTty: false,
  });

  assert.equal(code, 0, output.stderr());
  const payload = JSON.parse(output.stdout());
  assert.equal(payload.profile, "instance-connection");
  assert.equal(payload.connectionRoute, "instance-broker");
  assert.ok(requests.some((request) => new URL(request.url).pathname === THCTL_INSTANCE_BROKER_HTTP_PATH));
  assert.equal(requests.some((request) => new URL(request.url).origin === remoteOrigin), false);
});

test("connection route flags reject incompatible or unavailable combinations", async () => {
  const store = new CliProfileStore(fs.mkdtempSync(path.join(os.tmpdir(), "thctl-route-conflict-")));
  const directAndBroker = capture();
  const directCode = await runCli(["node", "thctl", "whoami", "--direct", "--broker"], {
    store,
    streams: directAndBroker.streams,
    fetchImpl: async () => new Response(),
    env: {},
    isTty: false,
  });
  assert.equal(directCode, 2, directAndBroker.stderr());
  assert.match(directAndBroker.stderr(), /CLI_CONNECTION_ROUTE_CONFLICT/);

  const profileAndBroker = capture();
  const profileCode = await runCli(["node", "thctl", "whoami", "--profile", "remote", "--broker"], {
    store,
    streams: profileAndBroker.streams,
    fetchImpl: async () => new Response(),
    env: {},
    isTty: false,
  });
  assert.equal(profileCode, 2, profileAndBroker.stderr());
  assert.match(profileAndBroker.stderr(), /CLI_CONNECTION_ROUTE_CONFLICT/);

  const unavailable = capture();
  const unavailableCode = await runCli(["node", "thctl", "whoami", "--broker"], {
    store,
    streams: unavailable.streams,
    fetchImpl: async () => new Response(),
    env: {},
    isTty: false,
  });
  assert.equal(unavailableCode, 2, unavailable.stderr());
  assert.match(unavailable.stderr(), /CLI_BROKER_UNAVAILABLE/);
});

test("login and logout require a direct profile instead of the instance broker", async () => {
  const fake = createFakeControlPlane();
  const context = contextWith(fake, []);
  for (const command of ["login", "logout"]) {
    const output = capture();
    const code = await runCli(["node", "thctl", command], {
      store: context.store,
      streams: output.streams,
      fetchImpl: context.fetchImpl,
      env: context.env,
      isTty: false,
    });
    assert.equal(code, 2, output.stderr());
    assert.match(output.stderr(), /CLI_BROKER_COMMAND_UNSUPPORTED/);
    assert.match(output.stderr(), /--profile/);
  }
  assert.equal(fake.state.authorizeRequests.length, 0);
  assert.equal(fake.state.calls.some((call) => call.path === "/api/auth/cli/authorize"), false);
});

test("login and logout still work with an explicit profile in a managed shell", async () => {
  const { context, profile, remoteFake, requests } = await directProfileContext();
  let polls = 0;
  const login = capture();
  const loginCode = await runCli(["node", "thctl", "login", "--device", "--profile", profile.label], {
    store: context.store,
    streams: login.streams,
    fetchImpl: context.fetchImpl,
    env: context.env,
    isTty: false,
    sleep: async () => {
      polls += 1;
      if (polls >= 2) remoteFake.state.deviceApproved = true;
    },
  });
  assert.equal(loginCode, 0, login.stderr());
  assert.ok(polls >= 2);
  assert.equal(context.store.secrets().read(profile.label).sessionToken, remoteFake.state.sessionToken);
  assert.equal(requests.some((request) => new URL(request.url).pathname === THCTL_INSTANCE_BROKER_HTTP_PATH), false);

  const logout = capture();
  const logoutCode = await runCli(["node", "thctl", "logout", "--profile", profile.label], {
    store: context.store,
    streams: logout.streams,
    fetchImpl: context.fetchImpl,
    env: context.env,
    isTty: false,
  });
  assert.equal(logoutCode, 0, logout.stderr());
  assert.equal(context.store.secrets().read(profile.label), undefined);
  assert.equal(requests.some((request) => new URL(request.url).pathname === THCTL_INSTANCE_BROKER_HTTP_PATH), false);
});
