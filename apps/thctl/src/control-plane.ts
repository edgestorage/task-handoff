import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import { z } from "zod";
import { ApprovalPendingSchema, ApprovalWaitSchema } from "@task-handoff/protocol/operation-approvals";
import {
  controlPlaneIdentitySigningInput,
  supportsControlPlaneCliSessions,
  supportsControlPlaneLocalCliSessions,
  ControlPlanePublicIdentityDocumentSchema,
  type ControlPlanePublicIdentityPayload,
} from "@task-handoff/protocol/control-plane-access";
import { createControlPlaneClient, type ControlPlaneClient, type ControlPlaneClientTransport } from "@task-handoff/control-plane-client";
import { cliClientInfo } from "./client-info.ts";
import type { CliCredential, CliProfile, CliProfileStore } from "./config.ts";
import { ThctlError, CLI_EXIT_CODES, networkError, protocolError, routeMissingError, serverError } from "./errors.ts";
import { waitForOperationApproval, type ApprovalWaitContext } from "./operation-approvals.ts";

const CLOCK_SKEW_MS = 60_000;
/** Ed25519 SPKI 前缀；Node 不能直接从裸公钥构造 KeyObject，这里补 DER 头。 */
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    details: z.record(z.string(), z.unknown()).optional(),
    retryable: z.boolean().optional(),
  }).loose(),
}).loose();

export function requestUrl(origin: string, route: string) {
  if (!route.startsWith("/") || route.startsWith("//")) {
    throw protocolError("Control Plane routes must be same-origin absolute paths.", { route });
  }
  const url = new URL(route, origin);
  if (url.origin !== origin) {
    throw protocolError("A thctl request cannot leave its verified Control Plane origin.", { route, origin });
  }
  return url.toString();
}

export function verifyControlPlaneIdentityPayload(
  document: z.infer<typeof ControlPlanePublicIdentityDocumentSchema>,
  now = Date.now(),
) {
  const { payload, signature } = document.data;
  const issuedAt = Date.parse(payload.issuedAt);
  const expiresAt = Date.parse(payload.expiresAt);
  if (issuedAt > now + CLOCK_SKEW_MS || expiresAt <= now || expiresAt <= issuedAt) {
    throw new ThctlError("CLI_IDENTITY_STALE", "The Control Plane identity document is expired or its clock is invalid.", CLI_EXIT_CODES.identity);
  }
  const publicKeyBytes = Buffer.from(payload.publicKey.value, "base64url");
  const digest = createHash("sha256").update(publicKeyBytes).digest("base64url");
  if (`sha256:${digest}` !== payload.publicKey.fingerprint) {
    throw new ThctlError("CLI_IDENTITY_FINGERPRINT_INVALID", "The Control Plane public key fingerprint is invalid.", CLI_EXIT_CODES.identity);
  }
  let key;
  try {
    key = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, publicKeyBytes]), format: "der", type: "spki" });
  } catch {
    throw new ThctlError("CLI_IDENTITY_KEY_INVALID", "The Control Plane public key is not a valid Ed25519 key.", CLI_EXIT_CODES.identity);
  }
  const message = Buffer.from(controlPlaneIdentitySigningInput(payload), "utf8");
  if (!verifySignature(null, message, key, Buffer.from(signature, "base64url"))) {
    throw new ThctlError("CLI_IDENTITY_SIGNATURE_INVALID", "The Control Plane identity signature is invalid.", CLI_EXIT_CODES.identity);
  }
  return payload;
}

export type ThctlTransportOptions = {
  origin: string;
  fetchImpl: typeof fetch;
  sessionToken?: () => string | undefined;
  onUnauthorized?: () => void;
  /** 受管本地信任凭证被服务端拒绝时重新签发；返回 true 时用新凭证把本次请求重试一次。 */
  refreshCredential?: () => Promise<boolean>;
  approvalWait?: ApprovalWaitContext;
};

