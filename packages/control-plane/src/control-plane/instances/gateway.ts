import { DesktopManagedSchemas, type DesktopManagedOperation } from "@task-handoff/runtime-shared/remote-desktop-managed";
import { controlledInstanceAcceptsTraffic, type ControlledInstance, type ControlledInstanceHeartbeat, type Node } from "@task-handoff/protocol/control-plane";
import {
  THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER,
  THCTL_INSTANCE_CONNECTIONS_USER_HEADER,
} from "@task-handoff/protocol/thctl-instance-connections";
import { AI_SESSION_SENDER_CONTROL_PLANE_HEADER, isAiSessionSenderControlPlanePath } from "@task-handoff/protocol/ai-sessions";
import { plainHeaders } from "../common/helpers.ts";
import type { NodeAgentTransport, NodeAgentWebSocket } from "../nodes/client.ts";
import { appendServerTiming, serverTimingDuration, TRACE_ID_HEADER, type RequestTimingDiagnostics } from "@task-handoff/runtime-shared/http/server-timing";

export type ControlledInstanceGatewayOptions = {
  requireNode: (nodeId: string) => Node;
  nodeAgentTransport: (node: Node) => NodeAgentTransport;
  controlPlaneId?: () => string;
};

export type ControlledInstanceProxyHttpInit = Omit<RequestInit, "body"> & {
  body?: RequestInit["body"] | Buffer;
};

export function hasInstanceProxyEndpoint(instance: ControlledInstance) {
  // The node owns endpoint resolution. An adapter can report reachability
  // without putting its private address in the instance record.
  return Boolean(instance.target.web)
    || (instance.target.strategy === "node-proxy"
      && (instance.targetStatus === "reachable" || instance.uiAccessStatus === "reachable"));
}

export function isInstanceProxyOnline(instance: ControlledInstance) {
  return (instance.connectionStatus === "online" || instance.agentStatus === "online") && hasInstanceProxyEndpoint(instance);
}

export class ControlledInstanceGateway {
  private readonly requireNode: ControlledInstanceGatewayOptions["requireNode"];
  private readonly nodeAgentTransport: ControlledInstanceGatewayOptions["nodeAgentTransport"];
  private readonly controlPlaneId?: ControlledInstanceGatewayOptions["controlPlaneId"];

  constructor(options: ControlledInstanceGatewayOptions) {
    this.requireNode = options.requireNode;
    this.nodeAgentTransport = options.nodeAgentTransport;
    this.controlPlaneId = options.controlPlaneId;
  }

  private senderHeaders(path: string) {
    const controlPlaneId = this.controlPlaneId?.();
    return controlPlaneId && isAiSessionSenderControlPlanePath(path)
      ? { [AI_SESSION_SENDER_CONTROL_PLANE_HEADER]: controlPlaneId }
      : {};
  }

  async request(
    instance: ControlledInstance,
    route: string,
    init: RequestInit = {},
    onTiming?: (diagnostics: RequestTimingDiagnostics) => void,
  ) {
    if (!isInstanceProxyOnline(instance)) {
      const error = new Error(`Instance ${instance.name} is not reachable.`);
      Object.assign(error, { statusCode: 409, code: "INSTANCE_UNREACHABLE" });
      throw error;
    }
    assertInstanceAcceptsTraffic(instance);
    const node = this.requireNode(instance.nodeId);
    const applicationHeaders = plainHeaders(init.headers);
    const path = `/api/${route.replace(/^\/+/, "")}`;
    const startedAt = performance.now();
    const response = await this.nodeAgentTransport(node).request(node, `/instances/${encodeURIComponent(instance.id)}/proxy`, {
      method: "POST",
      signal: init.signal,
      headers: {
        "content-type": "application/json",
        ...(applicationHeaders[TRACE_ID_HEADER] ? { [TRACE_ID_HEADER]: applicationHeaders[TRACE_ID_HEADER] } : {}),
      },
      body: JSON.stringify({
        path,
        method: init.method || "GET",
        headers: { ...applicationHeaders, ...this.senderHeaders(path) },
        body: requestBody(init.body),
      }),
    });
    const nodeTransportMs = performance.now() - startedAt;
    const serverTiming = appendServerTiming(
      response.headers.get("server-timing"),
      serverTimingDuration("node_transport", nodeTransportMs),
    );
    onTiming?.({
      traceId: response.headers.get(TRACE_ID_HEADER) || undefined,
      serverTiming,
      nodeTransportMs,
    });
    const payload = await response.json().catch(() => ({})) as { data?: unknown; error?: unknown };
    if (!response.ok) {
      const remoteError = remoteErrorPayload(payload.error);
      const message = remoteError?.message || errorMessage(payload.error) || `Instance request failed with HTTP ${response.status}`;
      // Compatibility for v0.0.17: legacy node agents surfaced failures while
      // connecting their instance proxy as a generic internal error. At this
      // boundary it is an upstream gateway failure, not a control-plane 500.
      const legacyProxyFailure = response.status === 500 && remoteError?.code === "NODE_AGENT_ERROR";
      const error = new Error(message);
      Object.assign(error, {
        statusCode: legacyProxyFailure ? 502 : response.status,
        code: legacyProxyFailure ? "INSTANCE_PROXY_UPSTREAM_FAILED" : remoteError?.code || "INSTANCE_REQUEST_FAILED",
        ...(legacyProxyFailure ? { retryable: true } : typeof remoteError?.retryable === "boolean" ? { retryable: remoteError.retryable } : {}),
        ...(remoteError?.details ? { details: remoteError.details } : {}),
        instanceId: instance.id,
        nodeId: instance.nodeId,
        route,
      });
      throw error;
    }
    return payload.data ?? payload;
  }

