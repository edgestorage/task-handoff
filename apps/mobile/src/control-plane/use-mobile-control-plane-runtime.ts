import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { ControlPlaneClient } from '@task-handoff/control-plane-client';
import { supportsControlPlaneLiveActivities, supportsControlPlaneNotificationPush, type ControlPlanePublicCapabilities } from '@task-handoff/protocol/control-plane-access';
import { AiSessionTransientSubscriptionSchema, type AiSessionTransientSubscription } from '@task-handoff/protocol/events';
import type { CloudClientTrustOutcome } from '@task-handoff/cloud-contracts/mobile';

import { isCarPlayConnected, subscribeToCarPlayConnection } from '../carplay/runtime';
import { subscribeToAppLifecycle } from '../platform/lifecycle';
import { subscribeToNetworkState } from '../platform/network';
import { MobileReconnectBackoff } from '../platform/reconnect';
import { createMobileControlPlaneClient } from './client';
import { verifyControlPlaneIdentity } from './direct-enrollment';
import type { MobileControlPlaneProfile } from './profile';
import { mobileProfileStore, mobileSecureStore } from './runtime';
import {
  MOBILE_CONTROL_PLANE_CLOSED_MESSAGE,
  mergeMobileAiSessionTransientDemand,
  MobileControlPlaneTransportError,
  mobileControlPlaneClosedErrorCode,
} from './transport';
import { traceDiagnosticTask } from '../observability/diagnostic-timing';
import { diagnosticErrorDetails, diagnosticLog } from '../observability/diagnostic-logs';
import { isMobileDeviceTrustError } from './device-trust-error';
import type {
  MobileControlPlaneEvent,
  MobileControlPlaneEventConnection,
  MobileControlPlaneTransport,
} from './transport';

export type MobileControlPlaneRuntimePhase =
  | 'idle'
  | 'verifying'
  | 'loading'
  | 'connected'
  | 'reconnecting'
  | 'waiting-device-approval'
  | 'approved-connecting'
  | 'rejected'
  | 'expired'
  | 'revoked'
  | 'trust-required'
  | 'control-plane-closed'
  | 'offline'
  | 'session-expired'
  | 'error';

export type MobileControlPlaneDomain = {
  key: string;
  scope?: 'shared' | 'page';
  topics: readonly string[];
  /** Snapshot responsibility is separate from event subscription scope. */
  snapshotTopics?: readonly string[];
  background?: boolean;
  start(signal: AbortSignal): Promise<unknown>;
  stop(): void;
  offline?(): void;
  onEvent(event: MobileControlPlaneEvent): void;
  onConnectionError?(error?: MobileControlPlaneTransportError): void;
};

export type MobileControlPlaneRuntimeSnapshot = {
  phase: MobileControlPlaneRuntimePhase;
  error?: string;
  deviceTrust?: CloudClientTrustOutcome;
};

const CONNECT_TIMEOUT_MS = 12_000;
const STABLE_CONNECTION_MS = 15_000;
const IDEMPOTENCY_PENDING_RECONNECT_DELAY_MS = 10_000;
const DEVICE_TRUST_RETRY_INITIAL_MS = 2_000;
const DEVICE_TRUST_RETRY_MAX_MS = 30_000;
const MOBILE_SESSION_RENEWAL_WINDOW_MS = 7 * 24 * 60 * 60_000;
const MINIMUM_MOBILE_SESSION_RENEWAL_DELAY_MS = 60_000;
export const MOBILE_BACKGROUND_CONNECTION_GRACE_MS = 30_000;

export class MobileControlPlaneConnectionCoordinator {
  currentCapabilities: ControlPlanePublicCapabilities;
  private identityVerified = false;

  get liveActivityCapability() {
    return this.identityVerified ? supportsControlPlaneLiveActivities(this.currentCapabilities) : undefined;
  }
  private readonly domains = new Map<string, MobileControlPlaneDomain>();
  private readonly listeners = new Set<() => void>();
  private readonly transientDemands = new Map<symbol, AiSessionTransientSubscription>();
  private activeDomains: MobileControlPlaneDomain[] = [];
  private readonly syncedDomains = new Set<MobileControlPlaneDomain>();
  private connection?: MobileControlPlaneEventConnection;
  private abortController?: AbortController;
  private reconnect?: { timer: ReturnType<typeof setTimeout>; interruptible: boolean; unsubscribe?: () => void };
  private mobileSessionRenewalTimer?: ReturnType<typeof setTimeout>;
  private connectTimer?: ReturnType<typeof setTimeout>;
  private stableTimer?: ReturnType<typeof setTimeout>;
  private deviceTrustTimer?: ReturnType<typeof setTimeout>;
  private backgroundGraceTimer?: ReturnType<typeof setTimeout>;
  private backgroundGraceStartedAt?: number;
  private epoch = 0;
  private connectionSequence = 0;
  private foreground = false;
  private connected = true;
  private controlPlaneClosed = false;
  private carPlayConnected = false;
  private readonly reconnectBackoff = new MobileReconnectBackoff();
  private desiredSignature = '';
  private reconcileQueued = false;
  private pendingReconcileMode: 'domains' | 'environment' = 'environment';
  private pendingReconcileForce = false;
  private domainSyncPending = false;
  private mobileSessionRenewalSupported = true;
  private deviceTrustValue?: CloudClientTrustOutcome;
  private deviceTrustTerminal = false;
  private deviceTrustRetryAttempt = 0;
  private deviceTrustDeadline?: number;
  private deviceTrustRequestId?: string;
  private snapshotValue: MobileControlPlaneRuntimeSnapshot = { phase: 'idle' };

