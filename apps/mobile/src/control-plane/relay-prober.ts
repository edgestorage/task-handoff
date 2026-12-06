import type { RelayProbeResult } from './relay-scorer';
import { diagnosticLog } from '../observability/diagnostic-logs';

/** Two samples per candidate in the normal path: enough to see past one jittery RTT. */
export const RELAY_PROBE_SAMPLES = 2;
/** Background probes may wait longer than the first decision; they never gate it. */
export const RELAY_PROBE_SAMPLE_TIMEOUT_MS = 1_200;
/** The whole probe phase is bounded, so a silent Relay cannot stall the connection. */
export const RELAY_PROBE_BUDGET_MS = 3_000;
/**
 * Once one candidate has produced a usable measurement, nearby candidates get
 * this long to finish before the selection is confirmed. Without it an
 * unreachable remote candidate keeps the whole first connection waiting for
 * its timeout even though a usable local Relay already answered.
 */
export const RELAY_PROBE_EARLY_GRACE_MS = 100;
/** The cached-winner fast path only has to prove the known good Relay still answers. */
export const RELAY_PROBE_FAST_SAMPLES = 1;
export const RELAY_PROBE_FAST_BUDGET_MS = 400;

export interface RelayProbeTarget {
  allocationId: string;
  relayUrl: string;
}

export interface RelayProbeOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  samples?: number;
  budgetMs?: number;
  sampleTimeoutMs?: number;
  /** Time allowed for other in-flight candidates after the first measured one. */
  earlyGraceMs?: number;
  attemptId?: string;
  /** Cancels the probe batch when the surrounding connection attempt is abandoned. */
  signal?: AbortSignal;
  /** Mirrors the channel factory's trust check; an untrusted URL is never probed. */
  allowRelayUrl?: (url: URL) => boolean;
}

export interface RelayProbeBatch {
  /** Settled candidates available to confirm now, after the grace window. */
  ready: Promise<RelayProbeResult[]>;
  /** The same set plus candidates that finish later, bounded by the probe budget. */
  complete: Promise<RelayProbeResult[]>;
  /** The candidates that have settled so far, without waiting for the rest. */
  snapshot(): RelayProbeResult[];
  /** Stops background work and resolves both promises with whatever settled. */
  cancel(): void;
}

/**
 * `/connect` is the only path a client ever attaches to, so the probe rewrites it
 * to the Relay's unauthenticated `/probe` endpoint on the same origin.
 */