  async proxyHttp(instance: ControlledInstance, path: string, init: ControlledInstanceProxyHttpInit = {}) {
    if (instance.connectionStatus !== "online" && instance.agentStatus !== "online") {
      const error = new Error(`Instance ${instance.name} is not reachable.`);
      Object.assign(error, { statusCode: 409, code: "INSTANCE_UNREACHABLE" });
      throw error;
    }
    if (!hasInstanceProxyEndpoint(instance)) {
      const error = new Error(`Instance ${instance.name} web endpoint is not reachable.`);
      Object.assign(error, { statusCode: 409, code: "INSTANCE_WEB_UNREACHABLE" });
      throw error;
    }
    assertInstanceAcceptsTraffic(instance);
    const node = this.requireNode(instance.nodeId);
    const headers = { ...plainHeaders(init.headers), ...this.senderHeaders(path) };
    const response = await this.nodeAgentTransport(node).requestStream(node, `/instances/${encodeURIComponent(instance.id)}/proxy/stream`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: init.signal,
      body: JSON.stringify({
        path,
        method: init.method || "GET",
        headers,
        ...rawProxyBody(init.body),
      }),
    });
    return {
      status: response.status || 502,
      headers: Object.fromEntries(response.headers.entries()),
      body: response.body,
    };
  }

  async thctlInstanceConnectionsRequest(
    instance: ControlledInstance,
    path: string,
    init: ControlledInstanceProxyHttpInit = {},
  ) {
    if (!instance.target.web || (instance.connectionStatus !== "online" && instance.agentStatus !== "online")) {
      const error = new Error(`Instance ${instance.name} web endpoint is not reachable.`);
      Object.assign(error, { statusCode: 409, code: "INSTANCE_WEB_UNREACHABLE" });
      throw error;
    }
    assertInstanceAcceptsTraffic(instance);
    const node = this.requireNode(instance.nodeId);
    const applicationHeaders = plainHeaders(init.headers);
    const identityHeaders = Object.fromEntries(
      [THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER, THCTL_INSTANCE_CONNECTIONS_USER_HEADER]
        .flatMap((name) => applicationHeaders[name] ? [[name, applicationHeaders[name]]] : []),
    );
    const response = await this.nodeAgentTransport(node).request(
      node,
      `/instances/${encodeURIComponent(instance.id)}/thctl-instance-connections/http`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...identityHeaders },
        body: JSON.stringify({
          path,
          method: init.method || "GET",
          headers: applicationHeaders,
          ...rawProxyBody(init.body),
        }),
      },
    );
    const payload = await response.json().catch(() => ({})) as { data?: unknown; error?: unknown };
    if (!response.ok) {
      const remoteError = remoteErrorPayload(payload.error);
      const message = remoteError?.message || errorMessage(payload.error) || `Instance thctl request failed with HTTP ${response.status}`;
      const error = new Error(message);
      Object.assign(error, {
        statusCode: response.status,
        code: remoteError?.code || "THCTL_INSTANCE_REQUEST_FAILED",
        ...(remoteError?.details ? { details: remoteError.details } : {}),
        instanceId: instance.id,
        nodeId: instance.nodeId,
        route: path,
      });
      throw error;
    }
    return payload.data ?? payload;
  }

  thctlInstanceConnectionsWebSocket(
    instance: ControlledInstance,
    socket: NodeAgentWebSocket,
    path: string,
    protocols?: string | string[],
    headers: Record<string, string> = {},
  ) {
    if (!instance.target.web || (instance.connectionStatus !== "online" && instance.agentStatus !== "online")) {
      const error = new Error(`Instance ${instance.name} web endpoint is not reachable.`);
      Object.assign(error, { statusCode: 409, code: "INSTANCE_WEB_UNREACHABLE" });
      throw error;
    }
    assertInstanceAcceptsTraffic(instance);
    const node = this.requireNode(instance.nodeId);
    const proxyPath = path.startsWith("/") ? path : `/${path}`;
    this.nodeAgentTransport(node).proxyWebSocket(
      node,
      socket,
      `/instances/${encodeURIComponent(instance.id)}/thctl-instance-connections/ws${proxyPath}`,
      protocols,
      headers,
    );
  }

  proxyWebSocket(instance: ControlledInstance, socket: NodeAgentWebSocket, path: string, protocols?: string | string[], headers: Record<string, string> = {}) {
    if (!isInstanceProxyOnline(instance)) {
      const error = new Error(`Instance ${instance.name} web endpoint is not reachable.`);
      Object.assign(error, { statusCode: 409, code: "INSTANCE_WEB_UNREACHABLE" });
      throw error;
    }
    assertInstanceAcceptsTraffic(instance);
    const node = this.requireNode(instance.nodeId);
    const proxyPath = path.startsWith("/") ? path.slice(1) : path;
    this.nodeAgentTransport(node).proxyWebSocket(node, socket, `/instances/${encodeURIComponent(instance.id)}/proxy/ws/${proxyPath}`, protocols, headers);
  }

  async desktopRequest(instance: ControlledInstance, operation: DesktopManagedOperation, body: unknown) {
    const input = DesktopManagedSchemas[operation].parse(body);
    assertInstanceAcceptsTraffic(instance);
    const node = this.requireNode(instance.nodeId);
    const response = await this.nodeAgentTransport(node).request(node, `/instances/${encodeURIComponent(instance.id)}/remote-desktop/${operation}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
    });
    const payload = await response.json() as { data?: unknown; error?: { code?: string } };
    if (!response.ok) throw Object.assign(new Error("Remote desktop operation failed."), {
      statusCode: response.status, code: payload.error?.code || "REMOTE_DESKTOP_UPSTREAM_UNAVAILABLE",
    });
    return payload.data;
  }

  desktopAttach(instance: ControlledInstance, socket: NodeAgentWebSocket) {
    assertInstanceAcceptsTraffic(instance);
    const node = this.requireNode(instance.nodeId);
    this.nodeAgentTransport(node).proxyWebSocket(node, socket, `/instances/${encodeURIComponent(instance.id)}/remote-desktop/attach`);
  }
  desktopFallback(
    instance: ControlledInstance,
    role: "media" | "control",
    socket: NodeAgentWebSocket,
    headers: Record<string, string>,
  ) {
    assertInstanceAcceptsTraffic(instance);
    const node = this.requireNode(instance.nodeId);
    this.nodeAgentTransport(node).proxyWebSocket(
      node,
      socket,
      `/instances/${encodeURIComponent(instance.id)}/remote-desktop/fallback/${role}`,
      role === "media"
        ? "taskhandoff.remote-desktop.fallback.media.v1"
        : "taskhandoff.remote-desktop.fallback.control.v1",
      headers,
    );
  }

  async reportHeartbeat(instance: ControlledInstance, input: ControlledInstanceHeartbeat) {
    if (!instance.registrationToken) {
      return;
    }
    const node = this.requireNode(instance.nodeId);
    const route = `/instances/${encodeURIComponent(instance.id)}/heartbeat`;
    const init = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${instance.registrationToken}`,
      },
      body: JSON.stringify(input),
    };
    const response = await this.nodeAgentTransport(node).request(node, route, init);
    const payload = await response.json().catch(() => ({})) as { data?: unknown; error?: { message?: string } };
    if (!response.ok) {
      const error = new Error(payload.error?.message || `Instance heartbeat sync failed with HTTP ${response.status}`);
      Object.assign(error, { statusCode: response.status, code: "INSTANCE_HEARTBEAT_SYNC_FAILED" });
      throw error;
    }
  }
}

