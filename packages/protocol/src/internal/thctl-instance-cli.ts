import { z } from "zod";
import {
  THCTL_INSTANCE_CONNECTIONS_EVENTS_PATH,
  THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
  THCTL_INSTANCE_CONNECTIONS_WEBSOCKET_SUBPROTOCOL,
  THCTL_INSTANCE_STREAM_TRANSPORT_MAX_FRAME_BYTES,
  THCTL_INSTANCE_STREAM_TRANSPORT_MAX_STREAMS,
  ThctlInstanceStreamTransportCapabilitiesSchema,
  normalizeThctlInstanceStreamTransportCapabilities,
  type ThctlInstanceStreamTransportCapabilities,
} from "../thctl-instance-connections.ts";
import {
  decodeBinaryStreamFrame,
  encodeBinaryStreamFrame,
  isBinaryStreamFrame,
  type BinaryStreamFrame,
} from "./binary-stream-frame.ts";

/**
 * Private controlled-instance <-> managed thctl transport. This module is not
 * exported from the protocol package root and is not a Control Plane API.
 */
export const THCTL_INSTANCE_CLI_PROTOCOL_VERSION = "2026-11-26";
export const THCTL_INSTANCE_CLI_WEBSOCKET_PATH = "/api/internal/thctl-instance-connection";
export const THCTL_INSTANCE_CLI_WEBSOCKET_SUBPROTOCOL = `task-handoff.thctl-instance.${THCTL_INSTANCE_CLI_PROTOCOL_VERSION}`;
export const THCTL_INSTANCE_CONTROL_CHANNEL_PATH = THCTL_INSTANCE_CONNECTIONS_EVENTS_PATH;
export const THCTL_INSTANCE_CONTROL_CHANNEL_SUBPROTOCOL = THCTL_INSTANCE_CONNECTIONS_WEBSOCKET_SUBPROTOCOL;
export const THCTL_INSTANCE_CLI_ENDPOINT_ENV = "TASK_HANDOFF_THCTL_INSTANCE_ENDPOINT";
export const THCTL_INSTANCE_CLI_CREDENTIAL_ENV = "TASK_HANDOFF_THCTL_INSTANCE_CREDENTIAL";
/** Selects one approved Control Plane when more than one connection is available. */
export const THCTL_INSTANCE_CLI_CONTROL_PLANE_ENV = "TASK_HANDOFF_THCTL_CONTROL_PLANE_ID";
/** Exact managed package version owned by the controlled-instance app catalog. */
export const THCTL_INSTANCE_CLI_MANAGED_VERSION = "0.0.63";
export const THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES = THCTL_INSTANCE_STREAM_TRANSPORT_MAX_FRAME_BYTES;
export const THCTL_INSTANCE_STREAM_MAX_STREAMS = THCTL_INSTANCE_STREAM_TRANSPORT_MAX_STREAMS;
export const THCTL_INSTANCE_STREAM_MAX_MESSAGE_BYTES = 8 * 1024 * 1024;
export const THCTL_INSTANCE_STREAM_HIGH_WATER_BYTES = 1024 * 1024;
export const THCTL_INSTANCE_STREAM_MAX_QUEUED_BYTES = 4 * 1024 * 1024;

const LoopbackEndpointSchema = z.string().trim().url().max(2_048).refine((value) => {
  const endpoint = new URL(value);
  return endpoint.protocol === "http:"
    && !endpoint.username
    && !endpoint.password
    && !endpoint.search
    && !endpoint.hash
    && (endpoint.hostname === "127.0.0.1" || endpoint.hostname === "localhost" || endpoint.hostname === "[::1]");
}, "The managed thctl endpoint must be an instance-local HTTP origin.");

export const ThctlInstanceCliCredentialSchema = z.object({
  endpoint: LoopbackEndpointSchema,
  credential: z.string().trim().min(32).max(512),
}).strict();

export type ThctlInstanceCliCredential = z.infer<typeof ThctlInstanceCliCredentialSchema>;

