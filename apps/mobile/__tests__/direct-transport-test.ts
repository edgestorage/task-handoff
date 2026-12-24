import { z } from 'zod';
import { COMPACT_EVENT_ENVELOPE_VERSION } from '@task-handoff/protocol/events';

import { DirectControlPlaneTransport } from '../src/control-plane/direct-transport';
import { createDirectControlPlaneClient } from '../src/control-plane/client';
import type { MobileDirectControlPlaneProfile } from '../src/control-plane/profile';
import type { SecureValueStore } from '../src/platform/secure-storage';

const fingerprint = `sha256:${'b'.repeat(43)}`;
const profile: MobileDirectControlPlaneProfile = {
  version: 1,
  identity: { controlPlaneId: 'control_plane_test', publicKeyFingerprint: fingerprint, protocolVersion: '2026-08-05' },
  access: { kind: 'direct', origin: 'https://control.example.com', secureSessionKey: 'session.test' },
  capabilities: { authentication: 'required', aiSessions: true, nodes: true, instanceBoard: true, triggers: true },
  createdAt: '2026-08-05T00:00:00.000Z',
  updatedAt: '2026-08-05T00:00:00.000Z',
};

const target = {
  origin: profile.access.origin,
  identity: {
    version: 1 as const,
    kind: 'control-plane' as const,
    controlPlaneId: profile.identity.controlPlaneId,
    publicKey: { algorithm: 'Ed25519' as const, encoding: 'base64url' as const, value: 'a'.repeat(43), fingerprint },
    capabilities: profile.capabilities,
    protocolVersion: '2026-08-05',
    issuedAt: '2026-08-05T00:00:00.000Z',
    expiresAt: '2026-08-05T00:05:00.000Z',
  },
};

function secureStore(token = 'msess_test.secret'): SecureValueStore {
  return {
    available: async () => true,
    get: async () => token,
    set: async () => undefined,
    remove: async () => undefined,
  };
}