export function relayProbeUrl(relayUrl: string): URL {
  const url = new URL(relayUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = '/probe';
  url.search = '';
  url.hash = '';
  return url;
}

/**
 * Waits for the complete probe batch. Callers that need to confirm before every
 * candidate has timed out should use `startRelayProbeCandidates()` instead.
 */
export async function probeRelayCandidates(targets: readonly RelayProbeTarget[], options: RelayProbeOptions = {}): Promise<RelayProbeResult[]> {
  return startRelayProbeCandidates(targets, options).complete;
}

/**
 * Starts every candidate in parallel. `ready` opens after the first usable
 * measurement plus a short grace window, while the remaining probes keep
 * running for a later fallback. A candidate that fails, times out or is
 * untrusted comes back with a failure count and no `mobileRttMs`, which is how
 * the scorer learns to exclude it without a separate error channel.
 */
export function startRelayProbeCandidates(targets: readonly RelayProbeTarget[], options: RelayProbeOptions = {}): RelayProbeBatch {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  const samples = Math.max(1, options.samples ?? RELAY_PROBE_SAMPLES);
  const sampleTimeoutMs = options.sampleTimeoutMs ?? RELAY_PROBE_SAMPLE_TIMEOUT_MS;
  const deadline = now() + (options.budgetMs ?? RELAY_PROBE_BUDGET_MS);
  const allow = options.allowRelayUrl;
  const earlyGraceMs = Math.max(0, options.earlyGraceMs ?? RELAY_PROBE_EARLY_GRACE_MS);
  let resolveReady!: (results: RelayProbeResult[]) => void;
  let resolveComplete!: (results: RelayProbeResult[]) => void;
  const ready = new Promise<RelayProbeResult[]>((resolve) => { resolveReady = resolve; });
  const complete = new Promise<RelayProbeResult[]>((resolve) => { resolveComplete = resolve; });
  if (!targets.length) {
    resolveReady([]);
    resolveComplete([]);
    return { ready, complete, snapshot: () => [], cancel() {} };
  }

  const settled = new Map<number, RelayProbeResult>();
  const controllers = new Map<number, AbortController>();
  let remaining = targets.length;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let budgetTimer: ReturnType<typeof setTimeout> | undefined;
  let readySettled = false;
  let completeSettled = false;

  const snapshot = () => targets.flatMap((_target, index) => {
    const result = settled.get(index);
    return result ? [result] : [];
  });
  const cleanupSignal = () => {
    if (budgetTimer !== undefined) clearTimeout(budgetTimer);
    options.signal?.removeEventListener('abort', cancel);
  };
  const resolveReadyNow = () => {
    if (readySettled) return;
    readySettled = true;
    if (graceTimer !== undefined) clearTimeout(graceTimer);
    resolveReady(snapshot());
  };
  const resolveCompleteNow = () => {
    if (completeSettled) return;
    resolveReadyNow();
    completeSettled = true;
    cleanupSignal();
    resolveComplete(snapshot());
  };
  const cancel = () => {
    if (completeSettled) return;
    for (const controller of controllers.values()) controller.abort();
    resolveCompleteNow();
  };

  const settle = (index: number, result: RelayProbeResult) => {
    if (completeSettled) return;
    controllers.delete(index);
    settled.set(index, result);
    remaining -= 1;
    if (remaining === 0) {
      resolveCompleteNow();
      return;
    }
    if (!readySettled && result.mobileRttMs !== undefined && graceTimer === undefined) {
      if (earlyGraceMs === 0) resolveReadyNow();
      else graceTimer = setTimeout(resolveReadyNow, earlyGraceMs);
    }
  };

  if (options.signal?.aborted) cancel();
  else options.signal?.addEventListener('abort', cancel, { once: true });
  if (!completeSettled) {
    // Give the per-candidate deadline path a moment to record its final failure
    // result before the watchdog resolves the batch without it.
    budgetTimer = setTimeout(cancel, Math.max(0, deadline - now()) + 25);
    targets.forEach((target, index) => {
      const controller = new AbortController();
      controllers.set(index, controller);
      probeCandidate(target, { fetchImpl, now, samples, sampleTimeoutMs, deadline, allow, attemptId: options.attemptId, signal: controller.signal }).then(
        (result) => settle(index, result),
        () => settle(index, { allocationId: target.allocationId, sampleCount: 0, failureCount: 1 }),
      );
    });
  }
  return { ready, complete, snapshot, cancel };
}

async function probeCandidate(target: RelayProbeTarget, context: { fetchImpl: typeof fetch; now: () => number; samples: number; sampleTimeoutMs: number; deadline: number; allow?: (url: URL) => boolean; attemptId?: string; signal?: AbortSignal }): Promise<RelayProbeResult> {
  const base = { allocationId: target.allocationId, sampleCount: 0, failureCount: 0 };
  const startedAt = context.now();
  let url: URL;
  try {
    url = relayProbeUrl(target.relayUrl);
    // An untrusted candidate can never be attached to, so it must not be contacted either.
    if (context.allow && !context.allow(url)) {
      diagnosticLog.warn('relay.probe.candidate', { ...base, attemptId: context.attemptId, failureCount: 1, durationMs: context.now() - startedAt, reason: 'untrusted-relay' });
      return { ...base, failureCount: 1 };
    }
  } catch {
    diagnosticLog.warn('relay.probe.candidate', { ...base, attemptId: context.attemptId, failureCount: 1, durationMs: context.now() - startedAt, reason: 'invalid-relay-url' });
    return { ...base, failureCount: 1 };
  }
  const timings: number[] = [];
  let failures = 0;
  let httpFailures = 0;
  let networkFailures = 0;
  let timeoutFailures = 0;
  let budgetExhausted = false;
  for (let index = 0; index < context.samples; index += 1) {
    if (context.signal?.aborted) break;
    const remaining = context.deadline - context.now();
    if (remaining <= 0) {
      budgetExhausted = true;
      break;
    }
    const startedAt = context.now();
    try {
      const response = await withTimeout(context.fetchImpl(url, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        ...(context.signal ? { signal: context.signal } : {}),
      }), Math.min(context.sampleTimeoutMs, remaining));
      await response.arrayBuffer().catch(() => undefined);
      if (response.ok) timings.push(context.now() - startedAt);
      else {
        failures += 1;
        httpFailures += 1;
      }
    } catch (error) {
      failures += 1;
      if (isProbeTimeout(error)) timeoutFailures += 1;
      else networkFailures += 1;
    }
  }
  const sampleCount = timings.length + failures;
  const mobileRttMs = timings.length ? median(timings) : undefined;
  const result: RelayProbeResult = {
    allocationId: target.allocationId,
    sampleCount,
    failureCount: failures,
    ...(mobileRttMs === undefined ? {} : { mobileRttMs }),
  };
  const details = {
    attemptId: context.attemptId,
    allocationId: target.allocationId,
    relayHost: url.hostname,
    sampleCount,
    failureCount: failures,
    httpFailures,
    networkFailures,
    timeoutFailures,
    budgetExhausted,
    sampleRttsMs: timings,
    durationMs: context.now() - startedAt,
    ...(mobileRttMs === undefined ? {} : { mobileRttMs }),
  };
  // Early convergence aborts the requests we no longer need. That is not a
  // failed candidate and must not produce a misleading warning.
  if (context.signal?.aborted) return result;
  if (mobileRttMs === undefined || failures > 0) diagnosticLog.warn('relay.probe.candidate', details);
  else diagnosticLog.info('relay.probe.candidate', details);
  return result;
}

function isProbeTimeout(error: unknown) {
  if (!(error instanceof Error)) return false;
  return error.message === 'RELAY_PROBE_TIMEOUT' || error.name === 'TimeoutError' || error.name === 'AbortError';
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Races the request against a timer. React Native's fetch does not reliably
 * honour `AbortSignal.timeout`, so the timer is what actually bounds a probe; an
 * abandoned request costs one socket, never the connection attempt.
 */
function withTimeout(promise: Promise<Response>, timeoutMs: number): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('RELAY_PROBE_TIMEOUT')), Math.max(1, timeoutMs));
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}
