import { MOBILE_PUBLIC_PROVIDERS_PATH, MOBILE_REFRESH_RECOVERY_PATH } from '@task-handoff/cloud-contracts/mobile';
import { isReplayableRelaySessionMutation } from '@task-handoff/control-plane-client';

import { diagnosticLog } from '../observability/diagnostic-logs';
import { traceDiagnosticTask } from '../observability/diagnostic-timing';
import type { ValueStore } from '../platform/secure-storage';
import { readCloudDiscoveryCache, writeCloudDiscoveryCache } from './cache';
import { queryCloudDiscoveryTxt, type CloudFetch, type CloudFetchResponse } from './doh';
import { hostMatchesSuffix, parseCloudDiscoveryRecord, type CloudDiscoveryConfig } from './format';
import { defaultCloudFetch } from './transport';

export type CloudRequestFunction = (input: string, init?: RequestInit) => Promise<CloudFetchResponse>;

export type CloudEndpointResolverOptions = {
  config?: CloudDiscoveryConfig;
  fallbackOrigin: string;
  store?: ValueStore;
  fetchImpl?: CloudFetch;
  now?: () => number;
  queryTimeoutMs?: number;
  healthTimeoutMs?: number;
  healthCheckPath?: string;
  cacheMaxAgeMs?: number;
  cooldownMs?: number;
};

type DiscoverySource = 'txt' | 'cache' | 'fallback';
type CloudRequestAttempt = { kind: 'response'; response: CloudFetchResponse } | { kind: 'error'; error: unknown };

export class CloudEndpointResolver {
  private candidates: string[];
  private active: string;
  private lastGood?: string;
  private recordText?: string;
  private fetchedAt = 0;
  private source: DiscoverySource = 'fallback';
  private initialized?: Promise<void>;
  private cacheLoaded?: Promise<boolean>;
  private refreshing?: Promise<void>;
  private usedCachedFastPath = false;
  private readonly cooldowns = new Map<string, number>();
  private readonly config?: CloudDiscoveryConfig;
  private readonly fallbackOrigin: string;
  private readonly store?: ValueStore;
  private readonly fetchImpl: CloudFetch;
  private readonly now: () => number;
  private readonly queryTimeoutMs: number;
  private readonly healthTimeoutMs: number;
  private readonly healthCheckPath: string;
  private readonly cacheMaxAgeMs: number;
  private readonly cooldownMs: number;

  constructor(options: CloudEndpointResolverOptions) {
    this.config = options.config;
    this.fallbackOrigin = new URL(options.config?.fallbackOrigin ?? options.fallbackOrigin).origin;
    this.store = options.store;
    this.fetchImpl = options.fetchImpl ?? defaultCloudFetch;
    this.now = options.now ?? Date.now;
    this.queryTimeoutMs = options.queryTimeoutMs ?? 1_200;
    this.healthTimeoutMs = options.healthTimeoutMs ?? 1_200;
    this.healthCheckPath = options.healthCheckPath ?? MOBILE_PUBLIC_PROVIDERS_PATH;
    this.cacheMaxAgeMs = options.cacheMaxAgeMs ?? 7 * 24 * 60 * 60_000;
    this.cooldownMs = options.cooldownMs ?? 60_000;
    this.candidates = [this.fallbackOrigin];
    this.active = this.fallbackOrigin;
  }

  get enabled() {
    return Boolean(this.config);
  }

  get activeOrigin() {
    return this.active;
  }

  get endpoints() {
    return [...this.candidates];
  }

  get currentSource() {
    return this.source;
  }

  initialize() {
    this.initialized ??= this.initializeInternal();
    return this.initialized;
  }

  async refresh() {
    if (!this.config) return;
    if (!this.initialized) return this.initialize();
    await this.refreshAndSelect();
  }