/** 所有网络访问都经过共享 client；这里只实现 transport 接口（凭证注入与错误归一）。 */
export function createThctlTransport(options: ThctlTransportOptions): ControlPlaneClientTransport {
  const transport: ControlPlaneClientTransport = {
    async request<T>(path: string, schema: z.ZodType<T>, init: RequestInit = {}) {
      let refreshed = false;
      let approvalId: string | undefined;
      for (;;) {
        const headers = new Headers(init.headers);
        headers.set("accept", "application/json");
        if (approvalId) headers.set("x-task-handoff-approval-id", approvalId);
        const token = options.sessionToken?.();
        if (token) headers.set("authorization", `Bearer ${token}`);
        let response: Response;
        try {
          response = await options.fetchImpl(requestUrl(options.origin, path), { ...init, headers, redirect: "error" });
        } catch (error) {
          if (error instanceof ThctlError) throw error;
          throw networkError(`Could not reach ${options.origin}: ${error instanceof Error ? error.message : String(error)}`, { origin: options.origin });
        }
        const text = await response.text().catch(() => "");
        let body: unknown;
        if (text) {
          try {
            body = JSON.parse(text);
          } catch {
            throw protocolError("The Control Plane returned a non-JSON response.", { status: response.status, path });
          }
        }
        if (!response.ok) {
          const envelope = ErrorEnvelopeSchema.safeParse(body);
          if (response.status === 401) {
            options.onUnauthorized?.();
            // 本地信任会话被撤销/轮换时同一命令内重新签发；401 未进入业务处理，重试是安全的。
            if (!refreshed && options.refreshCredential && await options.refreshCredential()) {
              refreshed = true;
              continue;
            }
          }
          if (!envelope.success) {
            // 无结构化错误信封的 404/405/501 表示服务端未注册该路由；交回命令层归一为能力缺失。
            const method = (init.method ?? "GET").toUpperCase();
            if (response.status === 404 || response.status === 405 || response.status === 501) {
              throw routeMissingError(response.status, method, path);
            }
            throw serverError(response.status, `HTTP_${response.status}`, `Control Plane request failed with HTTP ${response.status}.`, { path });
          }
          const { code, message, details, retryable } = envelope.data.error;
          throw serverError(response.status, code, message, { ...details, ...(retryable === undefined ? {} : { retryable }), path });
        }
        if (response.status === 202 && (init.method ?? "GET").toUpperCase() !== "GET") {
          const pending = z.object({ data: ApprovalPendingSchema }).safeParse(body);
          if (pending.success) {
            if (approvalId || !options.approvalWait) {
              throw protocolError("The Control Plane returned an unsupported or repeated approval request.", { path });
            }
            const wait = pending.data.data;
            const approvalPath = `/api/operation-approvals/${encodeURIComponent(wait.id)}`;
            await waitForOperationApproval(
              wait,
              options.approvalWait,
              async () => (await transport.request(`${approvalPath}/status`, z.object({ data: ApprovalWaitSchema }))).data,
              () => transport.request(approvalPath, z.object({ data: z.object({ cancelled: z.boolean() }) }), { method: "DELETE" }),
            );
            approvalId = wait.id;
            continue;
          }
        }
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
          throw protocolError("The Control Plane response does not match the expected protocol schema.", {
            path,
            issues: parsed.error.issues.slice(0, 5).map((issue) => ({ path: issue.path.join("."), code: issue.code, message: issue.message })),
          });
        }
        return parsed.data;
      }
    },
    async requestBinary(path: string, init: RequestInit = {}) {
      const headers = new Headers(init.headers);
      headers.set("accept", "application/octet-stream, application/gzip, */*");
      const token = options.sessionToken?.();
      if (token) headers.set("authorization", `Bearer ${token}`);
      let response: Response;
      try {
        response = await options.fetchImpl(requestUrl(options.origin, path), { ...init, headers, redirect: "error" });
      } catch (error) {
        if (error instanceof ThctlError) throw error;
        throw networkError(`Could not reach ${options.origin}: ${error instanceof Error ? error.message : String(error)}`, { origin: options.origin });
      }
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        let envelope: unknown;
        if (text) {
          try {
            envelope = JSON.parse(text);
          } catch {
            // 非 JSON 错误体只能按状态码归一。
          }
        }
        if (response.status === 401) options.onUnauthorized?.();
        // 有结构化错误信封时它才是权威错误；只有无信封的 404/405/501 才表示路由缺失。
        const parsed = ErrorEnvelopeSchema.safeParse(envelope);
        if (parsed.success) {
          const { code, message, details, retryable } = parsed.data.error;
          throw serverError(response.status, code, message, { ...details, ...(retryable === undefined ? {} : { retryable }), path });
        }
        if (response.status === 404 || response.status === 405 || response.status === 501) {
          throw routeMissingError(response.status, (init.method ?? "GET").toUpperCase(), path);
        }
        throw serverError(response.status, `HTTP_${response.status}`, `Control Plane request failed with HTTP ${response.status}.`, { path });
      }
      const disposition = response.headers.get("content-disposition") ?? "";
      const filename = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(disposition)?.[1];
      return {
        body: new Uint8Array(await response.arrayBuffer()),
        ...(filename ? { filename: decodeURIComponent(filename) } : {}),
        ...(response.headers.get("content-type") ? { contentType: response.headers.get("content-type") as string } : {}),
      };
    },
  };
  return transport;
}

export type VerifiedControlPlaneIdentity = {
  payload: ControlPlanePublicIdentityPayload;
  origin: string;
};