  constructor(
    readonly profile: MobileControlPlaneProfile,
    readonly api: ControlPlaneClient,
    readonly transport: MobileControlPlaneTransport,
  ) {
    this.currentCapabilities = profile.capabilities;
  }

  snapshot = () => this.snapshotValue;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  // Snapshot readiness belongs to the domain start operation, independently of
  // the shared event socket. Keep this process-local; it is not a wire field.
  isTopicSyncing(topic: string) {
    const phase = this.snapshotValue.phase;
    if (phase !== 'verifying' && phase !== 'loading' && phase !== 'reconnecting' && phase !== 'approved-connecting') return false;
    const domains = this.activeDomains.filter((domain) => domain.snapshotTopics?.includes(topic));
    return !domains.length || domains.some((domain) => !this.syncedDomains.has(domain));
  }

  register(domain: MobileControlPlaneDomain) {
    this.domains.set(domain.key, domain);
    diagnosticLog.info('runtime.domain.registered', {
      domainKey: domain.key,
      foreground: this.foreground,
      connected: this.connected,
      phase: this.snapshotValue.phase,
    });
    this.queueReconcile('domains');
    return () => {
      if (this.domains.get(domain.key) !== domain) return;
      this.domains.delete(domain.key);
      this.queueReconcile('domains');
    };
  }

  registerAiSessionTransientDemand(input: AiSessionTransientSubscription) {
    const token = Symbol('mobile-ai-session-transient-demand');
    this.transientDemands.set(token, AiSessionTransientSubscriptionSchema.parse(input));
    this.updateTransientDemand();
    return () => {
      this.transientDemands.delete(token);
      this.updateTransientDemand();
    };
  }

  setEnvironment(input: { foreground?: boolean; connected?: boolean; carPlayConnected?: boolean }) {
    const previousCarPlayConnected = this.carPlayConnected;
    if (input.foreground === true) this.resumeForeground();
    else if (input.foreground === false) this.beginBackgroundGrace();
    if (input.connected !== undefined) this.connected = input.connected;
    if (input.carPlayConnected !== undefined) this.carPlayConnected = input.carPlayConnected;
    if (this.carPlayConnected && this.backgroundGraceTimer) {
      this.clearBackgroundGrace();
      this.foreground = false;
      diagnosticLog.info('runtime.background_grace.skipped', { reason: 'carplay' });
    }
    if (previousCarPlayConnected !== this.carPlayConnected) {
      for (const listener of this.listeners) listener();
    }
    this.queueReconcile('environment');
  }

  isCarPlayConnected() { return this.carPlayConnected; }

  stop() {
    this.desiredSignature = '';
    this.reconnectBackoff.reset();
    this.syncedDomains.clear();
    this.domainSyncPending = false;
    this.controlPlaneClosed = false;
    this.deviceTrustValue = undefined;
    this.deviceTrustTerminal = false;
    this.deviceTrustRetryAttempt = 0;
    this.deviceTrustDeadline = undefined;
    this.deviceTrustRequestId = undefined;
    this.epoch += 1;
    this.clearTimers();
    this.clearBackgroundGrace();
    this.abortController?.abort();
    this.abortController = undefined;
    this.connection?.close();
    this.connection = undefined;
    for (const domain of this.activeDomains) domain.stop();
    this.activeDomains = [];
    this.transport.suspend?.();
    this.publish({ phase: 'idle' });
  }

  /** Re-arms one user-initiated trust attempt after a terminal decision. */
  retryDeviceTrust() {
    if (!this.deviceTrustTerminal || this.snapshotValue.phase === 'trust-required') return false;
    this.transport.authorizeDeviceTrustRetry?.();
    this.deviceTrustTerminal = false;
    this.deviceTrustValue = undefined;
    this.deviceTrustRetryAttempt = 0;
    this.deviceTrustDeadline = undefined;
    this.deviceTrustRequestId = undefined;
    this.reconnectBackoff.reset();
    diagnosticLog.info('runtime.device_trust.retry', { previousPhase: this.snapshotValue.phase });
    this.reconcile(true);
    return true;
  }

  private queueReconcile(mode: 'domains' | 'environment' = 'environment', force = false) {
    if (this.reconcileQueued) {
      if (mode === 'environment') this.pendingReconcileMode = 'environment';
      if (force) this.pendingReconcileForce = true;
      return;
    }
    this.reconcileQueued = true;
    this.pendingReconcileMode = mode;
    this.pendingReconcileForce = force;
    queueMicrotask(() => {
      const pendingMode = this.pendingReconcileMode;
      const pendingForce = this.pendingReconcileForce;
      this.reconcileQueued = false;
      this.pendingReconcileMode = 'environment';
      this.pendingReconcileForce = false;
      this.reconcile(pendingForce, pendingMode);
    });
  }