export const ThctlInstanceCliEnvironmentSchema = ThctlInstanceCliCredentialSchema.extend({
  controlPlaneId: z.string().trim().min(1).max(160).optional(),
}).strict();

export type ThctlInstanceCliEnvironment = z.infer<typeof ThctlInstanceCliEnvironmentSchema>;

const HttpHeadersSchema = z.record(z.string().max(256), z.string().max(8_192)).refine(
  (headers) => Object.keys(headers).length <= 64,
  "Too many HTTP headers.",
);
const StreamPathSchema = z.string().trim().startsWith("/api/").max(4_096).refine(
  (path) => !path.startsWith("//") && !path.includes("\\"),
  "Managed thctl stream paths must be same-origin API paths.",
);

/** Private control-plane -> instance handshake for the dedicated managed channel. */
export const ThctlInstanceControlHelloSchema = z.object({
  type: z.literal("hello"),
  protocolVersion: z.literal(THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION),
  controlPlaneId: z.string().trim().min(1).max(160),
  displayName: z.string().trim().min(1).max(160),
  streamTransport: ThctlInstanceStreamTransportCapabilitiesSchema.optional(),
}).strict();

export type ThctlInstanceControlHello = z.infer<typeof ThctlInstanceControlHelloSchema>;

/** Identifiers only; the consumer must recover authority from the HTTP snapshot. */
export const ThctlInstanceControlReadySchema = z.object({
  type: z.literal("ready"),
  protocolVersion: z.literal(THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION),
  instanceId: z.string().trim().min(1).max(160),
  generation: z.string().trim().min(1).max(160),
  revision: z.number().int().nonnegative(),
  streamTransport: ThctlInstanceStreamTransportCapabilitiesSchema.optional(),
}).strict();

export type ThctlInstanceControlReady = z.infer<typeof ThctlInstanceControlReadySchema>;

export const ThctlInstanceControlChangedSchema = z.object({
  type: z.literal("thctl.instance-connections.changed"),
  instanceId: z.string().trim().min(1).max(160),
  generation: z.string().trim().min(1).max(160),
  revision: z.number().int().nonnegative(),
}).strict();

export type ThctlInstanceControlChanged = z.infer<typeof ThctlInstanceControlChangedSchema>;

export const THCTL_INSTANCE_STREAM_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;
export const ThctlInstanceStreamIdSchema = z.number().int().positive().max(0xffff_ffff);
export const ThctlInstanceStreamCloseCodeSchema = z.number().int().min(1000).max(4999);
export const ThctlInstanceStreamErrorMessageSchema = z.object({
  code: z.string().trim().min(1).max(120),
  message: z.string().trim().min(1).max(2_000),
  details: z.unknown().optional(),
}).strip();

const StreamOpenBaseShape = {
  type: z.literal("stream-open"),
  streamId: ThctlInstanceStreamIdSchema,
  path: StreamPathSchema,
  headers: HttpHeadersSchema,
  writeConfirmed: z.boolean().optional(),
};

/** Opens a request-body stream. Body bytes follow as binary stream data frames. */
export const ThctlInstanceStreamHttpOpenSchema = z.object({
  ...StreamOpenBaseShape,
  kind: z.literal("http"),
  method: z.enum(THCTL_INSTANCE_STREAM_METHODS),
}).strict();

/** Opens one WebSocket operation inside the approved physical channel. */
export const ThctlInstanceStreamWebSocketOpenSchema = z.object({
  ...StreamOpenBaseShape,
  kind: z.literal("websocket"),
  protocols: z.array(z.string().trim().min(1).max(128)).max(16).default([]),
}).strict();

export const ThctlInstanceStreamOpenSchema = z.union([
  ThctlInstanceStreamHttpOpenSchema,
  ThctlInstanceStreamWebSocketOpenSchema,
]);
export type ThctlInstanceStreamHttpOpen = z.infer<typeof ThctlInstanceStreamHttpOpenSchema>;
export type ThctlInstanceStreamWebSocketOpen = z.infer<typeof ThctlInstanceStreamWebSocketOpenSchema>;
export type ThctlInstanceStreamOpen = z.infer<typeof ThctlInstanceStreamOpenSchema>;