export async function fetchControlPlaneIdentity(origin: string, fetchImpl: typeof fetch): Promise<VerifiedControlPlaneIdentity> {
  const transport = createThctlTransport({ origin, fetchImpl });
  const client = createControlPlaneClient(transport);
  let document: z.infer<typeof ControlPlanePublicIdentityDocumentSchema>;
  try {
    document = await client.auth.identity();
  } catch (error) {
    if (error instanceof ThctlError && (error.exitCode === CLI_EXIT_CODES.notFound || error.code === "CLI_ROUTE_MISSING")) {
      throw new ThctlError(
        "CLI_IDENTITY_UNAVAILABLE",
        `${origin} did not return a Control Plane identity document. Check the address and that the Control Plane is running.`,
        CLI_EXIT_CODES.identity,
      );
    }
    throw error;
  }
  return { payload: verifyControlPlaneIdentityPayload(document), origin };
}

export function assertProfileIdentity(profile: CliProfile, identity: VerifiedControlPlaneIdentity) {
  const { payload } = identity;
  if (profile.origin !== identity.origin) {
    throw new ThctlError("CLI_PROFILE_ORIGIN_CHANGED", `Profile \`${profile.label}\` points at ${profile.origin}, not ${identity.origin}.`, CLI_EXIT_CODES.identity);
  }
  if (profile.controlPlaneId !== payload.controlPlaneId || profile.fingerprint !== payload.publicKey.fingerprint) {
    throw new ThctlError(
      "CLI_IDENTITY_CHANGED",
      `The Control Plane identity for \`${profile.label}\` changed. Run \`thctl profile trust ${profile.label} --yes\` after verifying the new fingerprint ${payload.publicKey.fingerprint}.`,
      CLI_EXIT_CODES.identity,
      {
        profile: profile.label,
        expectedControlPlaneId: profile.controlPlaneId,
        expectedFingerprint: profile.fingerprint,
        actualControlPlaneId: payload.controlPlaneId,
        actualFingerprint: payload.publicKey.fingerprint,
      },
    );
  }
}

/** 本地信任只对 loopback origin 生效；http 是本地明文约定，https 走普通远程授权。 */
export function isLoopbackOrigin(origin: string) {
  try {
    const url = new URL(origin);
    return url.protocol === "http:"
      && (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]");
  } catch {
    return false;
  }
}

export function assertCliCapability(profile: CliProfile, identity: VerifiedControlPlaneIdentity) {
  const capabilities = identity.payload.capabilities;
  if (supportsControlPlaneCliSessions(capabilities)) return;
  if (supportsControlPlaneLocalCliSessions(capabilities) && isLoopbackOrigin(profile.origin)) return;
  if (supportsControlPlaneLocalCliSessions(capabilities)) {
    throw new ThctlError(
      "CLI_LOCAL_SESSION_UNAVAILABLE_REMOTE",
      `${profile.origin} runs with Control Plane authentication disabled and only issues CLI sessions to clients on the same machine. Run thctl on that machine, or enable user management to sign in with \`thctl login\`.`,
      CLI_EXIT_CODES.capability,
      { profile: profile.label, origin: profile.origin, protocolVersion: identity.payload.protocolVersion },
    );
  }
  throw new ThctlError(
    "CLI_CAPABILITY_MISSING",
    `The Control Plane at ${profile.origin} does not declare the \`cliSessions\` capability. Upgrade it to the release that ships the Control Plane CLI endpoints.`,
    CLI_EXIT_CODES.capability,
    { profile: profile.label, origin: profile.origin, protocolVersion: identity.payload.protocolVersion },
  );
}

/** 本地信任会话自动签发：仅 loopback + `localCliSessions` 且没有任何本地凭证时调用。 */
async function acquireLocalTrustCredential(options: {
  profile: CliProfile;
  identity: VerifiedControlPlaneIdentity;
  fetchImpl: typeof fetch;
  secrets: ReturnType<CliProfileStore["secrets"]>;
}): Promise<CliCredential | undefined> {
  const { profile, identity, fetchImpl, secrets } = options;
  if (!supportsControlPlaneLocalCliSessions(identity.payload.capabilities)) return undefined;
  if (!isLoopbackOrigin(profile.origin)) return undefined;
  const client = createControlPlaneClient(createThctlTransport({ origin: profile.origin, fetchImpl }));
  const session = await client.auth.cliLocalSession({ client: cliClientInfo() });
  const credential: CliCredential = {
    sessionToken: session.sessionToken,
    sessionId: session.session.id,
    expiresAt: session.session.expiresAt,
    mode: "local-trust",
    savedAt: new Date().toISOString(),
  };
  secrets.write(profile.label, credential);
  return credential;
}