  private beginBackgroundGrace() {
    if (!this.foreground || this.backgroundGraceTimer) return;
    if (this.carPlayConnected) {
      this.foreground = false;
      return;
    }
    const startedAt = Date.now();
    this.backgroundGraceStartedAt = startedAt;
    diagnosticLog.info('runtime.background_grace.start', { graceMs: MOBILE_BACKGROUND_CONNECTION_GRACE_MS });
    this.backgroundGraceTimer = setTimeout(() => {
      this.backgroundGraceTimer = undefined;
      this.backgroundGraceStartedAt = undefined;
      if (!this.foreground) return;
      this.foreground = false;
      diagnosticLog.info('runtime.background_grace.expired', {
        graceMs: MOBILE_BACKGROUND_CONNECTION_GRACE_MS,
        elapsedMs: Date.now() - startedAt,
      });
      this.queueReconcile('environment');
    }, MOBILE_BACKGROUND_CONNECTION_GRACE_MS);
  }

  private resumeForeground() {
    const startedAt = this.backgroundGraceStartedAt;
    if (this.foreground && startedAt === undefined) return;
    const graceExpired = startedAt !== undefined
      && Date.now() - startedAt >= MOBILE_BACKGROUND_CONNECTION_GRACE_MS;
    this.clearBackgroundGrace();
    this.foreground = true;
    this.reconnectBackoff.reset();
    if (graceExpired) {
      diagnosticLog.info('runtime.background_grace.expired_while_suspended', {
        graceMs: MOBILE_BACKGROUND_CONNECTION_GRACE_MS,
        elapsedMs: Date.now() - startedAt,
      });
    }
    if (this.reconnect?.interruptible ?? graceExpired) this.queueReconcile('environment', true);
  }

  private clearBackgroundGrace() {
    if (this.backgroundGraceTimer) clearTimeout(this.backgroundGraceTimer);
    this.backgroundGraceTimer = undefined;
    this.backgroundGraceStartedAt = undefined;
  }

  private reconcile(force = false, mode: 'domains' | 'environment' | 'transport-ready' = 'environment') {
    const desired = this.desiredDomains();
    const signature = desired.map((domain) => domain.key).sort().join('\u0000');
    if (!force && signature === this.desiredSignature) return;
    this.desiredSignature = signature;
    if (!force && mode === 'domains' && this.connected && this.abortController && !this.abortController.signal.aborted) {
      // Route-scoped domains come and go as the user navigates. They share the
      // already authenticated transport, so applying a delta must not replace a
      // healthy Relay channel or reset in-flight reads.
      if (this.snapshotValue.phase === 'connected') {
        void this.applyDomainDelta(desired);
        return;
      }
      // Startup already owns the one authentication and socket attempt. A route
      // that appears while that attempt is verifying or loading joins the
      // pending domain set instead of aborting reads that are already in flight.
      if (this.snapshotValue.phase !== 'session-expired' && this.snapshotValue.phase !== 'offline') {
        this.domainSyncPending = true;
        return;
      }
    }
    void this.restart(desired, mode === 'transport-ready');
  }

  private desiredDomains() {
    return this.connected
      ? [...this.domains.values()].filter((domain) => this.foreground || (this.carPlayConnected && domain.background))
      : [];
  }

  private async startDomain(domain: MobileControlPlaneDomain, abortController: AbortController, mode: 'startup' | 'delta') {
    const current = () => this.abortController === abortController && !abortController.signal.aborted
      && this.domains.get(domain.key) === domain && this.activeDomains.includes(domain);
    try {
      await traceDiagnosticTask('runtime.domain.load', {
        domainKey: domain.key, controlPlaneId: this.profile.identity.controlPlaneId,
        connectionSequence: this.connectionSequence,
      }, () => domain.start(abortController.signal), abortController.signal);
    } catch (cause) {
      if (!current()) return;
      if (mode === 'startup' && (domain.scope !== 'page' || isMobileDeviceTrustError(cause)
        || mobileControlPlaneClosedErrorCode(cause))) throw cause;
      domain.onConnectionError?.(cause instanceof MobileControlPlaneTransportError ? cause : cause instanceof Error
        ? new MobileControlPlaneTransportError('CONTROL_PLANE_DOMAIN_START_FAILED', cause.message, true)
        : undefined);
      return;
    }
    if (!current()) return;
    this.syncedDomains.add(domain);
    for (const listener of this.listeners) listener();
  }

  private async startDomains(abortController: AbortController, started: Set<string>) {
    const desired = this.desiredDomains();
    const desiredKeys = new Set(desired.map((domain) => domain.key));
    for (const domain of this.activeDomains) {
      if (!desiredKeys.has(domain.key)) {
        domain.stop();
        this.syncedDomains.delete(domain);
      }
    }
    this.activeDomains = desired;
    this.domainSyncPending = false;
    await Promise.all(desired.filter((domain) => !started.has(domain.key)).map(async (domain) => {
      started.add(domain.key);
      await this.startDomain(domain, abortController, 'startup');
    }));
  }

  private async applyDomainDelta(desired: MobileControlPlaneDomain[]) {
    this.domainSyncPending = false;
    const desiredKeys = new Set(desired.map((domain) => domain.key));
    const activeKeys = new Set(this.activeDomains.map((domain) => domain.key));
    for (const domain of this.activeDomains) {
      if (!desiredKeys.has(domain.key)) {
        domain.stop();
        this.syncedDomains.delete(domain);
      }
    }
    const added = desired.filter((domain) => !activeKeys.has(domain.key));
    this.activeDomains = desired;

    const abortController = this.abortController;
    if (!abortController || abortController.signal.aborted) return;
    const topics = [...new Set(desired.flatMap((domain) => [...domain.topics]))].sort();
    this.connection?.updateTopics?.(topics);
    await Promise.all(added.map((domain) => this.startDomain(domain, abortController, 'delta')));
  }

