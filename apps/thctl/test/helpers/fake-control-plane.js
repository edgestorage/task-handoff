import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  CONTROL_PLANE_ACCESS_PROTOCOL_VERSION,
  ControlPlaneCliAuthorizationRequestDetailResponseSchema,
  ControlPlaneCliAuthorizeResponseSchema,
  ControlPlaneCliTokenResponseSchema,
  ControlPlanePublicIdentityDocumentSchema,
  controlPlaneIdentitySigningInput,
} from "@task-handoff/protocol/control-plane-access";
import { INSTANCE_SHELL_PROTOCOL_VERSION } from "@task-handoff/protocol/instance-shell";
import { THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION } from "@task-handoff/protocol/thctl-instance-connections";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function binary(status, body, contentType) {
  return new Response(body, { status, headers: { "content-type": contentType } });
}

function errorResponse(status, code, message, details) {
  return json(status, { error: { code, message, ...(details ? { details } : {}) } });
}

export function createFakeControlPlane(options = {}) {
  const origin = options.origin ?? "http://control-plane.test";
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const rawKey = spki.subarray(spki.length - 32);
  const fingerprint = `sha256:${createHash("sha256").update(rawKey).digest("base64url")}`;
  const now = new Date().toISOString();

  const identityPayload = {
    version: 1,
    kind: "control-plane",
    controlPlaneId: options.controlPlaneId ?? "cp_fakecp0000000",
    publicKey: { algorithm: "Ed25519", encoding: "base64url", value: rawKey.toString("base64url"), fingerprint },
    capabilities: options.capabilities ?? {
      authentication: "required",
      aiSessions: true,
      nodes: true,
      instanceBoard: true,
      triggers: true,
      stories: true,
      cliSessions: options.cliSessions ?? true,
    },
    protocolVersion: CONTROL_PLANE_ACCESS_PROTOCOL_VERSION,
    issuedAt: now,
    expiresAt: new Date(Date.now() + DAY).toISOString(),
  };
  const identityDocument = ControlPlanePublicIdentityDocumentSchema.parse({
    data: {
      payload: identityPayload,
      signature: sign(null, Buffer.from(controlPlaneIdentitySigningInput(identityPayload)), privateKey).toString("base64url"),
    },
  });

  const state = {
    calls: [],
    jobs: new Map(),
    jobPolls: new Map(),
    authorizeRequests: [],
    approved: false,
    denied: false,
    tokenRequests: 0,
    issuedCode: "code_fake_0000000001",
    sessionToken: "csess_fake0000000000000000000000000000.token",
    localSessionToken: "csess_fakelocal000000000000000000000.token",
    deviceApproved: false,
    deviceExpired: false,
    sessionRevoked: false,
    localSessionRequests: 0,
    renewalCalls: 0,
    deleteIncomplete: false,
    approvalRequests: new Map(),
    slowDownRemaining: options.slowDownRemaining ?? 0,
  };

  const user = {
    id: "user_fake0000000",
    displayName: "Fake Admin",
    primaryUsername: "admin",
    status: "active",
    createdAt: now,
    updatedAt: now,
  };
  const authorization = {
    userId: user.id,
    identityId: "identity_fake000",
    roleIds: ["role_admin"],
    permissionIds: [],
    nodeScope: { kind: "all" },
    instanceScope: { kind: "inherit-node-scope" },
    authorizationRevision: 1,
  };
  const cliSession = {
    id: "csess_fake0000000",
    userId: user.id,
    identityId: authorization.identityId,
    clientType: "cli",
    client: { name: "fake-host", platform: "darwin", version: "1.0.0" },
    createdAt: now,
    expiresAt: new Date(Date.now() + (options.sessionTtlMs ?? 14 * DAY)).toISOString(),
    user,
  };
  const localUser = { ...user, displayName: "Local Operator", primaryUsername: undefined };
  const localCliSession = { ...cliSession, user: localUser };

  function authorizationDetail(requestId, extra = {}) {
    return ControlPlaneCliAuthorizationRequestDetailResponseSchema.parse({
      data: {
        requestId,
        mode: extra.mode ?? "browser",
        status: extra.status ?? "pending",
        client: { name: "fake-host", platform: "darwin", version: "1.0.0" },
        createdAt: now,
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        ...(extra.userCode ? { userCode: extra.userCode } : {}),
      },
    }).data;
  }

  const instanceEntry = {
    id: "instance_fake001",
    name: "fake-instance",
    nodeId: "node_fake0000001",
    status: "running",
    health: "ok",
    connectionStatus: "online",
    ready: true,
    observedAt: now,
    runtime: { id: "runtime_fake01", type: "docker" },
    workspace: { status: "ready", path: "/workspace" },
    protocol: { version: "2026-10-01", compatible: true },
    capabilities: {
      instanceShell: "instanceShellCapabilities" in options
        ? options.instanceShellCapabilities
        : {
          protocolVersion: INSTANCE_SHELL_PROTOCOL_VERSION,
          interactive: true,
          exec: true,
          execTty: true,
        },
      thctlInstanceConnections: options.thctlInstanceConnectionsCapabilities ?? {
        supported: true,
        protocolVersion: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
        contractVersion: "2",
        providers: ["codex", "opencode"],
        authorizationScopes: ["instance"],
        streamTransport: {
          supported: true,
          protocolVersion: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
          maxFrameBytes: 128 * 1024,
          maxStreams: 64,
        },
      },
    },
    aiSessions: { runningCount: 1, waitingCount: 0, staleCount: 0, idleCount: 0, problemCount: 0, updatedAt: now },
    availableAgents: [],
  };
  const nodeEntry = {
    id: "node_fake0000001",
    name: "fake-node",
    status: "online",
    health: "ok",
    connectionMode: "reverse-wss",
    observedAt: now,
    capabilities: ["story", "trigger"],
  };
  const createdInstance = {
    id: "inst_created0001",
    name: "fake-created",
    source: { type: "local-folder", path: "/workspace/fake" },
    modelSelection: {},
    nodeId: nodeEntry.id,
    runtimeId: "runtime_local_docker",
    status: "provisioning",
    health: "unknown",
    connectionStatus: "unknown",
    controlMode: "controlled",
    ready: false,
    workspace: { status: "unknown" },
    access: { strategy: "control-plane-proxy", web: "/instances/inst_created0001/", api: "/instances/inst_created0001/api", ws: "/instances/inst_created0001/api", status: "endpoint-unreachable" },
    createdAt: now,
    updatedAt: now,
  };
  const appSession = {
    id: "appsess_fake001",
    appId: "app_fake01",
    title: "Fake app session",
    kind: "tty",
    status: "running",
    bindings: [],
    createdAt: now,
    updatedAt: now,
  };
  const guiAppSession = {
    id: "appsess_fakegui1",
    appId: "app_fakegui01",
    title: "Fake GUI session",
    kind: "gui",
    status: "running",
    bindings: [],
    createdAt: now,
    updatedAt: now,
  };
  const appManagementSnapshot = {
    streamId: "stream_fake01",
    sequence: 3,
    capabilities: { platform: "linux", arch: "x64", installers: ["apt"], privilege: "passwordless-sudo" },
    apps: [
      { id: "codex", name: "Codex", kind: "tty", state: "installed", managementSource: "recipe", version: "1.2.3", canInstall: false, canUninstall: true, canUpdate: true, updateCheck: { status: "update-available", installedVersion: "1.2.3", latestVersion: "1.3.0", checkedAt: now } },
      { id: "chromium", name: "Chromium", kind: "gui", state: "not-installed", managementSource: "recipe", canInstall: true, canUninstall: false, canUpdate: false },
    ],
    activeJobs: [],
    recentJobs: [],
    observedAt: now,
  };
  const appProfile = {
    id: "appprof_fake001",
    name: "Default",
    isDefault: true,
    createdAt: now,
    updatedAt: now,
  };
  const modelEntry = {
    id: "model_fake00001",
    model: { id: "model_fake00001", name: "Fake Model", model: "gpt-5.4", modelNames: [], protocols: ["openai"], enabled: true, order: 1 },
    locations: [{ type: "control-plane", enabled: true }],
  };
  const userDetail = {
    ...user,
    identities: [],
    accessGrant: {
      userId: user.id,
      roleIds: ["role_admin"],
      nodeScope: { kind: "all" },
      instanceScope: { kind: "inherit-node-scope" },
      authorizationRevision: 1,
      updatedAt: now,
    },
  };
  const userSession = {
    id: "usess_fake0001",
    userId: user.id,
    identityId: "identity_fake000",
    clientType: "web",
    createdAt: now,
    expiresAt: new Date(Date.now() + DAY).toISOString(),
  };
  const storyDocument = { title: "Intro", storyPath: "intro.md", revision: "a".repeat(64) };
  const story = {
    id: "story_fake000001",
    ownerNodeId: nodeEntry.id,
    title: "Fake story",
    documents: [storyDocument],
    actions: [],
    createdAt: now,
    updatedAt: now,
  };
  const assistantStory = {
    ...story,
    id: "story_fake000002",
    title: "Local assistant",
  };
  let assistantSnapshot = {
    protocolVersion: "2026-11-29",
    nodeId: nodeEntry.id,
    story: assistantStory,
    assistant: {
      storyId: assistantStory.id,
      targetInstanceId: instanceEntry.id,
      cwdFolderId: "folder_fake00001",
      revision: 3,
      createdAt: now,
      updatedAt: now,
    },
  };
  const automation = {
    id: "auto_fake000001",
    storyId: story.id,
    actionId: "action_fake0001",
    schedule: { scheduleKind: "interval", intervalMs: 60_000 },
    enabled: true,
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
    createdAt: now,
    updatedAt: now,
  };
  const automationStatus = { automation, effectiveStatus: "scheduled", currentRuns: [] };
  const automationRun = {
    id: "autorun_fake001",
    automationId: automation.id,
    eventType: "manual",
    status: "queued",
    scheduledFor: now,
    targetInstanceId: instanceEntry.id,
    queuedAt: now,
  };
  const triggerConfig = {
    configHash: "trg_fake000000000000000001",
    name: "Fake trigger",
    source: { type: "ai-session" },
    action: { promptTemplate: "Run the fake trigger." },
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
    createdAt: now,
    updatedAt: now,
  };
  const triggerDeployment = {
    configHash: triggerConfig.configHash,
    deploymentId: "dep_fake0001",
    instanceId: instanceEntry.id,
    origin: "control-plane",
    enabled: true,
    target: { type: "ai-session", aiSessionId: "ais_fake0000001" },
    createdAt: now,
    updatedAt: now,
  };
  const triggerProjection = {
    configHash: triggerConfig.configHash,
    config: triggerConfig,
    deploymentCount: 1,
    enabledCount: 1,
    runningCount: 0,
    errorCount: 0,
    ownedByControlPlane: true,
    controlPlaneDeploymentCount: 1,
    deployments: [{ instanceId: instanceEntry.id, instanceName: instanceEntry.name, deployment: triggerDeployment }],
    recentRuns: [],
  };
  const triggerRun = {
    runId: "run_fake0000001",
    sessionTriggerId: triggerDeployment.deploymentId,
    instanceId: instanceEntry.id,
    eventType: "manual",
    status: "running",
    target: triggerDeployment.target,
    promptPreview: "Run the fake trigger.",
    delivery: { requestId: "trq_fake00001", messageId: "msg_fake00001", state: "queued" },
    quotaConsumed: true,
    startedAt: now,
  };
  const sessionTrigger = {
    sessionTriggerId: triggerDeployment.deploymentId,
    templateRef: {
      templateId: "tpl_fake00000001",
      appliedHash: triggerConfig.configHash,
      templateName: triggerConfig.name,
    },
    definitionHash: triggerConfig.configHash,
    name: triggerConfig.name,
    source: triggerConfig.source,
    action: triggerConfig.action,
    policy: triggerConfig.policy,
    target: triggerDeployment.target,
    lifecycle: "template",
    state: "active",
    runsAccepted: 1,
    runsSkipped: 0,
    activeRunIds: [triggerRun.runId],
    createdAt: now,
    updatedAt: now,
  };

  const aiSessionsView = {
    updatedAt: now,
    instances: [{
      instanceId: instanceEntry.id,
      streamId: "stream_fake01",
      aiSessions: {
        updatedAt: now,
        runningCount: 1,
        waitingCount: 0,
        staleCount: 0,
        sessions: [{
          id: "ais_fake0000001",
          agent: "codex",
          creationSource: "app-session",
          status: "running",
          phase: "thinking",
          title: "Fake session",
          startedAt: now,
          updatedAt: now,
          unread: false,
        }],
      },
    }],
  };

  async function fetchImpl(url, init = {}) {
    const parsed = new URL(url.startsWith("http") ? url : `${origin}${url}`);
    const path = parsed.pathname;
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const rawBody = init.body ?? undefined;
    const bodyBytes = rawBody instanceof Uint8Array
      ? Buffer.from(rawBody)
      : rawBody instanceof ArrayBuffer
        ? Buffer.from(rawBody)
        : undefined;
    const body = typeof rawBody === "string" && rawBody ? JSON.parse(rawBody) : undefined;
    state.calls.push({ method, path, search: parsed.search, headers: Object.fromEntries(headers.entries()), body, bodyBytes });
    const bearer = (headers.get("authorization") ?? "").replace(/^Bearer /, "");
    const knownToken = bearer === state.sessionToken || bearer === state.localSessionToken;

    if (method === "GET" && path === "/api/control-plane/identity") return json(200, identityDocument);
    if (method === "POST" && path === "/api/auth/cli/authorize") {
      state.authorizeRequests.push(body);
      state.lastState = body.state;
      state.lastCodeChallenge = body.codeChallenge;
      const requestId = `cliauth_fake${String(state.authorizeRequests.length).padStart(4, "0")}`;
      state.lastRequestId = requestId;
      const response = body.mode === "device"
        ? { mode: "device", requestId, verificationUri: `${origin}/cli/authorize`, verificationUriComplete: `${origin}/cli/authorize?user_code=ABCD-EFGH`, userCode: "ABCD-EFGH", intervalSeconds: 1, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() }
        : { mode: "browser", requestId, verificationUri: `${origin}/cli/authorize?request=${requestId}`, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() };
      return json(200, ControlPlaneCliAuthorizeResponseSchema.parse({ data: response }));
    }
    if (method === "POST" && path === "/api/auth/cli/token") {
      state.tokenRequests += 1;
      if (body.grantType === "authorization_code") {
        const challenge = createHash("sha256").update(String(body.codeVerifier)).digest("base64url");
        if (body.code !== state.issuedCode || challenge !== state.lastCodeChallenge) {
          return errorResponse(400, "CLI_AUTHORIZATION_INVALID_GRANT", "The CLI authorization grant is invalid or no longer usable.");
        }
      } else if (!state.deviceApproved) {
        if (state.deviceExpired) return errorResponse(410, "CLI_AUTHORIZATION_EXPIRED", "The CLI authorization request expired.");
        if (state.slowDownRemaining > 0) {
          state.slowDownRemaining -= 1;
          return errorResponse(400, "CLI_AUTHORIZATION_SLOW_DOWN", "Polling too quickly.", { intervalSeconds: 10 });
        }
        return errorResponse(400, "CLI_AUTHORIZATION_PENDING", "The CLI authorization request is still pending.");
      }
      if (state.sessionRevoked) return errorResponse(401, "CONTROL_PLANE_AUTH_REQUIRED", "Sign in again.");
      return json(200, ControlPlaneCliTokenResponseSchema.parse({
        data: {
          sessionToken: state.sessionToken,
          session: cliSession,
          authorization,
        },
      }));
    }
    if (method === "POST" && path === "/api/auth/cli/local") {
      state.localSessionRequests += 1;
      if (identityPayload.capabilities.localCliSessions !== true) {
        return errorResponse(403, "AUTH_LOCAL_SESSION_UNAVAILABLE", "Local CLI sessions are unavailable while Control Plane authentication is enabled.");
      }
      return json(200, ControlPlaneCliTokenResponseSchema.parse({
        data: {
          sessionToken: state.localSessionToken,
          session: localCliSession,
          authorization: { ...authorization, userId: localUser.id, identityId: "identity_fake_local" },
        },
      }));
    }
    if (path.startsWith("/api/auth/cli/") && (state.sessionRevoked || !knownToken)) {
      return errorResponse(401, "CONTROL_PLANE_AUTH_REQUIRED", "Sign in with a Control Plane CLI session.");
    }
    if (state.sessionRevoked && knownToken && path !== "/api/auth/cli/logout") {
      return errorResponse(401, "CONTROL_PLANE_AUTH_REQUIRED", "Sign in with a Control Plane CLI session.");
    }
    if (options.approvalAutoApprove && method === "GET" && path === "/api/operation-approvals/support") {
      return json(200, { data: { supported: true } });
    }
    if (options.approvalAutoApprove && method === "GET" && /^\/api\/operation-approvals\/[^/]+\/status$/.test(path)) {
      const approval = state.approvalRequests.get(path.split("/")[3]);
      if (!approval) return errorResponse(404, "OPERATION_APPROVAL_NOT_FOUND", "Approval not found.");
      return json(200, { data: { id: approval.id, status: "approved", expiresAt: approval.expiresAt } });
    }
    if (method === "GET" && path === "/api/auth/session") {
      if (bearer === state.localSessionToken) {
        return json(200, { data: { mode: "password", enabled: true, requiresBootstrap: false, authenticated: true, user: localUser, authorization: { ...authorization, userId: localUser.id, identityId: "identity_fake_local" } } });
      }
      if (bearer !== state.sessionToken) return json(200, { data: { mode: "password", enabled: true, requiresBootstrap: false, authenticated: false } });
      return json(200, { data: { mode: "password", enabled: true, requiresBootstrap: false, authenticated: true, user, authorization } });
    }
    if (method === "POST" && path === "/api/auth/cli/logout") return json(200, { data: { ok: true } });
    if (method === "POST" && path === "/api/auth/cli/renew") {
      state.renewalCalls += 1;
      return json(200, { data: { expiresAt: new Date(Date.now() + 14 * DAY).toISOString() } });
    }
    if (method === "GET" && path === "/api/auth/cli/sessions") return json(200, { data: [cliSession] });
    if (method === "GET" && path === "/api/instance-board") return json(200, { data: [instanceEntry] });
    if (method === "PATCH" && /^\/api\/controlled-instances\/[^/]+$/.test(path)) {
      const id = path.split("/").at(-1);
      instanceEntry.name = typeof body?.name === "string" ? body.name : instanceEntry.name;
      return json(200, {
        data: {
          ...createdInstance,
          id,
          name: instanceEntry.name,
          status: "running",
          health: "ok",
          connectionStatus: "online",
          ready: true,
          ...(body?.config ? { config: { ...body.config } } : {}),
          ...(body?.modelSelection ? { modelSelection: body.modelSelection } : {}),
        },
      });
    }
    if (method === "GET" && path === "/api/ai-sessions") {
      if (parsed.searchParams.get("instanceId") && parsed.searchParams.get("instanceId") !== instanceEntry.id) return json(200, { data: { updatedAt: now, instances: [] } });
      return json(200, { data: aiSessionsView });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/mentions$/.test(path)) {
      return json(200, {
        data: {
          sessionId: path.split("/")[5],
          providerSessionId: "prov_fake01",
          cwd: "/workspace",
          candidates: [
            { kind: "skill", name: "imagegen", path: "/skills/imagegen" },
            { kind: "plugin", name: "docs", path: "plugin://docs" },
            { kind: "app", name: "browser", path: "app://browser" },
            { kind: "file", name: "src/app.ts", path: "src/app.ts" },
            { kind: "directory", name: "src", path: "src" },
          ],
          diagnostics: [],
        },
      });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/mentions\/files$/.test(path)) {
      return json(200, {
        data: {
          sessionId: path.split("/")[5],
          cwd: "/workspace",
          query: typeof body?.query === "string" ? body.query : "",
          requestId: "mentions_fake01",
          candidates: [
            { kind: "file", name: "src/app.ts", path: "src/app.ts" },
            { kind: "directory", name: "src", path: "src" },
          ],
          complete: true,
        },
      });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/ai-session-attachments\/drafts$/.test(path)) {
      return json(200, {
        data: {
          id: "cia_fake000000000000000000",
          kind: parsed.searchParams.get("kind") ?? "file",
          name: parsed.searchParams.get("name") ?? "attachment.bin",
          mime: parsed.searchParams.get("mime") ?? "application/octet-stream",
          size: Number(parsed.searchParams.get("size") ?? 0),
          expiresAt: new Date(Date.now() + DAY).toISOString(),
        },
      });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/messages\/[^/]+\/attachments\/[^/]+\/content$/.test(path)) {
      if (path.includes("/cia_missing")) return errorResponse(404, "AI_SESSION_ATTACHMENT_NOT_FOUND", "AI session attachment not found.");
      const bytes = Buffer.from("fake attachment body");
      return new Response(bytes, {
        status: 200,
        headers: {
          "content-type": "text/plain",
          "content-length": String(bytes.byteLength),
          "content-disposition": "attachment; filename*=UTF-8''note.txt",
        },
      });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/(?!(?:history|workspace)$)[^/]+$/.test(path)) {
      return json(200, {
        data: {
          kind: "updated",
          revision: "rev-1",
          detail: {
            id: path.split("/").at(-1),
            cwd: "/workspace",
            subAgents: [],
            queue: { revision: 0, pendingCount: 1, items: [{ id: "queue_fake01", message: "Queued hello", attachments: [], references: [], status: "queued", createdAt: now, updatedAt: now }] },
          },
        },
      });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/turns$/.test(path)) {
      const sessionId = path.split("/")[5];
      return json(200, {
        data: {
          kind: "updated",
          revision: "rev-turns",
          index: {
            sessionId,
            revision: "rev-turns",
            turns: [{
              id: "turn_fake01",
              providerTurnId: "turn_fake01",
              status: "completed",
              phase: "unknown",
              revision: 1,
              startedAt: now,
              updatedAt: now,
              completedAt: now,
              bodyRevision: "rev-body",
            }],
          },
        },
      });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/turns\/[^/]+\/timeline$/.test(path)) {
      const segments = path.split("/");
      return json(200, {
        data: {
          sessionId: segments[5],
          turnId: segments[7],
          items: [
            { id: "item_user01", turnId: segments[7], type: "user-message", text: "Please fix the bug", attachments: [] },
            { id: "item_ai01", turnId: segments[7], type: "ai-message", text: "Fixed." },
            { id: "item_act01", turnId: segments[7], type: "activity", activityKind: "commandExecution", title: "Command", status: "completed", output: "ok" },
          ],
          generatedAt: now,
        },
      });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/turns\/[^/]+$/.test(path)) {
      const segments = path.split("/");
      return json(200, {
        data: {
          kind: "updated",
          revision: "rev-body",
          body: {
            sessionId: segments[5],
            revision: "rev-body",
            turn: {
              id: segments[7],
              status: "completed",
              userMessages: [{ id: "msg_user01", text: "Please fix the bug", attachments: [] }],
              lastMessage: "Fixed.",
              summary: "Fixed.",
            },
          },
        },
      });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/timeline$/.test(path)) {
      const sessionId = path.split("/")[5];
      return json(200, {
        data: {
          sessionId,
          providerSessionId: "prov_fake01",
          items: [
            { id: "item_user01", turnId: "turn_fake01", type: "user-message", text: "Please fix the bug", attachments: [] },
            { id: "item_ai01", turnId: "turn_fake01", type: "ai-message", text: "Fixed." },
          ],
          generatedAt: now,
        },
      });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/(start|stop|restart)$/.test(path)) {
      const action = path.split("/").at(-1);
      return json(200, { data: { id: instanceEntry.id, status: action === "stop" ? "stopping" : action === "start" ? "starting" : "restarting" } });
    }
    if (method === "POST" && path === "/api/controlled-instances") {
      const id = typeof body?.id === "string" ? body.id : createdInstance.id;
      return json(201, {
        data: {
          ...createdInstance,
          id,
          name: body?.name ?? createdInstance.name,
          nodeId: body?.nodeId ?? createdInstance.nodeId,
          status: body?.start ? "starting" : "provisioning",
          startOutcome: body?.start ? { status: "started" } : { status: "not-requested" },
        },
      });
    }
    if (method === "DELETE" && /^\/api\/controlled-instances\/[^/]+$/.test(path)) {
      const id = path.split("/").at(-1);
      if (options.approvalAutoApprove) {
        const approvalId = headers.get("x-task-handoff-approval-id");
        if (!approvalId) {
          const approval = { kind: "operation-approval", id: `approval_fake${state.approvalRequests.size + 1}`, status: "pending", expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() };
          state.approvalRequests.set(approval.id, approval);
          return json(202, { data: approval });
        }
        if (!state.approvalRequests.delete(approvalId)) return errorResponse(403, "OPERATION_APPROVAL_INVALID", "Approval not found.");
      }
      const deleteVolumes = body?.deleteVolumes === true;
      const volume = { role: "workspace", name: `fake-${id}-workspace`, mountPath: "/workspace", status: deleteVolumes ? "deleted" : "retained" };
      if (state.deleteIncomplete) {
        const failed = { role: "data", name: `fake-${id}-data`, mountPath: "/data", status: "failed", error: { code: "INSTANCE_VOLUME_IDENTITY_MISMATCH", message: "volume identity mismatch" } };
        return json(200, {
          data: {
            instanceId: id,
            containerDeleted: true,
            completed: false,
            deletedVolumes: [],
            retainedVolumes: [volume],
            volumeResults: [failed],
          },
        });
      }
      return json(200, {
        data: {
          instanceId: id,
          containerDeleted: true,
          completed: true,
          deletedVolumes: deleteVolumes ? [volume] : [],
          retainedVolumes: deleteVolumes ? [] : [volume],
          volumeResults: [volume],
        },
      });
    }
    if (method === "GET" && path === "/api/nodes") return json(200, { data: [nodeEntry] });
    if (method === "PATCH" && /^\/api\/nodes\/[^/]+$/.test(path)) {
      nodeEntry.name = typeof body?.name === "string" ? body.name : nodeEntry.name;
      return json(200, { data: { id: nodeEntry.id, name: nodeEntry.name } });
    }
    if (method === "GET" && path === "/api/models") return json(200, { data: { models: [modelEntry] } });
    if (method === "GET" && path === "/api/users") return json(200, { data: [user] });
    if (method === "GET" && /^\/api\/users\/[^/]+$/.test(path)) return json(200, { data: userDetail });
    if (method === "GET" && /^\/api\/users\/[^/]+\/sessions$/.test(path)) return json(200, { data: [userSession] });
    if (method === "DELETE" && /^\/api\/users\/[^/]+\/sessions\/[^/]+$/.test(path)) return json(200, { data: { revoked: true } });
    if (method === "GET" && path === "/api/app-sessions") {
      return json(200, { data: { updatedAt: now, instances: [{ instanceId: instanceEntry.id, streamId: "stream_fake01", appSessions: { runningCount: 2, problemCount: 0, sessions: [appSession, guiAppSession], updatedAt: now } }] } });
    }
    if (method === "POST" && path === `/api/controlled-instances/${instanceEntry.id}/apps/sessions`) {
      return json(201, { data: { ...appSession, id: "appsess_new001", appId: body?.appId ?? appSession.appId, status: "starting" } });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/apps\/sessions\/[^/]+\/stop$/.test(path)) {
      return json(200, { data: { ...appSession, status: "stopped" } });
    }
    if (method === "PATCH" && /^\/api\/controlled-instances\/[^/]+\/apps\/sessions\/[^/]+$/.test(path)) {
      const sessionId = path.split("/").at(-1);
      const session = [appSession, guiAppSession].find((entry) => entry.id === sessionId) ?? appSession;
      return json(200, { data: { ...session, title: typeof body?.title === "string" ? body.title : session.title, updatedAt: now } });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/apps\/sessions\/[^/]+\/access$/.test(path)) {
      const sessionId = path.split("/").at(-2);
      const session = [appSession, guiAppSession].find((entry) => entry.id === sessionId);
      if (!session) return errorResponse(404, "APP_SESSION_NOT_FOUND", "App session was not found.");
      if (session.kind !== "gui") return errorResponse(409, "APP_SESSION_ACCESS_UNAVAILABLE", "This app session does not expose a VNC view.");
      return json(200, { data: { mode: "vnc", url: "/apps/access/vnc?token=lease_fake", token: "lease_fake", expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() } });
    }
    if (method === "DELETE" && /^\/api\/controlled-instances\/[^/]+\/apps\/sessions\/[^/]+\/access$/.test(path)) {
      return json(200, { data: { revoked: body?.token === "lease_fake" } });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/apps\/sessions\/[^/]+\/restart$/.test(path)) {
      return json(200, { data: { ...appSession, id: "appsess_restarted1", status: "running", updatedAt: now } });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/apps\/sessions\/[^/]+\/logs$/.test(path)) {
      const sessionId = path.split("/").at(-2);
      const requested = Number(parsed.searchParams.get("maxBytes") || 65536);
      return json(200, { data: {
        sessionId,
        logDir: `/data/instances/${instanceEntry.id}/apps/${sessionId}/logs`,
        maxBytes: requested,
        files: [
          { name: "session.log", size: 4096, updatedAt: now, truncated: false, content: "fake log line 1\nfake log line 2\n" },
        ],
      } });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/apps\/sessions\/[^/]+\/terminal-snapshot$/.test(path)) {
      const sessionId = path.split("/").at(-2);
      if (sessionId === "appsess_missing1") return errorResponse(404, "APP_SESSION_NOT_FOUND", "App session was not found.");
      if (sessionId === "appsess_stopped1") return errorResponse(409, "APP_TERMINAL_SNAPSHOT_UNAVAILABLE", "Terminal snapshot is unavailable for this App session.");
      const requestedLines = Number(parsed.searchParams.get("tail") || 200);
      const content = "fake terminal line 1\nfake terminal line 2";
      return json(200, { data: {
        instanceId: instanceEntry.id,
        appSessionId: sessionId,
        title: "Fake terminal session",
        status: "running",
        cwd: "/workspace/fake",
        content,
        requestedLines,
        lineCount: 5,
        columnCount: 80,
        byteCount: Buffer.byteLength(content),
        truncated: requestedLines < 5,
        capturedAt: now,
      } });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/apps\/sessions\/[^/]+\/screenshot$/.test(path)) {
      const sessionId = path.split("/").at(-2);
      if (sessionId === appSession.id) return errorResponse(409, "APP_SCREENSHOT_UNAVAILABLE", "Screenshots are only available for GUI sessions.");
      const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
      return binary(200, png, "image/png");
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/apps\/catalog$/.test(path)) {
      return json(200, { data: { items: [
        { id: "codex", name: "Codex", kind: "tty", description: "OpenAI Codex CLI in the task workspace." },
        { id: "chromium", name: "Chromium", kind: "gui" },
      ] } });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/apps\/catalog\/custom$/.test(path)) {
      return json(200, { data: { schemaVersion: 1, items: [{ id: "notepad", name: "Notepad", kind: "gui", command: "notepad" }] } });
    }
    if (method === "PATCH" && /^\/api\/controlled-instances\/[^/]+\/apps\/catalog\/custom$/.test(path)) {
      return json(200, { data: { schemaVersion: 1, items: Array.isArray(body?.items) ? body.items : [] } });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/apps\/management$/.test(path)) {
      const activeJobs = [...state.jobs.values()].filter((job) => !["succeeded", "failed", "cancelled", "interrupted"].includes(job.state));
      return json(200, { data: { ...appManagementSnapshot, activeJobs, recentJobs: [...state.jobs.values()] } });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/apps\/[^/]+\/(install|uninstall|update)$/.test(path)) {
      const segments = path.split("/");
      const appId = segments.at(-2);
      const operation = segments.at(-1);
      const job = { id: `appjob_${operation}_01`, appId, operation, state: "queued", phase: "queued", requestedAt: now, updatedAt: now, ...(body?.requestId ? { requestId: body.requestId } : {}) };
      state.jobs.set(job.id, job);
      return json(202, { data: { job } });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/apps\/[^/]+\/update-check$/.test(path)) {
      const appId = path.split("/").at(-2);
      return json(200, { data: { check: { appId, status: "update-available", installedVersion: "1.2.3", latestVersion: "1.3.0", checkedAt: now } } });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/apps\/jobs\/[^/]+$/.test(path)) {
      const jobId = path.split("/").at(-1);
      const job = state.jobs.get(jobId);
      if (!job) return errorResponse(404, "APP_MANAGEMENT_JOB_NOT_FOUND", "App management job was not found.");
      const polls = (state.jobPolls.get(jobId) ?? 0) + 1;
      state.jobPolls.set(jobId, polls);
      if (polls >= 2) Object.assign(job, { state: "succeeded", phase: "done", progress: { current: 1, total: 1 }, logTail: `${job.operation} finished`, finishedAt: now, updatedAt: now });
      else Object.assign(job, { state: "running", phase: job.operation === "install" ? "installing" : job.operation === "update" ? "updating" : "uninstalling", updatedAt: now });
      return json(200, { data: { job } });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/apps\/[^/]+\/profiles$/.test(path)) {
      const appId = path.split("/").at(-2);
      return json(200, { data: { appId, defaultProfileId: appProfile.id, profiles: [appProfile], observedAt: now } });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/apps\/[^/]+\/profiles$/.test(path)) {
      return json(200, { data: { ...appProfile, id: "appprof_new001", name: body?.name ?? "New profile", isDefault: false } });
    }
    if (method === "PATCH" && /^\/api\/controlled-instances\/[^/]+\/apps\/[^/]+\/profiles\/[^/]+$/.test(path)) {
      return json(200, { data: { ...appProfile, id: path.split("/").at(-1), name: body?.name ?? appProfile.name, isDefault: false, updatedAt: now } });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/apps\/[^/]+\/profiles\/[^/]+\/default$/.test(path)) {
      return json(200, { data: { ...appProfile, id: path.split("/").at(-2), isDefault: true, updatedAt: now } });
    }
    if (method === "DELETE" && /^\/api\/controlled-instances\/[^/]+\/apps\/[^/]+\/profiles\/[^/]+$/.test(path)) {
      return json(200, { data: { removed: true } });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/workspace$/.test(path)) {
      return json(200, { data: { availability: "available", currentBranch: "main" } });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/workspace\/checkout$/.test(path)) {
      return json(200, { data: { availability: "available", currentBranch: body?.branch ?? "main" } });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/transcript$/.test(path)) {
      return json(200, { data: {
        path: "/home/agent/.codex/sessions/2026/10/05/rollout-fake.jsonl",
        lineCount: 42,
        tail: "fake transcript line 1\nfake transcript line 2",
      } });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/story-content$/.test(path)) {
      return json(200, { data: { storyId: story.id, documents: [storyDocument] } });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/story-content\/preview$/.test(path)) {
      const storyPath = parsed.searchParams.get("storyPath") || "intro.md";
      const content = "# Fake story\n\nBody text.\n";
      return json(200, { data: { storyPath, revision: "b".repeat(64), content, size: content.length } });
    }
    if (method === "GET" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/history$/.test(path)) {
      return json(200, { data: { items: [{
        id: "ais_fake0000002",
        agent: "claude",
        creationSource: "ai-session",
        providerSessionId: "prov_history_01",
        cwd: "/workspace",
        lastActiveAt: now,
        archivedAt: now,
      }] } });
    }
    if (method === "POST" && path === `/api/controlled-instances/${instanceEntry.id}/ai-sessions`) {
      return json(201, { data: { disposition: "created", aiSessionId: "ais_created0001", providerSessionId: "prov_created01", creationSource: "ai-session" } });
    }
    if (method === "PUT" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/title$/.test(path)) {
      return json(200, { data: { disposition: "renamed", aiSessionId: path.split("/").at(-2), title: body?.title ?? "" } });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/fork$/.test(path)) {
      return json(200, { data: { disposition: "created", aiSessionId: "ais_forked0001", providerSessionId: "prov_fork01", creationSource: "ai-session" } });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/close$/.test(path)) {
      return json(200, { data: { disposition: "closed", aiSessionId: path.split("/")[5], providerSessionId: "prov_close01", creationSource: "ai-session" } });
    }
    if (method === "PUT" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/story$/.test(path)) {
      const sessionId = path.split("/")[5];
      return json(200, { data: { sessionId, ...(typeof body?.storyId === "string" ? { storyId: body.storyId } : {}) } });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/open-app$/.test(path)) {
      return json(200, { data: { disposition: "opened", aiSessionId: path.split("/")[5], providerSessionId: "prov_openapp1", appSessionId: "appsess_fake001", creationSource: "ai-session" } });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/commands$/.test(path)) {
      return json(200, { data: { command: body?.command ?? "review", ...(typeof body?.argument === "string" ? { value: body.argument } : {}), turnId: "turn_fake01" } });
    }
    if (method === "PUT" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/model-selection$/.test(path)) {
      return json(200, { data: { sessionId: path.split("/")[5], accepted: true } });
    }
    if (method === "PUT" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/reasoning-effort$/.test(path)) {
      return json(200, { data: { sessionId: path.split("/")[5], accepted: true } });
    }
    if (method === "PATCH" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/queue\/reorder$/.test(path)) {
      return json(200, { data: { sessionId: path.split("/")[5], queueRevision: 2, action: "reorder" } });
    }
    if (method === "PATCH" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/queue\/[^/]+$/.test(path)) {
      return json(200, { data: { sessionId: path.split("/")[5], queueRevision: 1, action: "edit", queueId: path.split("/").at(-1) } });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/(messages|interrupt|approval|resume|read)$/.test(path)) {
      const sessionId = path.split("/")[4];
      const action = path.split("/").at(-1);
      const payload = action === "messages"
        ? { sessionId, provider: "codex", action: "send", turnId: "turn_fake01", messageId: "msg_fake01" }
        : action === "interrupt"
          ? { sessionId, provider: "codex", action: "interrupt" }
          : action === "approval"
            ? { sessionId, provider: "codex", action: "approval", decision: body?.decision ?? "allow" }
            : action === "resume"
              ? { disposition: "resumed", aiSessionId: sessionId, providerSessionId: "prov_fake01", creationSource: "ai-session" }
              : { sessionId, unread: false };
      return json(200, { data: payload });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/queue\/[^/]+\/(steer|retry)$/.test(path)) {
      const segments = path.split("/");
      const queueId = segments.at(-2);
      const action = segments.at(-1);
      return action === "steer"
        ? json(200, { data: { sessionId: segments[4], provider: "codex", action: "steer", queueId } })
        : json(200, { data: { sessionId: segments[4], queueRevision: 1, action: "retry", queueId } });
    }
    if (method === "DELETE" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/queue\/[^/]+$/.test(path)) {
      const segments = path.split("/");
      return json(200, { data: { sessionId: segments[4], queueRevision: 1, action: "remove", queueId: segments.at(-1) } });
    }
    if (method === "GET" && path === "/api/local-assistant-story") {
      return json(200, { data: { status: "available", snapshot: assistantSnapshot } });
    }
    if (method === "PUT" && path === "/api/local-assistant-story/workspace") {
      if (body?.input?.cwdFolderId === "folder_conflict") {
        return errorResponse(409, "ASSISTANT_STORY_WORKSPACE_CONFLICT", "The assistant workspace is invalid for the target instance.");
      }
      assistantSnapshot = {
        ...assistantSnapshot,
        assistant: {
          ...assistantSnapshot.assistant,
          targetInstanceId: body?.input?.targetInstanceId ?? assistantSnapshot.assistant.targetInstanceId,
          cwdFolderId: body?.input?.cwdFolderId ?? assistantSnapshot.assistant.cwdFolderId,
          revision: assistantSnapshot.assistant.revision + 1,
          updatedAt: now,
        },
      };
      return json(200, { data: assistantSnapshot });
    }
    if (method === "POST" && (path === "/api/local-assistant-story/hide" || path === "/api/local-assistant-story/show")) {
      assistantSnapshot = {
        ...assistantSnapshot,
        assistant: {
          ...assistantSnapshot.assistant,
          ...(path.endsWith('/hide') ? { hiddenAt: now } : { hiddenAt: undefined }),
          revision: assistantSnapshot.assistant.revision + 1,
          updatedAt: now,
        },
      };
      return json(200, { data: assistantSnapshot });
    }
    if (method === "GET" && path === "/api/stories") return json(200, { data: { stories: [story], unavailableNodeIds: [] } });
    if (method === "POST" && path === "/api/stories") return json(201, { data: { ...story, id: "story_new00000001", title: body?.input?.title ?? story.title } });
    if (method === "PATCH" && /^\/api\/stories\/[^/]+$/.test(path)) return json(200, { data: { ...story, ...(body?.input ?? {}) } });
    if (method === "POST" && /^\/api\/stories\/[^/]+\/(archive|restore)$/.test(path)) {
      const archivedAt = path.endsWith("archive") ? now : undefined;
      return json(200, { data: archivedAt ? { ...story, archivedAt } : story });
    }
    if (method === "DELETE" && /^\/api\/stories\/[^/]+$/.test(path)) return json(200, { data: { deleted: true } });
    if (method === "POST" && /^\/api\/stories\/[^/]+\/documents\/order$/.test(path)) {
      const order = body?.input?.storyPaths ?? [];
      return json(200, { data: { ...story, documents: order.map((storyPath) => ({ ...storyDocument, storyPath })) } });
    }
    if (method === "PATCH" && /^\/api\/stories\/[^/]+\/documents\//.test(path)) {
      return json(200, { data: { ...story, documents: [{ ...storyDocument, ...(body?.input ?? {}) }] } });
    }
    if (method === "DELETE" && /^\/api\/stories\/[^/]+\/documents\//.test(path)) return json(200, { data: { deleted: true } });
    if (method === "GET" && /^\/api\/stories\/[^/]+\/automations$/.test(path)) return json(200, { data: { automations: [automationStatus] } });
    if (method === "POST" && /^\/api\/stories\/[^/]+\/automations$/.test(path)) {
      const input = body?.input ?? {};
      return json(201, { data: { ...automationStatus, automation: { ...automation, ...input, id: "auto_new0000001" }, effectiveStatus: input.enabled === false ? "disabled" : "scheduled" } });
    }
    if (method === "PATCH" && /^\/api\/stories\/[^/]+\/automations\/[^/]+$/.test(path)) {
      const input = body?.input ?? {};
      return json(200, { data: { ...automationStatus, automation: { ...automation, ...input }, effectiveStatus: input.enabled === false ? "disabled" : automationStatus.effectiveStatus } });
    }
    if (method === "DELETE" && /^\/api\/stories\/[^/]+\/automations\/[^/]+$/.test(path)) return json(200, { data: { deleted: true } });
    if (method === "GET" && /^\/api\/stories\/[^/]+\/automations\/[^/]+\/runs$/.test(path)) return json(200, { data: { runs: [automationRun] } });
    if (method === "GET" && /^\/api\/stories\/[^/]+\/automations\/[^/]+$/.test(path)) return json(200, { data: automationStatus });
    if (method === "POST" && /^\/api\/stories\/[^/]+\/automations\/[^/]+\/(enable|disable)$/.test(path)) {
      const enabled = path.endsWith("enable");
      return json(200, { data: { ...automationStatus, automation: { ...automation, enabled }, effectiveStatus: enabled ? "scheduled" : "disabled" } });
    }
    if (method === "POST" && /^\/api\/stories\/[^/]+\/automations\/[^/]+\/run$/.test(path)) return json(200, { data: automationRun });
    if (method === "GET" && /^\/api\/stories\/[^/]+$/.test(path)) return json(200, { data: story });
    if (method === "GET" && path === "/api/triggers") return json(200, { data: { updatedAt: now, triggers: [triggerProjection] } });
    if (method === "POST" && path === "/api/triggers") {
      state.createdTriggerInput = body;
      return json(201, { data: { ...triggerConfig, id: triggerConfig.configHash } });
    }
    if (method === "PUT" && /^\/api\/triggers\/[^/]+$/.test(path)) {
      return json(200, { data: { trigger: { ...triggerConfig, id: triggerConfig.configHash }, partialFailures: [] } });
    }
    if (method === "DELETE" && /^\/api\/triggers\/[^/]+$/.test(path)) return json(200, { data: { deletedTemplate: true, partialFailures: [] } });
    if (method === "POST" && /^\/api\/triggers\/[^/]+\/apply$/.test(path)) {
      const instanceIds = Array.isArray(body?.instanceIds) ? body.instanceIds : [];
      return json(200, { data: { configHash: triggerConfig.configHash, results: instanceIds.map((instanceId) => ({ instanceId, applied: true })) } });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/triggers$/.test(path)) {
      return json(200, { data: { config: triggerConfig, deployment: triggerDeployment } });
    }
    if (method === "DELETE" && /^\/api\/controlled-instances\/[^/]+\/ai-sessions\/[^/]+\/triggers\/[^/]+$/.test(path)) {
      return json(200, { data: { deleted: true } });
    }
    if (method === "POST" && /^\/api\/controlled-instances\/[^/]+\/triggers\/[^/]+\/run$/.test(path)) {
      return json(200, { data: { trigger: sessionTrigger, run: triggerRun } });
    }
    return errorResponse(404, "CONTROL_PLANE_NOT_FOUND", `No fake route for ${method} ${path}.`);
  }

  return {
    origin,
    state,
    fetchImpl,
    user,
    authorization,
    identityPayload,
    instanceEntry,
    aiSessionsView,
    nodeEntry,
    appSession,
    guiAppSession,
    modelEntry,
    userDetail,
    story,
    automation,
    automationStatus,
    automationRun,
    triggerProjection,
    authorizationDetail,
    approveBrowser() {
      state.approved = true;
    },
    paths() {
      return state.calls.map((call) => `${call.method} ${call.path}`);
    },
  };
}