export type ThctlConnection = {
  profile: CliProfile;
  identity: VerifiedControlPlaneIdentity;
  client: ControlPlaneClient;
  store: CliProfileStore;
  /** True only when every HTTP and WebSocket command is brokered by a controlled instance. */
  managed: boolean;
  webSocketTarget: (options: {
    path: string;
    subprotocols?: readonly string[];
    writeConfirmed?: boolean;
  }) => {
    url: string;
    authorization: string;
    subprotocols?: readonly string[];
    onUnauthorized?: () => void;
  };
};

export function directWebSocketTarget(
  origin: string,
  resolveToken: () => string | undefined,
  onUnauthorized: () => void,
  options: { path: string; subprotocols?: readonly string[] },
) {
  const token = resolveToken();
  if (!token) {
    throw new ThctlError("CLI_NOT_AUTHENTICATED", "No CLI session is stored for this profile. Run `thctl login`.", CLI_EXIT_CODES.notAuthenticated);
  }
  const url = new URL(requestUrl(origin, options.path));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return {
    url: url.toString(),
    authorization: `Bearer ${token}`,
    ...(options.subprotocols ? { subprotocols: options.subprotocols } : {}),
    onUnauthorized,
  };
}

export async function connectToControlPlane(options: {
  store: CliProfileStore;
  profile: CliProfile;
  fetchImpl: typeof fetch;
  withSession?: boolean;
  approvalWait?: ApprovalWaitContext;
}) {
  const { store, profile, fetchImpl } = options;
  const identity = await fetchControlPlaneIdentity(profile.origin, fetchImpl);
  assertProfileIdentity(profile, identity);
  assertCliCapability(profile, identity);
  const secrets = store.secrets();
  let credential = options.withSession === false ? undefined : secrets.read(profile.label);
  if (credential?.expiresAt && Date.parse(credential.expiresAt) <= Date.now()) {
    secrets.remove(profile.label);
    credential = undefined;
  }
  let mintedLocalTrust = false;
  if (options.withSession !== false && !credential) {
    credential = await acquireLocalTrustCredential({ profile, identity, fetchImpl, secrets });
    mintedLocalTrust = Boolean(credential);
  }
  if (options.withSession !== false && !credential) {
    throw new ThctlError(
      "CLI_NOT_AUTHENTICATED",
      `No CLI session stored for \`${profile.label}\`. Run \`thctl login\`.`,
      CLI_EXIT_CODES.notAuthenticated,
      { profile: profile.label },
    );
  }
  const localTrust = credential?.mode === "local-trust";
  const transport = createThctlTransport({
    origin: profile.origin,
    fetchImpl,
    approvalWait: options.approvalWait,
    sessionToken: credential ? () => secrets.read(profile.label)?.sessionToken : undefined,
    onUnauthorized: credential ? () => secrets.remove(profile.label) : undefined,
    ...(localTrust
      ? {
        refreshCredential: async () => {
          secrets.remove(profile.label);
          const minted = await acquireLocalTrustCredential({ profile, identity, fetchImpl, secrets });
          return Boolean(minted);
        },
      }
      : {}),
  });
  const refreshed = refreshProfileSnapshot(profile, identity);
  const client = createControlPlaneClient(transport);
  // disabled 模式不会对失效 bearer 返回 401，而是回退匿名：本地信任凭证必须先验证会话仍然有效，
  // 否则请求会以 system actor 归属。被撤销/轮换时同一命令内重新签发。
  if (credential?.mode === "local-trust" && !mintedLocalTrust) {
    const session = await client.auth.session();
    if (!session.authenticated || !session.user) {
      await acquireLocalTrustCredential({ profile, identity, fetchImpl, secrets });
    }
  }
  return {
    profile: refreshed,
    identity,
    client,
    store,
    managed: false,
    webSocketTarget: (options) => directWebSocketTarget(
      profile.origin,
      () => secrets.read(profile.label)?.sessionToken,
      () => secrets.remove(profile.label),
      options,
    ),
  } satisfies ThctlConnection;
}

/** 身份快照只在协议版本或 capability 变化时写回，避免每条命令都改配置。 */
export function refreshProfileSnapshot(profile: CliProfile, identity: VerifiedControlPlaneIdentity) {
  const protocolVersion = identity.payload.protocolVersion;
  const capabilities = identity.payload.capabilities;
  const changed = profile.protocolVersion !== protocolVersion
    || JSON.stringify(profile.capabilities ?? null) !== JSON.stringify(capabilities ?? null);
  if (!changed) return profile;
  const now = new Date().toISOString();
  return {
    ...profile,
    protocolVersion,
    capabilities,
    lastUsedAt: now,
    updatedAt: now,
  };
}