  private async restart(desired: MobileControlPlaneDomain[], transportReady: boolean) {
    const epoch = ++this.epoch;
    this.syncedDomains.clear();
    this.clearTimers();
    this.abortController?.abort();
    this.connection?.close();
    this.connection = undefined;
    for (const domain of this.activeDomains) domain.stop();
    this.activeDomains = desired;
    this.domainSyncPending = false;
    if (!this.connected) {
      this.transport.suspend?.();
      for (const domain of this.domains.values()) domain.offline?.();
      diagnosticLog.info('runtime.connect.skipped', { reason: 'offline', previousPhase: this.snapshotValue.phase });
      this.publish({ phase: 'offline' });
      return;
    }
    if (!desired.length) {
      this.transport.suspend?.();
      diagnosticLog.info('runtime.connect.skipped', { reason: 'no-domains', previousPhase: this.snapshotValue.phase });
      this.publish({ phase: 'idle' });
      return;
    }
    if (this.deviceTrustTerminal && this.deviceTrustValue) {
      this.transport.suspend?.();
      diagnosticLog.info('runtime.connect.skipped', { reason: 'device-trust-terminal', previousPhase: this.snapshotValue.phase, trustState: this.deviceTrustValue.state });
      this.publishTrustOutcome(this.deviceTrustValue);
      return;
    }
    const connectionId = `runtime_${Date.now().toString(36)}_${++this.connectionSequence}`;
    const connectionContext = { connectionId, connectionSequence: this.connectionSequence, controlPlaneId: this.profile.identity.controlPlaneId };
    const startedAt = performance.now();
    const elapsedMs = () => Math.round(performance.now() - startedAt);
    diagnosticLog.info('runtime.connect.start', {
      ...connectionContext,
      accessKind: this.profile.access.kind,
      reconnectAttempts: this.reconnectBackoff.attempts,
      domains: desired.length,
      domainKeys: desired.map((domain) => domain.key).sort(),
      foreground: this.foreground,
      carPlayConnected: this.carPlayConnected,
    });
    const abortController = new AbortController();
    this.abortController = abortController;
    try {
      this.publish(this.deviceTrustValue?.state === 'pending'
        ? { phase: 'waiting-device-approval', deviceTrust: this.deviceTrustValue }
        : { phase: this.controlPlaneClosed
          ? 'control-plane-closed'
          : this.reconnectBackoff.attempts ? 'reconnecting' : 'verifying' });
      if (!transportReady) {
        await traceDiagnosticTask('runtime.transport.revalidate', connectionContext,
          () => this.revalidateTransport(abortController.signal), abortController.signal);
      }
      diagnosticLog.info('runtime.transport.ready', { connectionId, durationMs: elapsedMs(), reconnectAttempts: this.reconnectBackoff.attempts });
      if (!this.live(epoch, abortController)) return;
      if (this.profile.access.kind === 'direct' && this.mobileSessionRenewalSupported) {
        try {
          const renewal = await traceDiagnosticTask('runtime.auth.renew', connectionContext,
            () => this.api.auth.renewMobileSession(abortController.signal), abortController.signal);
          if (!this.live(epoch, abortController)) return;
          this.scheduleMobileSessionRenewal(renewal.expiresAt);
        } catch (cause) {
          // Compatibility for v0.0.28: older Control Planes do not expose mobile session renewal.
          const fallback = mobileRenewalFallback(cause);
          if (!fallback) throw cause;
          if (fallback === 'unsupported') this.mobileSessionRenewalSupported = false;
        }
      }
      if (!this.live(epoch, abortController)) return;
      const auth = await traceDiagnosticTask('runtime.auth.session', connectionContext,
        () => this.api.auth.session(abortController.signal), abortController.signal);
      if (!this.live(epoch, abortController)) return;
      if (!auth.authenticated) {
        diagnosticLog.warn('runtime.auth.session.rejected', { connectionId, durationMs: elapsedMs() });
        this.publish({ phase: 'session-expired', error: 'The mobile Control Plane session expired.' });
        return;
      }
      const identity = this.api.auth.identity
        ? await traceDiagnosticTask('runtime.auth.identity', connectionContext,
          () => this.api.auth.identity({ extendedCapabilities: true }), abortController.signal).catch(() => undefined)
        : undefined;
      if (!this.live(epoch, abortController)) return;
      const payload = identity?.data.payload;
      const pinned = payload && payload.publicKey.fingerprint === this.profile.identity.publicKeyFingerprint;
      const matches = pinned && (this.profile.access.kind === 'direct'
        ? payload.controlPlaneId === this.profile.identity.controlPlaneId
        : await verifyControlPlaneIdentity(payload, identity.data.signature).then(() => true, () => false));
      if (!this.live(epoch, abortController)) return;
      this.identityVerified = !!matches;
      this.currentCapabilities = matches ? payload.capabilities : { ...this.profile.capabilities, notificationPush: false, liveActivities: false };
      diagnosticLog.info('runtime.identity.capabilities', { matched: !!matches,
        liveActivities: this.liveActivityCapability,
        notificationPush: supportsControlPlaneNotificationPush(this.currentCapabilities) });
      this.publish(this.deviceTrustValue?.state === 'pending'
        ? { phase: 'approved-connecting', deviceTrust: this.deviceTrustValue }
        : { phase: this.controlPlaneClosed
          ? 'control-plane-closed'
          : this.reconnectBackoff.attempts ? 'reconnecting' : 'loading' });
      const started = new Set<string>();
      await this.startDomains(abortController, started);
      if (!this.live(epoch, abortController)) return;
      if (this.domainSyncPending) {
        await this.startDomains(abortController, started);
        if (!this.live(epoch, abortController)) return;
      }
      if (!this.activeDomains.length) {
        this.transport.suspend?.();
        diagnosticLog.info('runtime.connect.skipped', { reason: 'no-domains', previousPhase: this.snapshotValue.phase });
        this.publish({ phase: 'idle' });
        return;
      }
      const topics = [...new Set(this.activeDomains.flatMap((domain) => [...domain.topics]))].sort();
      const aiSessionTransient = this.aggregateTransientDemand();
      const eventsStartedAt = performance.now();
      diagnosticLog.info('runtime.events.subscribe.start', { connectionId, topicCount: topics.length });
      this.connection = this.transport.connectEvents({
        topics,
        aiSessionTransient,
        onOpen: () => {
          if (!this.live(epoch, abortController)) return;
          this.clearConnectTimer();
          this.controlPlaneClosed = false;
          if (this.domainSyncPending) void this.applyDomainDelta(this.desiredDomains());
          diagnosticLog.info('runtime.connected', {
            connectionId, durationMs: elapsedMs(), eventSubscribeMs: Math.round(performance.now() - eventsStartedAt), reconnectAttempts: this.reconnectBackoff.attempts,
          });
          this.deviceTrustValue = undefined;
          this.deviceTrustTerminal = false;
          this.deviceTrustRetryAttempt = 0;
          this.deviceTrustDeadline = undefined;
          this.deviceTrustRequestId = undefined;
          this.publish({ phase: 'connected' });
          this.stableTimer = setTimeout(() => {
            if (this.live(epoch, abortController)) this.reconnectBackoff.reset();
          }, STABLE_CONNECTION_MS);
        },
        onEvent: (event) => {
          if (!this.live(epoch, abortController)) return;
          for (const domain of this.activeDomains) domain.onEvent(event);
        },
        onError: (error) => {
          if (!this.live(epoch, abortController)) return;
          diagnosticLog.warn('runtime.connection.failed', { connectionId, phase: this.snapshotValue.phase, durationMs: elapsedMs(), ...diagnosticErrorDetails(error) });
          for (const domain of this.activeDomains) domain.onConnectionError?.(error);
          this.scheduleReconnect(epoch, abortController, error);
        },
        onClose: () => {
          if (!this.live(epoch, abortController)) return;
          diagnosticLog.warn('runtime.connection.closed', { connectionId, phase: this.snapshotValue.phase, durationMs: elapsedMs() });
          for (const domain of this.activeDomains) domain.onConnectionError?.();
          this.scheduleReconnect(epoch, abortController);
        },
      });
      this.connectTimer = setTimeout(() => {
        if (!this.live(epoch, abortController) || this.snapshotValue.phase === 'connected') return;
        diagnosticLog.warn('runtime.connect.timeout', { connectionId, timeoutMs: CONNECT_TIMEOUT_MS, phase: this.snapshotValue.phase, durationMs: elapsedMs() });
        this.connection?.close();
        this.scheduleReconnect(epoch, abortController, 'The Control Plane event connection timed out.');
      }, CONNECT_TIMEOUT_MS);
    } catch (cause) {
      if (!this.live(epoch, abortController)) return;
      diagnosticLog.error('runtime.connect.failed', { connectionId, durationMs: elapsedMs(), phase: this.snapshotValue.phase, ...diagnosticErrorDetails(cause) });
      if (isMobileDeviceTrustError(cause)) {
        this.handleDeviceTrustOutcome(cause.outcome, epoch, abortController);
        return;
      }
      const connectionError = mobileConnectionError(cause);
      for (const domain of desired) domain.onConnectionError?.(connectionError);
      this.scheduleReconnect(epoch, abortController, cause);
    }
  }