function assertInstanceAcceptsTraffic(instance: ControlledInstance) {
  if (controlledInstanceAcceptsTraffic(instance)) return;
  const error = new Error(`Instance ${instance.name} is not ready.`);
  Object.assign(error, {
    statusCode: 409,
    code: "INSTANCE_NOT_READY",
    runtimePhase: instance.runtimeVersion?.phase,
  });
  throw error;
}

function errorMessage(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const message = (value as Record<string, unknown>).message;
  return typeof message === "string" ? message : "";
}

function remoteErrorPayload(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const code = typeof record.code === "string" && record.code.trim() ? record.code : undefined;
  const message = typeof record.message === "string" && record.message ? record.message : undefined;
  const details = record.details && typeof record.details === "object" && !Array.isArray(record.details) ? record.details as Record<string, unknown> : undefined;
  const retryable = typeof record.retryable === "boolean" ? record.retryable : undefined;
  return code || message ? { code, message, details, retryable } : undefined;
}

function requestBody(body: BodyInit | null | undefined) {
  return typeof body === "string" ? body : body === undefined || body === null ? undefined : String(body);
}

function rawProxyBody(body: ControlledInstanceProxyHttpInit["body"] | null | undefined) {
  if (body === undefined || body === null) return {};
  if (typeof body === "string") return { body };
  if (Buffer.isBuffer(body)) return { bodyBase64: body.toString("base64") };
  if (body instanceof Uint8Array) return { bodyBase64: Buffer.from(body).toString("base64") };
  return { body: String(body) };
}