export const ThctlInstanceStreamHttpOpenedSchema = z.object({
  type: z.literal("stream-opened"),
  streamId: ThctlInstanceStreamIdSchema,
  kind: z.literal("http"),
  status: z.number().int().min(100).max(599),
  headers: HttpHeadersSchema,
}).strict();

export const ThctlInstanceStreamWebSocketOpenedSchema = z.object({
  type: z.literal("stream-opened"),
  streamId: ThctlInstanceStreamIdSchema,
  kind: z.literal("websocket"),
  protocols: z.array(z.string().trim().min(1).max(128)).max(16).default([]),
}).strict();

export const ThctlInstanceStreamOpenedSchema = z.union([
  ThctlInstanceStreamHttpOpenedSchema,
  ThctlInstanceStreamWebSocketOpenedSchema,
]);
export type ThctlInstanceStreamOpened = z.infer<typeof ThctlInstanceStreamOpenedSchema>;

export const ThctlInstanceStreamEndSchema = z.object({ type: z.literal("stream-end"), streamId: ThctlInstanceStreamIdSchema }).strict();
export const ThctlInstanceStreamPauseSchema = z.object({ type: z.literal("stream-pause"), streamId: ThctlInstanceStreamIdSchema }).strict();
export const ThctlInstanceStreamResumeSchema = z.object({ type: z.literal("stream-resume"), streamId: ThctlInstanceStreamIdSchema }).strict();
export const ThctlInstanceStreamCancelSchema = z.object({
  type: z.literal("stream-cancel"),
  streamId: ThctlInstanceStreamIdSchema,
  reason: z.string().trim().max(512).optional(),
}).strict();
export const ThctlInstanceStreamCloseSchema = z.object({
  type: z.literal("stream-close"),
  streamId: ThctlInstanceStreamIdSchema,
  code: ThctlInstanceStreamCloseCodeSchema.default(1000),
  reason: z.string().trim().max(123).default(""),
}).strict();
export const ThctlInstanceStreamErrorSchema = z.object({
  type: z.literal("stream-error"),
  streamId: ThctlInstanceStreamIdSchema,
  error: ThctlInstanceStreamErrorMessageSchema,
}).strict();

export const ThctlInstanceStreamControlFrameSchema = z.union([
  ThctlInstanceStreamOpenSchema,
  ThctlInstanceStreamOpenedSchema,
  ThctlInstanceStreamEndSchema,
  ThctlInstanceStreamPauseSchema,
  ThctlInstanceStreamResumeSchema,
  ThctlInstanceStreamCancelSchema,
  ThctlInstanceStreamCloseSchema,
  ThctlInstanceStreamErrorSchema,
]);

/** A protocol-level rejection that is not tied to one HTTP request. */
export const ThctlInstanceControlErrorSchema = z.object({
  type: z.literal("error"),
  code: z.string().trim().min(1).max(120),
  message: z.string().trim().min(1).max(2_000),
}).strict();

export type ThctlInstanceControlError = z.infer<typeof ThctlInstanceControlErrorSchema>;

/** Instance-local broker endpoint used by every ordinary `thctl` process. */
export const THCTL_INSTANCE_BROKER_HTTP_PATH = "/api/internal/thctl-instance-http";
export const THCTL_INSTANCE_BROKER_WEBSOCKET_PATH = "/api/internal/thctl-instance-ws";

export const ThctlInstanceBrokerHttpRequestSchema = z.object({
  method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string().trim().startsWith("/api/").max(4_096),
  headers: HttpHeadersSchema,
  bodyBase64: z.string().max(24 * 1024 * 1024).optional(),
  controlPlaneId: z.string().trim().min(1).max(160).optional(),
  writeConfirmed: z.boolean().optional(),
}).strict();

export type ThctlInstanceBrokerHttpRequest = z.infer<typeof ThctlInstanceBrokerHttpRequestSchema>;