  private updateTransientDemand() {
    const next = this.aggregateTransientDemand();
    this.connection?.updateAiSessionTransient?.(next);
  }

  private aggregateTransientDemand(): AiSessionTransientSubscription {
    return mergeMobileAiSessionTransientDemand(this.transientDemands.values());
  }

  private scheduleReconnect(epoch: number, abortController: AbortController, cause?: unknown) {
    if (!this.live(epoch, abortController) || this.reconnect) return;
    if (isMobileDeviceTrustError(cause)) {
      this.handleDeviceTrustOutcome(cause.outcome, epoch, abortController);
      return;
    }
    this.syncedDomains.clear();
    for (const listener of this.listeners) listener();
    this.clearConnectTimer();
    if (this.stableTimer) clearTimeout(this.stableTimer);
    this.stableTimer = undefined;
    const closedCode = mobileControlPlaneClosedErrorCode(cause);
    if (closedCode) {
      this.controlPlaneClosed = true;
      diagnosticLog.warn('runtime.control_plane.closed', { code: closedCode, phase: this.snapshotValue.phase });
    }
    const error = this.controlPlaneClosed
      ? MOBILE_CONTROL_PLANE_CLOSED_MESSAGE
      : cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : undefined;
    this.publish(this.controlPlaneClosed
      ? { phase: 'control-plane-closed', error }
      : { phase: 'reconnecting', ...(error ? { error } : {}) });
    const backoff = this.reconnectBackoff.next();
    const interruptible = !idempotencyPendingError(cause);
    const delay = Math.max(backoff.delay, interruptible ? 0 : IDEMPOTENCY_PENDING_RECONNECT_DELAY_MS);
    diagnosticLog.warn('runtime.reconnect.scheduled', { attempt: backoff.attempt, delayMs: delay, errorPresent: Boolean(error) });
    const timer = setTimeout(() => {
      if (!this.live(epoch, abortController)) return;
      this.reconcile(true);
    }, delay);
    this.reconnect = { timer, interruptible };
    if (interruptible) {
      this.reconnect.unsubscribe = this.transport.subscribeReady?.(() => {
        if (!this.live(epoch, abortController) || this.reconnect?.timer !== timer || !this.connected
          || !this.foreground || this.backgroundGraceTimer) return;
        diagnosticLog.info('runtime.reconnect.transport_ready', { attempt: backoff.attempt });
        this.reconcile(true, 'transport-ready');
      });
    }
  }

