import type { CloudFetch, CloudFetchResponse } from '../src/cloud-discovery/doh';
import { queryCloudDiscoveryTxt } from '../src/cloud-discovery/doh';
import { parseCloudDiscoveryRecord } from '../src/cloud-discovery/format';
import { CloudEndpointResolver } from '../src/cloud-discovery/resolver';
import { diagnosticLog } from '../src/observability/diagnostic-logs';
import type { ValueStore } from '../src/platform/secure-storage';

const config = {
  record: '_cloud.thandoff.com',
  fallbackOrigin: 'https://cloud.thandoff.com',
  allowedHostSuffixes: ['thandoff.com'],
};

function response(status: number, body?: unknown): CloudFetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
  };
}

function memoryStore(): ValueStore & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    available: async () => true,
    get: async (key) => values.get(key),
    set: async (key, value) => { values.set(key, value); },
    remove: async (key) => { values.delete(key); },
  };
}

function txtAnswer(value: string) {
  return { Answer: [{ type: 16, data: `"${value}"` }] };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => { resolve = next; });
  return { promise, resolve };
}

describe('cloud discovery', () => {
  test('parses the versioned plain-text endpoint list', () => {
    expect(parseCloudDiscoveryRecord('v1 cloud.thandoff.com cloud-backup.thandoff.com', config)).toEqual({
      version: 'v1',
      origins: ['https://cloud.thandoff.com', 'https://cloud-backup.thandoff.com'],
    });
    expect(parseCloudDiscoveryRecord('"v1 cloud.thandoff.com " "cloud-backup.thandoff.com"', config).origins).toEqual([
      'https://cloud.thandoff.com',
      'https://cloud-backup.thandoff.com',
    ]);
  });

  test('rejects unknown versions, embedded protocols, paths, ports and untrusted suffixes', () => {
    expect(() => parseCloudDiscoveryRecord('v2 cloud.thandoff.com', config)).toThrow(/Unsupported/);
    expect(() => parseCloudDiscoveryRecord('v1 https://cloud.thandoff.com', config)).toThrow(/Invalid/);
    expect(() => parseCloudDiscoveryRecord('v1 cloud.thandoff.com/api', config)).toThrow(/Invalid/);
    expect(() => parseCloudDiscoveryRecord('v1 cloud.thandoff.com:8443', config)).toThrow(/Invalid/);
    expect(() => parseCloudDiscoveryRecord('v1 192.0.2.10', { allowedHostSuffixes: ['0.2.10'] })).toThrow(/IP addresses/);
    expect(() => parseCloudDiscoveryRecord('v1 cloud.example.com', config)).toThrow(/Untrusted/);
  });

  test('falls back to the second DoH provider when the first lookup fails', async () => {
    const fetchImpl: CloudFetch = async (input) => {
      if (input.includes('dns.alidns.com')) return response(503);
      return response(200, txtAnswer('v1 cloud.thandoff.com backup.thandoff.com'));
    };

    await expect(queryCloudDiscoveryTxt(config.record, { fetchImpl, timeoutMs: 50 })).resolves.toBe('v1 cloud.thandoff.com backup.thandoff.com');
  });

  test('chooses the first healthy endpoint and fails over safe requests to the backup', async () => {
    const calls: string[] = [];
    const fetchImpl: CloudFetch = async (input, init) => {
      calls.push(`${init?.method ?? 'GET'} ${input}`);
      if (input.includes('dns.alidns.com')) return response(200, txtAnswer('v1 primary.thandoff.com backup.thandoff.com'));
      if (input.includes('/health')) return response(200);
      if (input.startsWith('https://primary.thandoff.com/api/read')) return response(503);
      if (input.startsWith('https://backup.thandoff.com/api/read')) return response(200, { ok: true });
      return response(404);
    };
    const resolver = new CloudEndpointResolver({
      config,
      fallbackOrigin: config.fallbackOrigin,
      store: memoryStore(),
      fetchImpl,
      healthCheckPath: '/health',
      queryTimeoutMs: 50,
      healthTimeoutMs: 50,
    });

    await resolver.initialize();
    expect(resolver.activeOrigin).toBe('https://primary.thandoff.com');

    const result = await resolver.request('https://primary.thandoff.com/api/read?value=1', { method: 'GET' });
    expect(result.status).toBe(200);
    expect(resolver.activeOrigin).toBe('https://backup.thandoff.com');
    expect(calls).toContain('GET https://primary.thandoff.com/api/read?value=1');
    expect(calls).toContain('GET https://backup.thandoff.com/api/read?value=1');
  });

  test('selects the first successful health response and aborts slower candidates', async () => {
    jest.useFakeTimers();
    let primaryAborted = false;
    const fetchImpl: CloudFetch = async (input, init) => {
      if (input.includes('dns.alidns.com')) return response(200, txtAnswer('v1 primary.thandoff.com backup.thandoff.com'));
      if (input.startsWith('https://primary.thandoff.com/health')) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            primaryAborted = true;
            reject(new Error('aborted'));
          }, { once: true });
        });
      }
      if (input.startsWith('https://backup.thandoff.com/health')) return response(200);
      return response(404);
    };
    const resolver = new CloudEndpointResolver({
      config,
      fallbackOrigin: config.fallbackOrigin,
      fetchImpl,
      healthCheckPath: '/health',
      queryTimeoutMs: 50,
      healthTimeoutMs: 2_000,
    });

    try {
      const initialization = resolver.initialize();
      await jest.advanceTimersByTimeAsync(0);
      await initialization;
      expect(resolver.activeOrigin).toBe('https://backup.thandoff.com');
      expect(primaryAborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  test('keeps probing after one candidate fails', async () => {
    jest.useFakeTimers();
    const fetchImpl: CloudFetch = async (input) => {
      if (input.includes('dns.alidns.com')) return response(200, txtAnswer('v1 primary.thandoff.com backup.thandoff.com'));
      if (input.startsWith('https://primary.thandoff.com/health')) return response(503);
      if (input.startsWith('https://backup.thandoff.com/health')) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return response(200);
      }
      return response(404);
    };
    const resolver = new CloudEndpointResolver({
      config,
      fallbackOrigin: config.fallbackOrigin,
      fetchImpl,
      healthCheckPath: '/health',
      queryTimeoutMs: 50,
      healthTimeoutMs: 2_000,
    });

    try {
      const initialization = resolver.initialize();
      await jest.advanceTimersByTimeAsync(25);
      await initialization;
      expect(resolver.activeOrigin).toBe('https://backup.thandoff.com');
    } finally {
      jest.useRealTimers();
    }
  });

  test('does not replay unsafe requests across endpoints', async () => {
    const calls: string[] = [];
    const fetchImpl: CloudFetch = async (input, init) => {
      calls.push(`${init?.method ?? 'GET'} ${input}`);
      if (input.includes('dns.alidns.com')) return response(200, txtAnswer('v1 primary.thandoff.com backup.thandoff.com'));
      if (input.includes('/health')) return response(200);
      if (input.startsWith('https://primary.thandoff.com/api/write')) return response(503);
      return response(200);
    };
    const resolver = new CloudEndpointResolver({
      config,
      fallbackOrigin: config.fallbackOrigin,
      fetchImpl,
      healthCheckPath: '/health',
      queryTimeoutMs: 50,
      healthTimeoutMs: 50,
    });

    await resolver.initialize();
    const result = await resolver.request('https://primary.thandoff.com/api/write', { method: 'POST', body: '{}' });
    expect(result.status).toBe(503);
    expect(calls).toContain('POST https://primary.thandoff.com/api/write');
    expect(calls).not.toContain('POST https://backup.thandoff.com/api/write');
    expect(resolver.activeOrigin).toBe('https://backup.thandoff.com');
  });

  test('fails over an idempotent Relay bootstrap with the same body and key', async () => {
    const calls: Array<{ url: string; body: unknown; key: unknown }> = [];
    const fetchImpl: CloudFetch = async (input, init) => {
      if (input.includes('dns.alidns.com')) return response(200, txtAnswer('v1 primary.thandoff.com backup.thandoff.com'));
      if (input.includes('/health')) return response(200);
      calls.push({ url: input, body: init?.body, key: header(init?.headers, 'idempotency-key') });
      if (input.startsWith('https://primary.thandoff.com/api/v1/relay-sessions/bootstrap')) return response(503);
      return response(200, { data: { ok: true } });
    };
    const resolver = new CloudEndpointResolver({
      config,
      fallbackOrigin: config.fallbackOrigin,
      fetchImpl,
      healthCheckPath: '/health',
      queryTimeoutMs: 50,
      healthTimeoutMs: 50,
    });
    await resolver.initialize();
    const init = { method: 'POST', headers: { 'Idempotency-Key': 'relay_bootstrap_123456' }, body: '{"controlPlaneId":"control_plane_a"}' };
    await expect(resolver.request('https://primary.thandoff.com/api/v1/relay-sessions/bootstrap', init)).resolves.toMatchObject({ status: 200 });
    expect(calls.map((call) => call.url)).toEqual([
      'https://primary.thandoff.com/api/v1/relay-sessions/bootstrap',
      'https://backup.thandoff.com/api/v1/relay-sessions/bootstrap',
    ]);
    expect(calls[0].body).toBe(calls[1].body);
    expect(calls[0].key).toBe('relay_bootstrap_123456');
    expect(calls[1].key).toBe('relay_bootstrap_123456');
  });

  test('fails over an idempotent Relay confirm after a connection reset', async () => {
    const calls: Array<{ url: string; key: unknown }> = [];
    const fetchImpl: CloudFetch = async (input, init) => {
      if (input.includes('dns.alidns.com')) return response(200, txtAnswer('v1 primary.thandoff.com backup.thandoff.com'));
      if (input.includes('/health')) return response(200);
      calls.push({ url: input, key: header(init?.headers, 'idempotency-key') });
      if (input.startsWith('https://primary.thandoff.com/')) throw new Error('connection reset');
      return response(200, { data: { ok: true } });
    };
    const resolver = new CloudEndpointResolver({
      config,
      fallbackOrigin: config.fallbackOrigin,
      fetchImpl,
      healthCheckPath: '/health',
      queryTimeoutMs: 50,
      healthTimeoutMs: 50,
    });
    await resolver.initialize();
    await expect(resolver.request('https://primary.thandoff.com/api/v1/relay-selections/relay_selection_a/confirm', {
      method: 'POST', headers: new Headers({ 'Idempotency-Key': 'relay_confirm_123456' }), body: '{}',
    })).resolves.toMatchObject({ status: 200 });
    expect(calls.map((call) => call.url)).toEqual([
      'https://primary.thandoff.com/api/v1/relay-selections/relay_selection_a/confirm',
      'https://backup.thandoff.com/api/v1/relay-selections/relay_selection_a/confirm',
    ]);
    expect(calls[1].key).toBe('relay_confirm_123456');
  });

  test('does not fail over an establishment POST without an idempotency key', async () => {
    const calls: string[] = [];
    const fetchImpl: CloudFetch = async (input, init) => {
      if (input.includes('dns.alidns.com')) return response(200, txtAnswer('v1 primary.thandoff.com backup.thandoff.com'));
      if (input.includes('/health')) return response(200);
      calls.push(`${init?.method ?? 'GET'} ${input}`);
      return response(503);
    };
    const resolver = new CloudEndpointResolver({ config, fallbackOrigin: config.fallbackOrigin, fetchImpl, healthCheckPath: '/health', queryTimeoutMs: 50, healthTimeoutMs: 50 });
    await resolver.initialize();
    const result = await resolver.request('https://primary.thandoff.com/api/v1/relay-sessions/bootstrap', { method: 'POST', body: '{}' });
    expect(result.status).toBe(503);
    expect(calls).toEqual(['POST https://primary.thandoff.com/api/v1/relay-sessions/bootstrap']);
  });

  test('uses a valid cached endpoint before background discovery completes', async () => {
    const store = memoryStore();
    store.values.set('cloud.discovery.v1', JSON.stringify({
      record: config.record,
      recordText: 'v1 primary.thandoff.com backup.thandoff.com',
      origins: ['https://primary.thandoff.com', 'https://backup.thandoff.com'],
      fetchedAt: Date.now(),
      lastGoodOrigin: 'https://primary.thandoff.com',
    }));
    const dnsGate = deferred<void>();
    const healthGate = deferred<void>();
    const calls: string[] = [];
    const fetchImpl: CloudFetch = async (input) => {
      if (input.includes('dns.alidns.com')) {
        await dnsGate.promise;
        return response(200, txtAnswer('v1 primary.thandoff.com backup.thandoff.com'));
      }
      if (input.includes('/health')) {
        await healthGate.promise;
        return response(200);
      }
      calls.push(input);
      return response(200, { ok: true });
    };
    const resolver = new CloudEndpointResolver({
      config,
      fallbackOrigin: config.fallbackOrigin,
      store,
      fetchImpl,
      healthCheckPath: '/health',
      queryTimeoutMs: 50,
      healthTimeoutMs: 50,
    });

    const info = jest.spyOn(diagnosticLog, 'info');
    try {
      await expect(resolver.request('https://primary.thandoff.com/api/read', { method: 'GET' })).resolves.toMatchObject({ status: 200 });
      expect(calls).toEqual(['https://primary.thandoff.com/api/read']);
      expect(info).toHaveBeenCalledWith('cloud.discovery.request.fast-path', {
        origin: 'https://primary.thandoff.com', source: 'cache',
      });
    } finally {
      dnsGate.resolve();
      healthGate.resolve();
      await resolver.initialize();
      info.mockRestore();
    }
  });

  test('waits for discovery before the first request without a valid cache', async () => {
    const dnsStarted = deferred<void>();
    const dnsGate = deferred<void>();
    const healthStarted = deferred<void>();
    const healthGate = deferred<void>();
    let apiCalls = 0;
    const fetchImpl: CloudFetch = async (input) => {
      if (input.includes('dns.alidns.com')) {
        dnsStarted.resolve();
        await dnsGate.promise;
        return response(200, txtAnswer('v1 primary.thandoff.com backup.thandoff.com'));
      }
      if (input.includes('/health')) {
        healthStarted.resolve();
        await healthGate.promise;
        return response(200);
      }
      apiCalls += 1;
      return response(200, { ok: true });
    };
    const resolver = new CloudEndpointResolver({
      config,
      fallbackOrigin: config.fallbackOrigin,
      fetchImpl,
      healthCheckPath: '/health',
      queryTimeoutMs: 50,
      healthTimeoutMs: 50,
    });

    const request = resolver.request('https://primary.thandoff.com/api/read', { method: 'GET' });
    await dnsStarted.promise;
    expect(apiCalls).toBe(0);
    dnsGate.resolve();
    await healthStarted.promise;
    expect(apiCalls).toBe(0);
    healthGate.resolve();
    await expect(request).resolves.toMatchObject({ status: 200 });
    expect(apiCalls).toBe(1);
  });

  test.each([
    {
      name: 'an idempotent bootstrap',
      path: '/api/v1/relay-sessions/bootstrap',
      init: { method: 'POST', headers: { 'Idempotency-Key': 'relay_bootstrap_123456' }, body: '{"controlPlaneId":"control_plane_a"}' },
    },
    {
      name: 'a refresh recovery',
      path: '/api/v1/auth/refresh-recovery',
      init: { method: 'POST', body: '{"rotationId":"rotation_a"}' },
    },
  ])('waits for background discovery before retrying $name from cache', async ({ path, init }) => {
    const store = memoryStore();
    store.values.set('cloud.discovery.v1', JSON.stringify({
      record: config.record,
      recordText: 'v1 primary.thandoff.com backup.thandoff.com',
      origins: ['https://primary.thandoff.com', 'https://backup.thandoff.com'],
      fetchedAt: Date.now(),
      lastGoodOrigin: 'https://primary.thandoff.com',
    }));
    const backupHealthStarted = deferred<void>();
    const healthGate = deferred<void>();
    const calls: Array<{ url: string; body: unknown; key: unknown }> = [];
    const fetchImpl: CloudFetch = async (input, requestInit) => {
      if (input.includes('dns.alidns.com')) return response(200, txtAnswer('v1 primary.thandoff.com backup.thandoff.com'));
      if (input.startsWith('https://primary.thandoff.com/health')) return response(503);
      if (input.startsWith('https://backup.thandoff.com/health')) {
        backupHealthStarted.resolve();
        await healthGate.promise;
        return response(200);
      }
      calls.push({ url: input, body: requestInit?.body, key: header(requestInit?.headers, 'idempotency-key') });
      if (input.startsWith('https://primary.thandoff.com/')) return response(503);
      return response(200, { data: { ok: true } });
    };
    const resolver = new CloudEndpointResolver({
      config,
      fallbackOrigin: config.fallbackOrigin,
      store,
      fetchImpl,
      healthCheckPath: '/health',
      queryTimeoutMs: 50,
      healthTimeoutMs: 50,
    });

    const request = resolver.request(`https://primary.thandoff.com${path}`, init);
    await backupHealthStarted.promise;
    await Promise.resolve();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`https://primary.thandoff.com${path}`);

    healthGate.resolve();
    await expect(request).resolves.toMatchObject({ status: 200 });
    expect(calls.map((call) => call.url)).toEqual([
      `https://primary.thandoff.com${path}`,
      `https://backup.thandoff.com${path}`,
    ]);
    expect(calls[1].body).toBe(calls[0].body);
    expect(calls[1].key).toBe(calls[0].key);
    await resolver.initialize();
  });

  test('does not replay a legacy refresh after a cached endpoint failure', async () => {
    const store = memoryStore();
    store.values.set('cloud.discovery.v1', JSON.stringify({
      record: config.record,
      recordText: 'v1 primary.thandoff.com backup.thandoff.com',
      origins: ['https://primary.thandoff.com', 'https://backup.thandoff.com'],
      fetchedAt: Date.now(),
      lastGoodOrigin: 'https://primary.thandoff.com',
    }));
    const calls: string[] = [];
    const fetchImpl: CloudFetch = async (input) => {
      if (input.includes('dns.alidns.com')) return response(200, txtAnswer('v1 primary.thandoff.com backup.thandoff.com'));
      if (input.includes('/health')) return response(200);
      calls.push(input);
      if (input.startsWith('https://primary.thandoff.com/')) throw new Error('connection reset');
      return response(200, { ok: true });
    };
    const resolver = new CloudEndpointResolver({
      config,
      fallbackOrigin: config.fallbackOrigin,
      store,
      fetchImpl,
      healthCheckPath: '/health',
      queryTimeoutMs: 50,
      healthTimeoutMs: 50,
    });

    await expect(resolver.request('https://primary.thandoff.com/api/v1/auth/refresh', { method: 'POST', body: '{}' })).rejects.toThrow('connection reset');
    expect(calls).toEqual(['https://primary.thandoff.com/api/v1/auth/refresh']);
    await resolver.initialize();
  });

  test('uses a valid cached endpoint list when TXT lookup fails', async () => {
    const store = memoryStore();
    store.values.set('cloud.discovery.v1', JSON.stringify({
      record: config.record,
      recordText: 'v1 primary.thandoff.com backup.thandoff.com',
      origins: ['https://primary.thandoff.com', 'https://backup.thandoff.com'],
      fetchedAt: Date.now(),
      lastGoodOrigin: 'https://backup.thandoff.com',
    }));
    const fetchImpl: CloudFetch = async (input) => {
      if (input.includes('dns.alidns.com') || input.includes('dns-query')) throw new Error('offline');
      if (input.includes('/health')) return response(200);
      return response(404);
    };
    const resolver = new CloudEndpointResolver({
      config,
      fallbackOrigin: config.fallbackOrigin,
      store,
      fetchImpl,
      healthCheckPath: '/health',
      queryTimeoutMs: 50,
      healthTimeoutMs: 50,
    });

    const info = jest.spyOn(diagnosticLog, 'info');
    const warn = jest.spyOn(diagnosticLog, 'warn');
    try {
      await Promise.all([resolver.initialize(), resolver.initialize()]);
      const starts = info.mock.calls.filter(([event]) => event === 'cloud.discovery.initialize.start');
      expect(starts).toHaveLength(1);
      const refresh = info.mock.calls.find(([event]) => event === 'cloud.discovery.refresh.start')?.[1];
      expect(refresh).toMatchObject({ initializationId: starts[0][1]?.spanId, source: 'cache' });
      expect(warn).toHaveBeenCalledWith('cloud.discovery.dns.end', {
        discoveryId: refresh?.spanId, spanId: expect.any(String), durationMs: expect.any(Number), outcome: 'failed',
      });
      expect(info).toHaveBeenCalledWith('cloud.discovery.selected', {
        discoveryId: refresh?.spanId, source: 'cache', candidateCount: 2, healthyCount: 2, selectedIndex: 0,
      });
    } finally {
      info.mockRestore();
      warn.mockRestore();
    }
    expect(resolver.currentSource).toBe('cache');
    expect(resolver.endpoints).toEqual(['https://primary.thandoff.com', 'https://backup.thandoff.com']);
    expect(resolver.activeOrigin).toBe('https://primary.thandoff.com');
  });

  test('keeps the cached last-good endpoint when every health check fails', async () => {
    const store = memoryStore();
    store.values.set('cloud.discovery.v1', JSON.stringify({
      record: config.record,
      recordText: 'v1 primary.thandoff.com backup.thandoff.com',
      origins: ['https://primary.thandoff.com', 'https://backup.thandoff.com'],
      fetchedAt: Date.now(),
      lastGoodOrigin: 'https://backup.thandoff.com',
    }));
    const fetchImpl: CloudFetch = async (input) => {
      if (input.includes('dns.alidns.com') || input.includes('dns-query')) throw new Error('offline');
      if (input.includes('/health')) return response(503);
      return response(404);
    };
    const resolver = new CloudEndpointResolver({
      config,
      fallbackOrigin: config.fallbackOrigin,
      store,
      fetchImpl,
      healthCheckPath: '/health',
      queryTimeoutMs: 50,
      healthTimeoutMs: 50,
    });

    await resolver.initialize();
    expect(resolver.activeOrigin).toBe('https://backup.thandoff.com');
  });
});

function header(headers: HeadersInit | undefined, name: string) {
  if (!headers) return undefined;
  const candidate = headers as { get?: (key: string) => string | null };
  if (typeof candidate.get === 'function') return candidate.get(name) ?? undefined;
  if (Array.isArray(headers)) return headers.find(([key]) => key.toLowerCase() === name)?.[1];
  return Object.entries(headers as Record<string, string>).find(([key]) => key.toLowerCase() === name)?.[1];
}