export const ThctlInstanceBrokerHttpResponseSchema = z.object({
  status: z.number().int().min(100).max(599),
  headers: HttpHeadersSchema,
  bodyBase64: z.string().max(24 * 1024 * 1024),
}).strict();

export type ThctlInstanceBrokerHttpResponse = z.infer<typeof ThctlInstanceBrokerHttpResponseSchema>;

export const ThctlInstanceBrokerWebSocketQuerySchema = z.object({
  path: z.string().trim().startsWith("/api/").max(4_096),
  controlPlaneId: z.string().trim().min(1).max(160).optional(),
  writeConfirmed: z.enum(["0", "1"]).optional(),
}).strict();

export type ThctlInstanceBrokerWebSocketQuery = z.infer<typeof ThctlInstanceBrokerWebSocketQuerySchema>;

export const ThctlInstanceControlFrameSchema = z.union([
  ThctlInstanceControlHelloSchema,
  ThctlInstanceControlReadySchema,
  ThctlInstanceControlChangedSchema,
  ThctlInstanceStreamControlFrameSchema,
  ThctlInstanceControlErrorSchema,
]);

export type ThctlInstanceControlFrame = z.infer<typeof ThctlInstanceControlFrameSchema>;

export function serializeThctlInstanceStreamTransportCapabilities(): ThctlInstanceStreamTransportCapabilities {
  return normalizeThctlInstanceStreamTransportCapabilities({
    supported: true,
    protocolVersion: "2026-11-26",
    maxFrameBytes: THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES,
    maxStreams: THCTL_INSTANCE_STREAM_MAX_STREAMS,
  });
}

export function encodeThctlInstanceStreamDataFrame(frame: BinaryStreamFrame): Uint8Array {
  return encodeBinaryStreamFrame(frame, { maxFrameBytes: THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES });
}

export function decodeThctlInstanceStreamDataFrame(raw: Uint8Array): BinaryStreamFrame {
  return decodeBinaryStreamFrame(raw, { maxFrameBytes: THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES });
}

export function isThctlInstanceStreamDataFrame(raw: Uint8Array): boolean {
  return isBinaryStreamFrame(raw);
}

/** Build the process environment consumed by ordinary `thctl` commands. */
export function thctlInstanceCliEnvironment(
  credential: ThctlInstanceCliCredential,
  baseEnvironment: Record<string, string | undefined>,
  controlPlaneId?: string,
): Record<string, string> {
  const parsed = ThctlInstanceCliCredentialSchema.parse(credential);
  const environment = Object.fromEntries(Object.entries(baseEnvironment).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  delete environment[THCTL_INSTANCE_CLI_ENDPOINT_ENV];
  delete environment[THCTL_INSTANCE_CLI_CREDENTIAL_ENV];
  delete environment[THCTL_INSTANCE_CLI_CONTROL_PLANE_ENV];
  return {
    ...environment,
    [THCTL_INSTANCE_CLI_ENDPOINT_ENV]: parsed.endpoint,
    [THCTL_INSTANCE_CLI_CREDENTIAL_ENV]: parsed.credential,
    ...(controlPlaneId ? { [THCTL_INSTANCE_CLI_CONTROL_PLANE_ENV]: controlPlaneId } : {}),
  };
}

/** Parse the instance CLI handoff without mutating the caller's environment. */
export function readThctlInstanceCliEnvironment(
  environment: Record<string, string | undefined>,
): ThctlInstanceCliEnvironment | undefined {
  const endpoint = environment[THCTL_INSTANCE_CLI_ENDPOINT_ENV]?.trim();
  const credential = environment[THCTL_INSTANCE_CLI_CREDENTIAL_ENV]?.trim();
  const controlPlaneId = environment[THCTL_INSTANCE_CLI_CONTROL_PLANE_ENV]?.trim();
  if (!endpoint || !credential) return undefined;
  const parsed = ThctlInstanceCliEnvironmentSchema.safeParse({
    endpoint,
    credential,
    ...(controlPlaneId ? { controlPlaneId } : {}),
  });
  return parsed.success ? parsed.data : undefined;
}