  private clearReconnect() {
    if (!this.reconnect) return;
    clearTimeout(this.reconnect.timer);
    this.reconnect.unsubscribe?.();
    this.reconnect = undefined;
  }

  private handleDeviceTrustOutcome(outcome: CloudClientTrustOutcome, epoch: number, abortController: AbortController) {
    if (!this.live(epoch, abortController)) return;
    this.clearConnectTimer();
    if (this.stableTimer) clearTimeout(this.stableTimer);
    this.clearReconnect();
    if (this.deviceTrustTimer) clearTimeout(this.deviceTrustTimer);
    this.stableTimer = undefined;
    this.deviceTrustTimer = undefined;
    this.reconnectBackoff.reset();
    this.deviceTrustValue = outcome;
    if (outcome.state === 'pending') {
      this.deviceTrustTerminal = false;
      if (this.deviceTrustRequestId !== outcome.requestId || this.deviceTrustDeadline === undefined) {
        this.deviceTrustRequestId = outcome.requestId;
        this.deviceTrustDeadline = Date.now() + Math.max(0, Date.parse(outcome.expiresAt) - Date.parse(outcome.issuedAt));
      }
      diagnosticLog.info('runtime.device_trust.pending', {
        requestId: outcome.requestId,
        reason: outcome.reason,
        retryAttempt: this.deviceTrustRetryAttempt,
        expiresInMs: Math.max(0, (this.deviceTrustDeadline ?? Date.now()) - Date.now()),
      });
      this.publishTrustOutcome(outcome);
      this.scheduleDeviceTrustRetry(epoch, abortController, outcome);
      return;
    }
    this.deviceTrustTerminal = true;
    this.deviceTrustRetryAttempt = 0;
    this.deviceTrustDeadline = undefined;
    this.deviceTrustRequestId = undefined;
    diagnosticLog.warn('runtime.device_trust.terminal', { state: outcome.state, reason: outcome.reason, requestId: outcome.requestId });
    this.publishTrustOutcome(outcome);
  }

  private scheduleDeviceTrustRetry(epoch: number, abortController: AbortController, outcome: CloudClientTrustOutcome) {
    const remainingMs = (this.deviceTrustDeadline ?? Date.now()) - Date.now();
    if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
      this.deviceTrustTerminal = true;
      this.publish({ phase: 'expired', deviceTrust: outcome });
      return;
    }
    const retryDelayMs = Math.min(
      DEVICE_TRUST_RETRY_MAX_MS,
      DEVICE_TRUST_RETRY_INITIAL_MS * (2 ** Math.min(this.deviceTrustRetryAttempt, 5)),
      remainingMs,
    );
    this.deviceTrustRetryAttempt += 1;
    diagnosticLog.info('runtime.device_trust.retry_scheduled', { retryAttempt: this.deviceTrustRetryAttempt, retryDelayMs, remainingMs });
    this.deviceTrustTimer = setTimeout(() => {
      this.deviceTrustTimer = undefined;
      if (!this.live(epoch, abortController)) return;
      if ((this.deviceTrustDeadline ?? 0) <= Date.now()) {
        this.deviceTrustTerminal = true;
        diagnosticLog.warn('runtime.device_trust.expired', { requestId: outcome.requestId });
        this.publish({ phase: 'expired', deviceTrust: outcome });
        return;
      }
      this.reconcile(true);
    }, retryDelayMs);
  }

  private publishTrustOutcome(outcome: CloudClientTrustOutcome) {
    const phase = outcome.state === 'pending' ? 'waiting-device-approval' : outcome.state;
    this.publish({ phase, deviceTrust: outcome });
  }

  private revalidateTransport(signal: AbortSignal) {
    // Each runtime epoch owns its reconnect attempt. Coalescing this across epochs
    // can make a foreground restart wait forever on an attempt frozen by iOS.
    return Promise.resolve(this.transport.revalidate?.(signal));
  }

  private live(epoch: number, abortController: AbortController) {
    return epoch === this.epoch && this.abortController === abortController && !abortController.signal.aborted;
  }

  private clearConnectTimer() {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = undefined;
  }

  private scheduleMobileSessionRenewal(expiresAt: string) {
    if (this.mobileSessionRenewalTimer) clearTimeout(this.mobileSessionRenewalTimer);
    const delay = Math.max(
      MINIMUM_MOBILE_SESSION_RENEWAL_DELAY_MS,
      Date.parse(expiresAt) - Date.now() - MOBILE_SESSION_RENEWAL_WINDOW_MS,
    );
    this.mobileSessionRenewalTimer = setTimeout(() => {
      this.mobileSessionRenewalTimer = undefined;
      if (this.desiredSignature) this.reconcile(true);
    }, delay);
  }

  private clearTimers() {
    this.clearReconnect();
    if (this.stableTimer) clearTimeout(this.stableTimer);
    if (this.mobileSessionRenewalTimer) clearTimeout(this.mobileSessionRenewalTimer);
    if (this.deviceTrustTimer) clearTimeout(this.deviceTrustTimer);
    this.stableTimer = undefined;
    this.mobileSessionRenewalTimer = undefined;
    this.deviceTrustTimer = undefined;
    this.clearConnectTimer();
  }

  private publish(snapshot: MobileControlPlaneRuntimeSnapshot) {
    if (this.snapshotValue.phase === snapshot.phase
      && this.snapshotValue.error === snapshot.error
      && sameTrustOutcome(this.snapshotValue.deviceTrust, snapshot.deviceTrust)) return;
    diagnosticLog.info('runtime.phase', { phase: snapshot.phase, previousPhase: this.snapshotValue.phase, errorPresent: Boolean(snapshot.error) });
    this.snapshotValue = snapshot;
    for (const listener of this.listeners) listener();
  }
}