  isTrustedOrigin(origin: unknown) {
    if (typeof origin !== 'string' || !origin) return false;
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      return false;
    }
    const normalized = parsed.origin;
    if (normalized === this.fallbackOrigin || this.candidates.includes(normalized)) return true;
    if (parsed.protocol !== 'https:') return false;
    return Boolean(this.config?.allowedHostSuffixes.some((suffix) => hostMatchesSuffix(parsed.hostname, suffix)));
  }

  readonly request: CloudRequestFunction = async (input, init) => {
    const cached = await this.loadCacheOnce();
    if (cached) {
      // A valid cache is already an authoritative endpoint snapshot. Use it for
      // the first request and refresh TXT/health in the background; waiting here
      // made every cold bootstrap pay the full discovery window.
      const initialization = this.initialize();
      if (!this.usedCachedFastPath) {
        this.usedCachedFastPath = true;
        diagnosticLog.info('cloud.discovery.request.fast-path', { origin: this.active, source: this.source });
      }
      void initialization.catch((error) => {
        diagnosticLog.warn('cloud.discovery.background.failed', {
          origin: this.active,
          errorName: (error as { name?: unknown } | null)?.name,
          errorMessage: (error as { message?: unknown } | null)?.message,
        });
      });
    } else {
      await this.initialize();
    }
    const method = (init?.method ?? 'GET').toUpperCase();
    const target = new URL(input, this.active);
    const path = `${target.pathname}${target.search}`;
    const retryable = method === 'GET' || method === 'HEAD'
      || isReplayableRelaySessionMutation(method, target.pathname, init?.headers)
      || (method === 'POST' && target.pathname === MOBILE_REFRESH_RECOVERY_PATH);
    let attempt = await this.dispatchRequest(path, init, retryable, cached);
    if (cached && retryable && (attempt.kind === 'error' || attempt.response.status >= 500)) {
      diagnosticLog.warn('cloud.discovery.request.fallback', {
        origin: this.active,
        errorName: attempt.kind === 'error' ? (attempt.error as { name?: unknown } | null)?.name : undefined,
        status: attempt.kind === 'response' ? attempt.response.status : undefined,
      });
      await this.initialize().catch((error) => {
        diagnosticLog.warn('cloud.discovery.background.failed', {
          origin: this.active,
          errorName: (error as { name?: unknown } | null)?.name,
          errorMessage: (error as { message?: unknown } | null)?.message,
        });
      });
      attempt = await this.dispatchRequest(path, init, retryable, false);
    }
    if (attempt.kind === 'response') return attempt.response;
    throw attempt.error;
  };

  private loadCacheOnce() {
    this.cacheLoaded ??= this.loadCache().catch(() => false);
    return this.cacheLoaded;
  }

  private async dispatchRequest(path: string, init: RequestInit | undefined, retryable: boolean, firstOnly: boolean): Promise<CloudRequestAttempt> {
    const candidates = this.orderedCandidates();
    let lastResponse: CloudFetchResponse | undefined;
    let lastError: unknown;

    for (let index = 0; index < candidates.length; index += 1) {
      const origin = candidates[index];
      try {
        const response = await this.fetchImpl(`${origin}${path}`, init);
        if (response.status >= 500) {
          this.markFailure(origin);
          lastResponse = response;
          if (!firstOnly && retryable && index < candidates.length - 1) continue;
          return { kind: 'response', response };
        }
        this.markSuccess(origin);
        return { kind: 'response', response };
      } catch (error) {
        this.markFailure(origin);
        lastError = error;
        if (!firstOnly && retryable && index < candidates.length - 1) continue;
        return { kind: 'error', error };
      }
    }

    if (lastResponse) return { kind: 'response', response: lastResponse };
    return { kind: 'error', error: lastError ?? Object.assign(new Error('No cloud endpoint is available.'), { code: 'CLOUD_DISCOVERY_UNAVAILABLE' }) };
  }

  private async initializeInternal() {
    if (!this.config) return;
    await traceDiagnosticTask('cloud.discovery.initialize', {}, async (discoveryId) => {
      await traceDiagnosticTask('cloud.discovery.cache', { discoveryId }, () => this.loadCacheOnce());
      await this.refreshAndSelect(discoveryId);
    });
  }

  private async loadCache() {
    if (!this.config || !this.store) return false;
    const cache = await readCloudDiscoveryCache(this.store);
    if (!cache || cache.record !== this.config.record || this.now() - cache.fetchedAt > this.cacheMaxAgeMs) return false;
    try {
      const parsed = parseCloudDiscoveryRecord(cache.recordText, this.config);
      this.candidates = [...parsed.origins];
      this.recordText = cache.recordText;
      this.fetchedAt = cache.fetchedAt;
      this.source = 'cache';
      this.lastGood = cache.lastGoodOrigin && this.candidates.includes(cache.lastGoodOrigin) ? cache.lastGoodOrigin : undefined;
      this.active = this.lastGood ?? this.candidates[0] ?? this.fallbackOrigin;
      return true;
    } catch {
      // A stale or hand-edited cache is never allowed to replace the fallback.
      return false;
    }
  }

  private refreshAndSelect(initializationId?: string) {
    if (this.refreshing) return this.refreshing;
    this.refreshing = traceDiagnosticTask('cloud.discovery.refresh', { initializationId, source: this.source }, async (discoveryId) => {
      await this.refreshRecord(discoveryId);
      const context = { discoveryId, source: this.source, candidateCount: this.candidates.length };
      const healthyCount = await traceDiagnosticTask('cloud.discovery.health', context, () => this.selectHealthy());
      diagnosticLog.info('cloud.discovery.selected', { ...context, healthyCount, selectedIndex: this.candidates.indexOf(this.active) });
    }).finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  private async refreshRecord(discoveryId: string) {
    const config = this.config;
    if (!config) return;
    try {
      const { recordText, parsed } = await traceDiagnosticTask('cloud.discovery.dns', { discoveryId }, async () => {
        const recordText = await queryCloudDiscoveryTxt(config.record, {
          fetchImpl: this.fetchImpl,
          timeoutMs: this.queryTimeoutMs,
        });
        return { recordText, parsed: parseCloudDiscoveryRecord(recordText, config) };
      });
      this.recordText = recordText;
      this.fetchedAt = this.now();
      this.candidates = [...parsed.origins];
      this.lastGood = this.lastGood && this.candidates.includes(this.lastGood) ? this.lastGood : undefined;
      this.active = this.candidates.includes(this.active) ? this.active : this.lastGood ?? this.candidates[0] ?? this.fallbackOrigin;
      this.source = 'txt';
      await traceDiagnosticTask('cloud.discovery.cache.write', { discoveryId }, () => this.persistCache());
    } catch {
      // Cached values (or the fallback) stay active when DNS or validation fails.
    }
  }

  private async selectHealthy() {
    if (this.candidates.length < 2) {
      this.active = this.candidates[0] ?? this.fallbackOrigin;
      return;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.healthTimeoutMs);
    let selected: string | undefined;
    let healthyCount = 0;
    try {
      await Promise.all(this.candidates.map(async (origin) => {
        if (!await this.healthCheck(origin, controller.signal)) return;
        healthyCount += 1;
        if (selected) return;
        selected = origin;
        controller.abort();
      }));
    } finally {
      clearTimeout(timeout);
    }
    this.active = selected
      ?? (this.lastGood && this.candidates.includes(this.lastGood) ? this.lastGood : this.candidates[0] ?? this.fallbackOrigin);
    return healthyCount;
  }

  private async healthCheck(origin: string, signal: AbortSignal) {
    try {
      const response = await this.fetchImpl(`${origin}${this.healthCheckPath}`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        credentials: 'omit',
        redirect: 'error',
        signal,
      });
      return response.status < 500;
    } catch {
      return false;
    }
  }

  private orderedCandidates() {
    const now = this.now();
    const available = this.candidates.filter((origin) => (this.cooldowns.get(origin) ?? 0) <= now);
    const pool = available.length ? available : this.candidates;
    const first = pool.includes(this.active) ? this.active : pool[0];
    return first ? [first, ...pool.filter((origin) => origin !== first)] : [this.fallbackOrigin];
  }

  private markSuccess(origin: string) {
    this.cooldowns.delete(origin);
    const changed = this.active !== origin || this.lastGood !== origin;
    this.active = origin;
    this.lastGood = origin;
    if (changed) void this.persistCache();
  }

  private markFailure(origin: string) {
    this.cooldowns.set(origin, this.now() + this.cooldownMs);
    if (this.active !== origin) return;
    const next = this.candidates.find((candidate) => candidate !== origin && (this.cooldowns.get(candidate) ?? 0) <= this.now());
    if (next) this.active = next;
  }

  private async persistCache() {
    if (!this.config || !this.store || !this.recordText || !this.fetchedAt) return;
    try {
      await writeCloudDiscoveryCache(this.store, {
        record: this.config.record,
        recordText: this.recordText,
        origins: [...this.candidates],
        fetchedAt: this.fetchedAt,
        ...(this.lastGood ? { lastGoodOrigin: this.lastGood } : {}),
      });
    } catch {
      // Discovery still works in memory when file storage is unavailable.
    }
  }
}