describe('DirectControlPlaneTransport', () => {
  test('reuses one transport for the same stored Control Plane identity', () => {
    const store = secureStore();
    const first = createDirectControlPlaneClient(profile, store);
    const second = createDirectControlPlaneClient({ ...profile }, store);

    expect(second.transport).toBe(first.transport);
  });

  test('keeps HTTP requests on the verified origin and owns the bearer header', async () => {
    const fetchImpl = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () => new Response(JSON.stringify({ data: { ok: true } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    const transport = new DirectControlPlaneTransport(profile, secureStore(), {
      fetchImpl: fetchImpl as typeof fetch,
      probeImpl: async () => target,
    });

    const response = await transport.request('/api/example', z.object({ data: z.object({ ok: z.literal(true) }) }));

    expect(response.data.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe('https://control.example.com/api/example');
    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer msess_test.secret');
    expect(init.credentials).toBe('omit');
    await expect(transport.request('https://evil.example/api', z.unknown())).rejects.toMatchObject({ code: 'DIRECT_ROUTE_INVALID' });
  });

  test('preserves structured Control Plane errors', async () => {
    const transport = new DirectControlPlaneTransport(profile, secureStore(), {
      fetchImpl: async () => new Response(JSON.stringify({ error: { code: 'CONTROL_PLANE_FORBIDDEN', message: 'No access.', retryable: false } }), { status: 403 }),
      probeImpl: async () => target,
    });

    await expect(transport.request('/api/projects', z.unknown())).rejects.toMatchObject({
      code: 'CONTROL_PLANE_FORBIDDEN',
      status: 403,
      retryable: false,
    });
  });

  test('downloads binary responses on the verified origin with the owned bearer header', async () => {
    const bytes = new Uint8Array([0, 1, 2, 3, 250, 255]);
    const fetchImpl = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () => new Response(bytes, {
      status: 200,
      headers: {
        'content-type': 'application/octet-stream',
        'content-disposition': "attachment; filename*=UTF-8''archive.bin",
      },
    }));
    const transport = new DirectControlPlaneTransport(profile, secureStore(), {
      fetchImpl: fetchImpl as typeof fetch,
      probeImpl: async () => target,
    });

    const response = await transport.requestBinary('/api/download');

    expect([...response.body]).toEqual([...bytes]);
    expect(response.filename).toBe('archive.bin');
    expect(response.contentType).toBe('application/octet-stream');
    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toBe('Bearer msess_test.secret');
    expect(headers.get('accept')).toContain('application/octet-stream');
  });

  test('uses the authenticated XHR path for upload progress', async () => {
    const requestHeaders = new Map<string, string>();
    const xhr = {
      abort: jest.fn(),
      onabort: undefined as (() => void) | undefined,
      onerror: undefined as (() => void) | undefined,
      onload: undefined as (() => void) | undefined,
      open: jest.fn(),
      responseText: '',
      setRequestHeader: jest.fn((name: string, value: string) => requestHeaders.set(name, value)),
      status: 0,
      upload: { onprogress: undefined as ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | undefined },
      withCredentials: true,
      send: jest.fn(function (this: any, body: XMLHttpRequestBodyInit | null) {
        expect(body).toBeInstanceOf(ArrayBuffer);
        this.upload.onprogress?.({ lengthComputable: true, loaded: 3, total: 4 });
        this.status = 201;
        this.responseText = JSON.stringify({ data: { ok: true } });
        this.onload?.();
      }),
    };
    const progress = jest.fn();
    const transport = new DirectControlPlaneTransport(profile, secureStore(), {
      probeImpl: async () => target,
      xhrFactory: () => xhr as unknown as XMLHttpRequest,
    });

    const response = await transport.request(
      '/api/upload',
      z.object({ data: z.object({ ok: z.literal(true) }) }),
      { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new ArrayBuffer(4) },
      progress,
    );

    expect(response.data.ok).toBe(true);
    expect(progress).toHaveBeenCalledWith(0.75);
    expect(requestHeaders.get('authorization')).toBe('Bearer msess_test.secret');
    expect(requestHeaders.get('content-type')).toBe('application/octet-stream');
  });

  test('explicit foreground revalidation does not reuse an earlier identity probe', async () => {
    const probeImpl = jest.fn().mockResolvedValue(target);
    const transport = new DirectControlPlaneTransport(profile, secureStore(), { probeImpl });
    await transport.revalidate();
    await transport.revalidate();
    expect(probeImpl).toHaveBeenCalledTimes(2);
  });

  test('publishes capabilities from the latest signed identity after revalidation', async () => {
    const transport = new DirectControlPlaneTransport(profile, secureStore(), {
      probeImpl: async () => ({
        ...target,
        identity: { ...target.identity, capabilities: { ...target.identity.capabilities, stories: true } },
      }),
    });

    expect(transport.currentCapabilities).toBeUndefined();
    await transport.revalidate();
    expect(transport.currentCapabilities?.stories).toBe(true);
  });

  test('blocks an existing profile when the Control Plane disables authentication', async () => {
    const fetchImpl = jest.fn();
    const transport = new DirectControlPlaneTransport(profile, secureStore(), {
      fetchImpl: fetchImpl as typeof fetch,
      probeImpl: async () => ({
        ...target,
        identity: {
          ...target.identity,
          capabilities: { ...target.identity.capabilities, authentication: 'disabled' },
        },
      }),
    });

    await expect(transport.request('/api/projects', z.unknown())).rejects.toMatchObject({ code: 'DIRECT_AUTH_REQUIRED' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('uses the same origin and bearer session for WSS events', async () => {
    const listeners = new Map<string, (event: { data?: unknown }) => void>();
    const socket = {
      readyState: 0,
      addEventListener: jest.fn((type: string, listener: (event: { data?: unknown }) => void) => listeners.set(type, listener)),
      close: jest.fn(),
      send: jest.fn(),
    };
    const factory = jest.fn((_url: string, _headers: Record<string, string>) => socket);
    const onEvent = jest.fn();
    const transport = new DirectControlPlaneTransport(profile, secureStore(), {
      probeImpl: async () => target,
      webSocketFactory: factory,
    });
    transport.connectEvents({ onOpen: jest.fn(), onEvent, onError: jest.fn(), onClose: jest.fn() });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(factory).toHaveBeenCalledWith('wss://control.example.com/api/events?aiSessionTransient=1&resourceMetricsScope=1', { authorization: 'Bearer msess_test.secret' });
    listeners.get('open')?.({});
    expect(socket.send).toHaveBeenCalledWith(expect.stringContaining('"type":"subscribe"'));
    expect(socket.send).toHaveBeenCalledWith(expect.stringContaining(`"eventEnvelopeVersion":"${COMPACT_EVENT_ENVELOPE_VERSION}"`));
    expect(socket.send).toHaveBeenCalledWith(expect.stringContaining('"node.state"'));
    listeners.get('message')?.({ data: JSON.stringify({ v: COMPACT_EVENT_ENVELOPE_VERSION, id: 'event-1', type: 'streams.hello', createdAt: '2026-08-26T00:00:00.000Z', payload: {} }) });
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'streams.hello' }));
  });

  test('ignores keepalive pongs instead of failing the event stream', async () => {
    const listeners = new Map<string, (event: { data?: unknown }) => void>();
    const socket = {
      readyState: 0,
      addEventListener: jest.fn((type: string, listener: (event: { data?: unknown }) => void) => listeners.set(type, listener)),
      close: jest.fn(),
      send: jest.fn(),
    };
    const onEvent = jest.fn();
    const onError = jest.fn();
    const transport = new DirectControlPlaneTransport(profile, secureStore(), {
      probeImpl: async () => target,
      webSocketFactory: jest.fn((_url: string, _headers: Record<string, string>) => socket),
    });
    transport.connectEvents({ onOpen: jest.fn(), onEvent, onError, onClose: jest.fn() });
    await new Promise((resolve) => setTimeout(resolve, 0));
    listeners.get('open')?.({});

    listeners.get('message')?.({ data: JSON.stringify({ v: 1, type: 'pong', sentAt: '2026-08-26T00:00:00.000Z', receivedAt: '2026-08-26T00:00:00.500Z' }) });
    expect(onEvent).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(socket.close).not.toHaveBeenCalled();
  });

  test('rejects compact event envelopes that omit required wire fields', async () => {
    const listeners = new Map<string, (event: { data?: unknown }) => void>();
    const socket = {
      readyState: 0,
      addEventListener: jest.fn((type: string, listener: (event: { data?: unknown }) => void) => listeners.set(type, listener)),
      close: jest.fn(),
      send: jest.fn(),
    };
    const onEvent = jest.fn();
    const onError = jest.fn();
    const transport = new DirectControlPlaneTransport(profile, secureStore(), {
      probeImpl: async () => target,
      webSocketFactory: () => socket,
    });
    transport.connectEvents({ onOpen: jest.fn(), onEvent, onError, onClose: jest.fn() });
    await new Promise((resolve) => setTimeout(resolve, 0));

    listeners.get('message')?.({
      data: JSON.stringify({
        v: COMPACT_EVENT_ENVELOPE_VERSION,
        id: 'event-invalid',
        type: 'instance.updated',
        createdAt: '2026-08-26T00:00:00.000Z',
      }),
    });

    expect(onEvent).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'DIRECT_EVENT_INVALID' }));
    expect(socket.close).toHaveBeenCalledWith(1002, 'Invalid event envelope');
  });

  test('multiplexes event subscribers over one authenticated WebSocket', async () => {
    const listeners = new Map<string, (event: { data?: unknown }) => void>();
    const socket = {
      readyState: 0,
      addEventListener: jest.fn((type: string, listener: (event: { data?: unknown }) => void) => listeners.set(type, listener)),
      close: jest.fn(),
      send: jest.fn(),
    };
    const factory = jest.fn(() => socket);
    const firstEvent = jest.fn();
    const secondEvent = jest.fn();
    const transport = new DirectControlPlaneTransport(profile, secureStore(), {
      probeImpl: async () => target,
      webSocketFactory: factory,
    });
    const request = { instanceId: 'instance-1', requestId: '1'.repeat(32) };
    const aiSessionTransient = { messageDeltas: { allInstances: false, instanceIds: [request.instanceId] }, timelineAllSessions: false, timelineSessions: [], messageSubscriptionRequests: [request] };
    const first = transport.connectEvents({ topics: ['ai.sessions'], aiSessionTransient, onOpen: jest.fn(), onEvent: firstEvent, onError: jest.fn(), onClose: jest.fn() });
    const second = transport.connectEvents({ topics: ['nodes'], onOpen: jest.fn(), onEvent: secondEvent, onError: jest.fn(), onClose: jest.fn() });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(factory).toHaveBeenCalledTimes(1);
    listeners.get('open')?.({});
    expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({ v: 1, type: 'subscribe', eventEnvelopeVersion: COMPACT_EVENT_ENVELOPE_VERSION, aiSessionHierarchy: { subagents: true, nextInputSuggestion: true, resourceMentions: true, instanceMentions: true, builtinProviders: ['openai'] }, topics: ['ai.sessions', 'nodes'], metricInstanceIds: [], aiSessionTransient }));
    const messagePosition = { streamId: 'generation-1', itemSequence: 5, offset: 9 };
    listeners.get('message')?.({ data: JSON.stringify({ v: COMPACT_EVENT_ENVELOPE_VERSION, id: 'event-2', type: 'ai-session.message-delta', createdAt: '2026-08-26T00:00:01.000Z', payload: {}, scope: { instanceId: request.instanceId }, messagePosition }) });
    expect(firstEvent).toHaveBeenCalledTimes(1);
    expect(firstEvent).toHaveBeenCalledWith(expect.objectContaining({ messagePosition }));
    expect(secondEvent).toHaveBeenCalledTimes(1);
    first.close();
    expect(socket.close).not.toHaveBeenCalled();
    expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({ v: 1, type: 'subscribe', eventEnvelopeVersion: COMPACT_EVENT_ENVELOPE_VERSION, aiSessionHierarchy: { subagents: true, nextInputSuggestion: true, resourceMentions: true, instanceMentions: true, builtinProviders: ['openai'] }, topics: ['nodes'], metricInstanceIds: [] }));
    second.close();
    expect(socket.close).toHaveBeenCalledTimes(1);
  });

  test('connects an App Session TTY through the authenticated instance proxy', async () => {
    const listeners = new Map<string, (event: { data?: unknown }) => void>();
    const socket = {
      readyState: 0,
      addEventListener: jest.fn((type: string, listener: (event: { data?: unknown }) => void) => listeners.set(type, listener)),
      close: jest.fn(),
      send: jest.fn(),
    };
    const factory = jest.fn((_url: string, _headers: Record<string, string>) => socket);
    const onOutput = jest.fn();
    const onSnapshot = jest.fn();
    const transport = new DirectControlPlaneTransport(profile, secureStore(), {
      probeImpl: async () => target,
      webSocketFactory: factory,
    });
    const connection = transport.connectAppSessionTty('instance/one', 'tty one', {
      onOpen: jest.fn(), onSnapshot, onOutput, onResize: jest.fn(), onExit: jest.fn(), onError: jest.fn(), onClose: jest.fn(),
    });
    connection.resize(92, 28);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(factory).toHaveBeenCalledWith(
      'wss://control.example.com/instances/instance%2Fone/api/apps/sessions/tty%20one/tty',
      { authorization: 'Bearer msess_test.secret' },
    );
    socket.readyState = 1;
    listeners.get('open')?.({});
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'resize', cols: 92, rows: 28 }));
    connection.sendInput('echo hello\r');
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'input', data: 'echo hello\r' }));
    listeners.get('message')?.({ data: JSON.stringify({ type: 'output', data: 'hello\r\n' }) });
    expect(onOutput).toHaveBeenCalledWith('hello\r\n');
    listeners.get('message')?.({ data: JSON.stringify({ type: 'snapshot', data: 'restored', pendingEscape: '\u001b[2', cols: 120, rows: 32 }) });
    expect(onSnapshot).toHaveBeenCalledWith('restored', '\u001b[2', 120, 32);
  });

  test('unwraps forwarded node-agent events before delivering them to consumers', async () => {
    const listeners = new Map<string, (event: { data?: unknown }) => void>();
    const socket = {
      readyState: 0,
      addEventListener: jest.fn((type: string, listener: (event: { data?: unknown }) => void) => listeners.set(type, listener)),
      close: jest.fn(),
      send: jest.fn(),
    };
    const onEvent = jest.fn();
    const onError = jest.fn();
    const transport = new DirectControlPlaneTransport(profile, secureStore(), {
      probeImpl: async () => target,
      webSocketFactory: () => socket,
    });
    transport.connectEvents({ onOpen: jest.fn(), onEvent, onError, onClose: jest.fn() });
    await new Promise((resolve) => setTimeout(resolve, 0));

    listeners.get('message')?.({
      data: JSON.stringify({
        type: 'node-agent.event.forwarded',
        scope: { nodeId: 'node-1' },
        event: {
          v: 1,
          id: 'event-forwarded',
          seq: 3,
          type: 'ai-session.message-delta',
          topic: 'ai.sessions',
          createdAt: '2026-08-26T00:00:02.000Z',
          payload: { sessionId: 'session-1', messageId: 'message-1', delta: 'Hello' },
          scope: { instanceId: 'instance-1' },
        },
      }),
    });

    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({
      v: 1,
      type: 'ai-session.message-delta',
      topic: 'ai.sessions',
      payload: { sessionId: 'session-1', messageId: 'message-1', delta: 'Hello' },
      scope: { nodeId: 'node-1', instanceId: 'instance-1' },
    }));
    expect(onError).not.toHaveBeenCalled();
    expect(socket.close).not.toHaveBeenCalled();
  });
});