function idempotencyPendingError(error: unknown) {
  return String((error as { code?: unknown } | null)?.code ?? '') === 'IDEMPOTENCY_REQUEST_IN_PROGRESS';
}

function sameTrustOutcome(left?: CloudClientTrustOutcome, right?: CloudClientTrustOutcome) {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.state === right.state
    && left.reason === right.reason
    && left.requestId === right.requestId
    && left.issuedAt === right.issuedAt
    && left.expiresAt === right.expiresAt;
}

function mobileConnectionError(cause: unknown) {
  if (cause instanceof MobileControlPlaneTransportError) return cause;
  if (!cause || typeof cause !== 'object') return undefined;
  const code = 'code' in cause && typeof (cause as { code?: unknown }).code === 'string'
    ? String((cause as { code: string }).code)
    : 'CONTROL_PLANE_CONNECTION_FAILED';
  const message = cause instanceof Error && cause.message ? cause.message : 'The Control Plane connection failed.';
  const status = 'status' in cause && typeof (cause as { status?: unknown }).status === 'number'
    ? Number((cause as { status: number }).status)
    : undefined;
  return new MobileControlPlaneTransportError(code, message, true, status);
}

function mobileRenewalFallback(cause: unknown) {
  if (!cause || typeof cause !== 'object') return undefined;
  const status = 'status' in cause && typeof cause.status === 'number' ? cause.status : undefined;
  if (status === 404 || status === 405) return 'unsupported' as const;
  if (status === 401 || status === 403) return 'unauthorized' as const;
  return undefined;
}

type DirectClient = ReturnType<typeof createMobileControlPlaneClient>;

export type MobileControlPlaneRuntimeDependencies = {
  activeProfile(): Promise<MobileControlPlaneProfile | undefined>;
  subscribeProfiles(listener: (activatedProfile?: MobileControlPlaneProfile) => void): () => void;
  createClient(profile: MobileControlPlaneProfile): DirectClient;
  subscribeLifecycle: typeof subscribeToAppLifecycle;
  subscribeNetwork: typeof subscribeToNetworkState;
  subscribeCarPlay(listener: (connected: boolean) => void): () => void;
  carPlayConnected(): Promise<boolean>;
};

const defaultDependencies: MobileControlPlaneRuntimeDependencies = {
  activeProfile: () => mobileProfileStore.active(),
  subscribeProfiles: (listener) => mobileProfileStore.subscribe(listener),
  createClient: (profile) => createMobileControlPlaneClient(profile, mobileSecureStore),
  subscribeLifecycle: subscribeToAppLifecycle,
  subscribeNetwork: subscribeToNetworkState,
  subscribeCarPlay: subscribeToCarPlayConnection,
  carPlayConnected: isCarPlayConnected,
};

export type MobileControlPlaneRuntimeValue = {
  aiSessionsCapability: boolean;
  api?: ControlPlaneClient;
  carPlayConnected: boolean;
  controlPlaneId?: string;
  controlPlaneOrigin?: string;
  coordinator?: MobileControlPlaneConnectionCoordinator;
  deviceTrust?: CloudClientTrustOutcome;
  nodeCapability: boolean;
  phase: MobileControlPlaneRuntimePhase;
  profile?: MobileControlPlaneProfile;
  retryDeviceTrust(): boolean;
  notificationCapability?: boolean;
  liveActivityCapability?: boolean;
  triggerCapability: boolean;
  storyCapability: boolean;
  transport?: MobileControlPlaneTransport;
};

const Context = createContext<MobileControlPlaneRuntimeValue | undefined>(undefined);

