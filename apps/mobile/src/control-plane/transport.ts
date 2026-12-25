import type { z } from 'zod';
import type { ControlPlanePublicCapabilities } from '@task-handoff/protocol/control-plane-access';
import type { ControlPlaneClientTransport } from '@task-handoff/control-plane-client';
import {
  EventWireEnvelopeSchema,
  normalizeEventEnvelope,
  type AiSessionTransientSubscription,
  type EventScope,
} from '@task-handoff/protocol/events';
import type { AiSessionMessagePosition } from '@task-handoff/protocol/ai-sessions';

import type {
  MobileControlPlaneCapabilities,
  MobileControlPlaneIdentity,
  MobileControlPlaneProfile,
} from './profile';

export type MobileControlPlaneProbe = {
  identity: MobileControlPlaneIdentity;
  capabilities: MobileControlPlaneCapabilities;
};

export type MobileControlPlaneEvent = {
  id?: string;
  replay?: boolean;
  messagePosition?: AiSessionMessagePosition;
  type: string;
  topic?: string;
  payload?: unknown;
  scope?: EventScope;
};

/**
 * Idle event streams are exactly what an intermediate reverse proxy or Relay
 * edge reaps, and the reaped stream comes back as a full directory bootstrap.
 * The Control Plane event transport answers this ping with a pong, matching
 * what the Control Plane web console already sends.
 */
export const MOBILE_EVENT_KEEPALIVE_INTERVAL_MS = 20_000;

export function mobileEventKeepaliveFrame(now: () => Date = () => new Date()) {
  return { v: 1 as const, type: 'ping' as const, sentAt: now().toISOString() };
}

export function normalizeMobileControlPlaneEvent(input: unknown, fallbackScope?: EventScope): MobileControlPlaneEvent | undefined {
  const parsed = EventWireEnvelopeSchema.safeParse(input);
  return parsed.success ? normalizeEventEnvelope(parsed.data, fallbackScope) : undefined;
}

export function mergeMobileAiSessionTransientDemand(demands: Iterable<AiSessionTransientSubscription>): AiSessionTransientSubscription {
  const instances = new Set<string>();
  const sessions = new Map<string, AiSessionTransientSubscription['timelineSessions'][number]>();
  const requests = new Map<string, NonNullable<AiSessionTransientSubscription['messageSubscriptionRequests']>[number]>();
  let allInstances = false;
  let timelineAllSessions = false;
  for (const demand of demands) {
    allInstances ||= demand.messageDeltas.allInstances;
    timelineAllSessions ||= demand.timelineAllSessions;
    for (const id of demand.messageDeltas.instanceIds) instances.add(id);
    for (const session of demand.timelineSessions) sessions.set(JSON.stringify([session.instanceId, session.sessionId]), session);
    for (const request of demand.messageSubscriptionRequests ?? []) requests.set(JSON.stringify([request.instanceId, request.requestId]), request);
  }
  return {
    messageDeltas: { allInstances, instanceIds: [...instances] },
    timelineAllSessions,
    timelineSessions: [...sessions.values()],
    ...(requests.size ? { messageSubscriptionRequests: [...requests.values()] } : {}),
  };
}

export type MobileControlPlaneEventHandlers = {
  topics?: readonly string[];
  aiSessionTransient?: AiSessionTransientSubscription;
  onOpen(): void;
  onEvent(event: MobileControlPlaneEvent): void;
  onError(error: MobileControlPlaneTransportError): void;
  onClose(): void;
};

export interface MobileControlPlaneEventConnection {
  close(): void;
  updateTopics?(topics: readonly string[]): void;
  updateAiSessionTransient?(subscription: AiSessionTransientSubscription): void;
}

export type MobileAppSessionTtyHandlers = {
  onOpen(): void;
  onSnapshot(data: string, pendingEscape: string, cols: number, rows: number): void;
  onOutput(data: string): void;
  onResize(cols: number, rows: number): void;
  onExit(code?: number | null, signal?: string | null): void;
  onError(error: MobileControlPlaneTransportError): void;
  onClose(): void;
};

export interface MobileAppSessionTtyConnection {
  sendInput(data: string): void;
  resize(cols: number, rows: number): void;
  close(): void;
}

export type MobileAuthenticatedWebSocketHandlers = {
  onOpen?(): void;
  onMessage(data: string | ArrayBuffer): void;
  onError?(error: MobileControlPlaneTransportError): void;
  onClose?(event: { code?: number; reason?: string }): void;
};

export type MobileAuthenticatedWebSocketOptions = {
  /** Same-origin absolute path, including any one-time query ticket. */
  path: string;
  protocols?: string | string[];
  binaryType?: 'arraybuffer';
  headers?: Record<string, string>;
};

export interface MobileAuthenticatedWebSocket {
  readonly readyState: number;
  send(data: string | ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export interface MobileControlPlaneTransport extends ControlPlaneClientTransport {
  readonly profile: MobileControlPlaneProfile;
  readonly currentCapabilities?: ControlPlanePublicCapabilities;
  request<T>(path: string, schema: z.ZodType<T>, init?: RequestInit, onUploadProgress?: (progress: number) => void): Promise<T>;
  requestBinary(path: string, init?: RequestInit): Promise<{ body: Uint8Array; filename?: string; contentType?: string }>;
  /** Recreates the transport connection for a new runtime epoch. */
  revalidate?(signal?: AbortSignal): Promise<void>;
  subscribeReady?(listener: () => void): () => void;
  /** Drops live transport state while the app is not allowed to stay connected. */
  suspend?(): void;
  /** Marks the next relay handshake as an explicit retry after a terminal trust result. */
  authorizeDeviceTrustRetry?(): void;
  connectEvents(handlers: MobileControlPlaneEventHandlers): MobileControlPlaneEventConnection;
  connectAppSessionTty(instanceId: string, sessionId: string, handlers: MobileAppSessionTtyHandlers): MobileAppSessionTtyConnection;
  /** Optional generic authenticated socket for remote desktop signaling and
   * fallback. Relay profiles without a byte-preserving channel must reject it
   * instead of inventing a parallel proxy protocol. */
  openAuthenticatedWebSocket?(options: MobileAuthenticatedWebSocketOptions, handlers: MobileAuthenticatedWebSocketHandlers): MobileAuthenticatedWebSocket;
}

export class MobileControlPlaneTransportError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly status?: number,
    readonly relayCloseCode?: number,
    readonly relayCloseReason?: string,
    readonly socketDomain?: string,
    readonly socketCode?: number,
  ) {
    super(message);
    this.name = 'MobileControlPlaneTransportError';
  }
}

export const MOBILE_CONTROL_PLANE_CLOSED_MESSAGE = 'The Control Plane is closed.';

const MOBILE_CONTROL_PLANE_CLOSED_CODES = new Set([
  'RELAY_PEER_DETACHED',
  'CONTROL_PLANE_CONNECTION_CLOSED',
  'CONTROL_PLANE_CONNECTION_UNAVAILABLE',
  'CONTROL_PLANE_UNAVAILABLE',
  'CONTROL_PLANE_UNREACHABLE',
]);

export function mobileControlPlaneClosedErrorCode(error: unknown) {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  const code = String((error as { code?: unknown }).code ?? '');
  return MOBILE_CONTROL_PLANE_CLOSED_CODES.has(code) ? code : undefined;
}
