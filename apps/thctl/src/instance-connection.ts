import { createControlPlaneClient, type ControlPlaneClientTransport } from "@task-handoff/control-plane-client";
import {
  THCTL_INSTANCE_BROKER_HTTP_PATH,
  THCTL_INSTANCE_BROKER_WEBSOCKET_PATH,
  readThctlInstanceCliEnvironment,
  type ThctlInstanceCliEnvironment,
} from "@task-handoff/protocol/internal/thctl-instance-cli";
import { createThctlTransport, fetchControlPlaneIdentity, refreshProfileSnapshot, type ThctlConnection } from "./control-plane.ts";
import { CLI_EXIT_CODES, ThctlError } from "./errors.ts";
import { registerSecret } from "./redact.ts";
import type { CliContext } from "./runtime.ts";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

async function requestBody(body: RequestInit["body"], headers: Headers) {
  if (body === null || body === undefined) return undefined;
  if (typeof body === "string") return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString());
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (typeof Blob !== "undefined" && body instanceof Blob) return Buffer.from(await body.arrayBuffer());
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const encoded = new Response(body);
    const contentType = encoded.headers.get("content-type");
    if (contentType && !headers.has("content-type")) headers.set("content-type", contentType);
    return Buffer.from(await encoded.arrayBuffer());
  }
  throw new ThctlError("CLI_INSTANCE_BODY_UNSUPPORTED", "This request body cannot be carried by the instance connection.", CLI_EXIT_CODES.capability);
}

function instanceBrokerFetch(context: CliContext, handoff: ThctlInstanceCliEnvironment): typeof fetch {
  const brokerUrl = new URL(THCTL_INSTANCE_BROKER_HTTP_PATH, handoff.endpoint).toString();
  return async (input, init: RequestInit = {}) => {
    const requestUrl = new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url);
    if (requestUrl.origin !== new URL(handoff.endpoint).origin) {
      throw new ThctlError("CLI_INSTANCE_ROUTE_ESCAPE", "A managed thctl request cannot leave its instance broker.", CLI_EXIT_CODES.protocol);
    }
    const method = (init.method || "GET").toUpperCase();
    const write = WRITE_METHODS.has(method);
    if (write && context.dryRun) {
      throw new ThctlError("CLI_DRY_RUN_UNSUPPORTED", "A preview cannot send a managed write request.", CLI_EXIT_CODES.usage);
    }
    if (write && !context.yes) {
      throw new ThctlError(
        "CLI_CONFIRMATION_REQUIRED",
        "This managed request requires explicit confirmation with --yes.",
        CLI_EXIT_CODES.confirmationRequired,
      );
    }
    const headers = new Headers(init.headers);
    const body = await requestBody(init.body, headers);
    let response: Response;
    try {
      response = await context.fetchImpl(brokerUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${handoff.credential}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          method,
          path: `${requestUrl.pathname}${requestUrl.search}`,
          headers: Object.fromEntries(headers.entries()),
          ...(body?.byteLength ? { bodyBase64: body.toString("base64") } : {}),
          ...(handoff.controlPlaneId ? { controlPlaneId: handoff.controlPlaneId } : {}),
          ...(write ? { writeConfirmed: true } : {}),
        }),
        ...(init.signal ? { signal: init.signal } : {}),
      });
    } catch (error) {
      if (error instanceof ThctlError) throw error;
      throw new ThctlError(
        "CLI_INSTANCE_BROKER_UNREACHABLE",
        `The instance-managed thctl broker is not reachable: ${error instanceof Error ? error.message : String(error)}`,
        CLI_EXIT_CODES.network,
      );
    }
    const responseHeaders = new Headers();
    for (const [name, value] of response.headers) {
      if (!["connection", "content-length", "keep-alive", "transfer-encoding", "upgrade"].includes(name.toLowerCase())) {
        responseHeaders.set(name, value);
      }
    }
    return new Response(await response.arrayBuffer(), {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  };
}

async function createBrokerConnection(context: CliContext, handoff: ThctlInstanceCliEnvironment): Promise<ThctlConnection> {
  const fetchImpl = instanceBrokerFetch(context, handoff);
  const identity = await fetchControlPlaneIdentity(handoff.endpoint, fetchImpl);
  const now = new Date().toISOString();
  const profile = refreshProfileSnapshot({
    label: "instance-connection",
    origin: handoff.endpoint,
    controlPlaneId: identity.payload.controlPlaneId,
    fingerprint: identity.payload.publicKey.fingerprint,
    protocolVersion: identity.payload.protocolVersion,
    capabilities: identity.payload.capabilities,
    createdAt: now,
    updatedAt: now,
    trustedAt: now,
  }, identity);
  const transport: ControlPlaneClientTransport = createThctlTransport({
    origin: handoff.endpoint,
    fetchImpl,
    approvalWait: {
      signal: context.signal,
      sleep: context.sleep,
      notify: (id) => {
        if (!context.output.json) context.output.warn(`Waiting for your Web approval (${id}); expires in at most five minutes.`);
      },
    },
  });
  return {
    profile,
    identity,
    client: createControlPlaneClient(transport),
    store: context.store,
    managed: true,
    webSocketTarget: ({ path, subprotocols, writeConfirmed }) => {
      const url = new URL(THCTL_INSTANCE_BROKER_WEBSOCKET_PATH, handoff.endpoint);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("path", path);
      if (handoff.controlPlaneId) url.searchParams.set("controlPlaneId", handoff.controlPlaneId);
      if (writeConfirmed) url.searchParams.set("writeConfirmed", "1");
      return {
        url: url.toString(),
        authorization: `Bearer ${handoff.credential}`,
        ...(subprotocols ? { subprotocols } : {}),
      };
    },
  };
}

/** Returns a lazy one-shot connection provider for ordinary CLI commands. */
export function instanceConnectionProvider(
  context: CliContext,
  environment: Record<string, string | undefined> = context.env,
) {
  const handoff = readThctlInstanceCliEnvironment(environment);
  if (!handoff) return undefined;
  registerSecret(handoff.credential);
  let connection: Promise<ThctlConnection> | undefined;
  return () => {
    connection ||= createBrokerConnection(context, handoff);
    return connection;
  };
}