export function MobileControlPlaneRuntimeProvider({
  children,
  dependencies = defaultDependencies,
}: {
  children?: ReactNode;
  dependencies?: MobileControlPlaneRuntimeDependencies;
}) {
  const [active, setActive] = useState<{ direct: DirectClient; profile: MobileControlPlaneProfile; coordinator: MobileControlPlaneConnectionCoordinator }>();
  const [, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    let activation = 0;
    let coordinator: MobileControlPlaneConnectionCoordinator | undefined;
    let foreground = false;
    let connected = true;
    let carPlayConnected = false;
    let unsubscribeCoordinator: (() => void) | undefined;
    const applyEnvironment = () => coordinator?.setEnvironment({ foreground, connected, carPlayConnected });
    const activate = async (activatedProfile?: MobileControlPlaneProfile) => {
      const currentActivation = ++activation;
      diagnosticLog.info('runtime.activation.start', { activation: currentActivation });
      const profile = activatedProfile ?? await traceDiagnosticTask('runtime.activation.profile.load', { activation: currentActivation }, () => dependencies.activeProfile());
      if (!live || currentActivation !== activation) return;
      diagnosticLog.info('runtime.activation.profile', {
        activation: currentActivation,
        hasProfile: Boolean(profile),
        accessKind: profile?.access.kind,
        controlPlaneId: profile?.identity.controlPlaneId,
        foreground,
        connected,
      });
      unsubscribeCoordinator?.();
      coordinator?.stop();
      coordinator = undefined;
      if (!profile) {
        setActive(undefined);
        return;
      }
      const direct = dependencies.createClient(profile);
      coordinator = new MobileControlPlaneConnectionCoordinator(profile, direct.api, direct.transport);
      unsubscribeCoordinator = coordinator.subscribe(() => setRevision((value) => value + 1));
      applyEnvironment();
      setActive({ direct, profile, coordinator });
    };
    const unsubscribeProfiles = dependencies.subscribeProfiles((profile) => { void activate(profile); });
    const unsubscribeLifecycle = dependencies.subscribeLifecycle((phase) => { foreground = phase === 'active'; applyEnvironment(); });
    const unsubscribeNetwork = dependencies.subscribeNetwork((network) => { connected = network.connected; applyEnvironment(); });
    const unsubscribeCarPlay = dependencies.subscribeCarPlay((value) => { carPlayConnected = value; applyEnvironment(); });
    void dependencies.carPlayConnected().then((value) => { if (live) { carPlayConnected = value; applyEnvironment(); } }).catch(() => undefined);
    void activate().catch((cause) => {
      diagnosticLog.error('runtime.activation.failed', diagnosticErrorDetails(cause));
    });
    return () => {
      live = false;
      activation += 1;
      unsubscribeProfiles();
      unsubscribeLifecycle();
      unsubscribeNetwork();
      unsubscribeCarPlay();
      unsubscribeCoordinator?.();
      coordinator?.stop();
    };
  }, [dependencies]);
  const activeCarPlayConnected = active?.coordinator.isCarPlayConnected() ?? false;
  const activeSnapshot = active?.coordinator.snapshot();
  const activePhase = activeSnapshot?.phase ?? 'idle';
  const activeDeviceTrust = activeSnapshot?.deviceTrust;
  const value = useMemo<MobileControlPlaneRuntimeValue>(() => ({
    aiSessionsCapability: (active?.coordinator.currentCapabilities.aiSessions ?? active?.direct.transport.currentCapabilities?.aiSessions ?? active?.profile.capabilities.aiSessions) === true,
    api: active?.direct.api,
    carPlayConnected: activeCarPlayConnected,
    controlPlaneId: active?.profile.identity.controlPlaneId,
    controlPlaneOrigin: active?.profile.access.kind === 'direct' ? active.profile.access.origin : undefined,
    coordinator: active?.coordinator,
    deviceTrust: activeDeviceTrust,
    nodeCapability: (active?.coordinator.currentCapabilities.nodes ?? active?.direct.transport.currentCapabilities?.nodes ?? active?.profile.capabilities.nodes) === true,
    phase: activePhase,
    profile: active?.profile,
    retryDeviceTrust: () => active?.coordinator.retryDeviceTrust() ?? false,
    notificationCapability: supportsControlPlaneNotificationPush(active?.coordinator.currentCapabilities),
    liveActivityCapability: active?.coordinator.liveActivityCapability,
    triggerCapability: (active?.coordinator.currentCapabilities.triggers ?? active?.direct.transport.currentCapabilities?.triggers ?? active?.profile.capabilities.triggers) === true,
    storyCapability: (active?.coordinator.currentCapabilities.stories ?? active?.direct.transport.currentCapabilities?.stories ?? active?.profile.capabilities.stories) === true,
    transport: active?.direct.transport,
  }), [active, activeCarPlayConnected, activeDeviceTrust, activePhase]);
  return createElement(Context.Provider, { value }, children);
}

export function useMobileControlPlaneRuntime() {
  const value = useContext(Context);
  if (!value) throw new Error('useMobileControlPlaneRuntime must be used inside MobileControlPlaneRuntimeProvider.');
  return value;
}

export function useOptionalMobileControlPlaneRuntime() {
  return useContext(Context);
}

const noRuntimeSubscription = () => () => undefined;

/** Whether this topic's authoritative snapshot is still recovering. */
export function useMobileControlPlaneTopicSyncing(topic: string) {
  const { coordinator } = useMobileControlPlaneRuntime();
  return useSyncExternalStore(
    coordinator?.subscribe ?? noRuntimeSubscription,
    () => coordinator?.isTopicSyncing(topic) ?? false,
    () => false,
  );
}
