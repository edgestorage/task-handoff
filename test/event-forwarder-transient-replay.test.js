const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const test = require('node:test');
const WebSocket = require('ws');
const { withAttachmentApp } = require('./fixtures/attachment-route-parity.js');

const eventsModule = require('../packages/controlled-instance/src/web/events.ts');
const OriginalWebEventBus = eventsModule.WebEventBus;
let capturedBus;
eventsModule.WebEventBus = class CapturingWebEventBus extends OriginalWebEventBus {
  constructor(...args) {
    super(...args);
    capturedBus = this;
  }
};
const coalescerModule = require('../packages/controlled-instance/src/web/ai-session-message-delta-coalescer.ts');
const OriginalCoalescer = coalescerModule.AiSessionMessageDeltaCoalescer;
let capturedMessages;
coalescerModule.AiSessionMessageDeltaCoalescer = class CapturingMessageCoalescer extends OriginalCoalescer {
  constructor(options) {
    super(options);
    if (options.messageStreamId) capturedMessages = this;
  }
};
const { createAiSessionRegistry } = require('../packages/ai-session-runtime/src/ai-session-registry.ts');

const { NodeAgentInstanceEventForwarder } = require('../packages/node-agent/src/events.ts');
const { ControlPlaneEventBus } = require('../packages/control-plane/src/control-plane/events/bus.ts');
const { ControlPlaneNodeAgentTunnelTransport } = require('../packages/control-plane/src/control-plane/nodes/tunnel.ts');
const { AiSessionMessageSubscriptionReadyEventType, COMPACT_EVENT_ENVELOPE_VERSION } = require('@task-handoff/protocol/events');

const INSTANCE_ID = 'inst_transient_replay';
const REPLAY_SINCE = '2026-11-20T00:00:00.000Z';

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitFor(predicate, label, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await sleep(20);
  }
  throw new Error(`timed out waiting for ${label}`);
}

class ForwarderOutput extends EventEmitter {
  constructor(nodeId, tunnel, frames) {
    super();
    this.OPEN = WebSocket.OPEN;
    this.readyState = WebSocket.OPEN;
    this.bufferedAmount = 0;
    this.nodeId = nodeId;
    this.tunnel = tunnel;
    this.frames = frames;
  }

  send(value) {
    const message = JSON.parse(String(value));
    this.frames.push(message);
    this.tunnel.handleMessage(this.nodeId, message);
  }

  close() {
    this.readyState = WebSocket.CLOSED;
    this.emit('close');
  }
}

function createForwarder(base) {
  return new NodeAgentInstanceEventForwarder(
    { listInstances: () => [{ id: INSTANCE_ID, ready: true, target: { api: base } }] },
    undefined,
    { safetyIntervalMs: 60_000 },
  );
}

function attachOutput(forwarder, nodeId, tunnel, options = { expectsTransientSubscription: true }) {
  const frames = [];
  const output = new ForwarderOutput(nodeId, tunnel, frames);
  forwarder.addOutput(output, options);
  if (options.expectsTransientSubscription) {
    assert.equal(forwarder.setOutputSubscription(output, {
      replaySince: REPLAY_SINCE,
      messageDeltas: { allInstances: true, instanceIds: [] },
      timelineAllSessions: false,
      timelineSessions: [],
    }), true);
  }
  forwarder.start();
  return { output, frames };
}

test('message subscription is acknowledged by the instance and only the requesting browser receives it', async () => {
  let registry;
  await withAttachmentApp(async app => {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const bus = new ControlPlaneEventBus();
    const tunnel = new ControlPlaneNodeAgentTunnelTransport(bus, {
      validateInstanceScope: (nodeId, instanceId) => nodeId === 'node_owner' && instanceId === INSTANCE_ID,
    });
    const forwarder = createForwarder(base);
    const output = new ForwarderOutput('node_owner', tunnel, []);
    const browser = new ForwarderOutput('browser', { handleMessage() {} }, []);
    const otherBrowser = new ForwarderOutput('other', { handleMessage() {} }, []);
    bus.connect(browser);
    bus.connect(otherBrowser);
    forwarder.addOutput(output, { expectsTransientSubscription: true });
    const stopDemand = bus.onAiSessionTransientDemand((demand) => {
      forwarder.setOutputSubscription(output, demand, COMPACT_EVENT_ENVELOPE_VERSION);
    });
    forwarder.start();
    const request = { instanceId: INSTANCE_ID, requestId: '1'.repeat(32) };
    const session = registry.start({ agent: 'codex', creationSource: 'ai-session', status: 'running' });
    const delta = { instanceId: INSTANCE_ID, sessionId: session.id, turnId: 'turn', itemId: 'item', generatedAt: new Date().toISOString() };
    try {
      capturedMessages.push({ ...delta, delta: 'prefix' });
      capturedMessages.flushAll();
      browser.emit('message', JSON.stringify({ type: 'subscribe', eventEnvelopeVersion: COMPACT_EVENT_ENVELOPE_VERSION, aiSessionTransient: {
        messageDeltas: { instanceIds: [INSTANCE_ID] }, messageSubscriptionRequests: [request],
      } }));
      const ready = await waitFor(() => browser.frames.find(frame => frame.type === AiSessionMessageSubscriptionReadyEventType), 'instance subscription confirmation');
      assert.deepEqual(ready.payload, request);
      assert.ok(!otherBrowser.frames.some(frame => frame.type === AiSessionMessageSubscriptionReadyEventType));
      assert.ok(!browser.frames.some(frame => frame.type === 'ai-session.message-delta'));
      const snapshot = await app.inject({ method: 'GET', url: `/api/ai-sessions/${session.id}/active-message` });
      assert.equal(snapshot.statusCode, 200);
      assert.equal(snapshot.headers['cache-control'], 'no-store');
      const message = snapshot.json().data.message;
      assert.equal(message.text, 'prefix');
      assert.equal(message.position.offset, 6);
      capturedMessages.push({ ...delta, delta: ' suffix' });
      capturedMessages.flushAll();
      const live = await waitFor(() => browser.frames.find(frame => frame.type === 'ai-session.message-delta'), 'positioned live message');
      assert.deepEqual(live.messagePosition, message.position);
      assert.equal(live.payload.delta, ' suffix');
      assert.equal(Object.hasOwn(live.payload, 'messagePosition'), false);
    } finally {
      stopDemand();
      browser.close();
      otherBrowser.close();
      output.close();
      forwarder.stop();
    }
  }, (root) => {
    process.env.TASK_HANDOFF_INSTANCE_ID = INSTANCE_ID;
    registry = createAiSessionRegistry({ dir: path.join(root, 'ai-sessions') });
    return { aiSessionRegistry: registry };
  });
});

test('thctl approval invalidation crosses the shared instance stream', async () => {
  await withAttachmentApp(async app => {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const bus = new ControlPlaneEventBus();
    const events = [];
    bus.on(event => events.push(event));
    const tunnel = new ControlPlaneNodeAgentTunnelTransport(bus, {
      validateInstanceScope: (nodeId, instanceId) => nodeId === 'node_owner' && instanceId === INSTANCE_ID,
    });
    const forwarder = createForwarder(base);
    const firstOutput = attachOutput(forwarder, 'node_owner', tunnel);
    try {
      await waitFor(() => firstOutput.frames.find(frame => frame.type === 'node-agent.streams.hello'), 'instance stream handshake');
      const type = 'thctl.instance-connections.changed';
      const notice = { type, instanceId: INSTANCE_ID, generation: 'generation_one', revision: 2 };
      capturedBus.publish(type, notice);
      const received = await waitFor(() => events.find(event => event.type === type && event.payload.generation === notice.generation), 'live thctl notice');
      assert.deepEqual(received.payload, notice);
      assert.deepEqual(received.scope, { instanceId: INSTANCE_ID, nodeId: 'node_owner' });
    } finally {
      firstOutput.output.close();
      forwarder.stop();
    }
  });
});

test('thctl approval invalidation reaches legacy and subscribed Control Plane outputs', async () => {
  await withAttachmentApp(async app => {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const legacyEvents = [];
    const subscribedEvents = [];
    const legacyBus = new ControlPlaneEventBus();
    const subscribedBus = new ControlPlaneEventBus();
    legacyBus.on(event => legacyEvents.push(event));
    subscribedBus.on(event => subscribedEvents.push(event));
    const legacyTunnel = new ControlPlaneNodeAgentTunnelTransport(legacyBus, {
      validateInstanceScope: (nodeId, instanceId) => nodeId === 'node_owner' && instanceId === INSTANCE_ID,
    });
    const subscribedTunnel = new ControlPlaneNodeAgentTunnelTransport(subscribedBus, {
      validateInstanceScope: (nodeId, instanceId) => nodeId === 'node_owner' && instanceId === INSTANCE_ID,
    });
    const forwarder = createForwarder(base);
    const legacy = attachOutput(forwarder, 'node_owner', legacyTunnel, {});
    const subscribed = attachOutput(forwarder, 'node_owner', subscribedTunnel);
    try {
      await Promise.all([
        waitFor(() => legacy.frames.find(frame => frame.type === 'node-agent.streams.hello'), 'legacy instance stream handshake'),
        waitFor(() => subscribed.frames.find(frame => frame.type === 'node-agent.streams.hello'), 'subscribed instance stream handshake'),
      ]);
      const type = 'thctl.instance-connections.changed';
      const notice = { type, instanceId: INSTANCE_ID, generation: 'generation_two', revision: 3 };
      capturedBus.publish(type, notice);
      const [legacyReceived, subscribedReceived] = await Promise.all([
        waitFor(() => legacyEvents.find(event => event.type === type && event.payload.generation === notice.generation), 'legacy thctl notice'),
        waitFor(() => subscribedEvents.find(event => event.type === type && event.payload.generation === notice.generation), 'subscribed thctl notice'),
      ]);
      assert.deepEqual(legacyReceived.payload, notice);
      assert.deepEqual(subscribedReceived.payload, notice);
      assert.deepEqual(legacyReceived.scope, { instanceId: INSTANCE_ID, nodeId: 'node_owner' });
      assert.deepEqual(subscribedReceived.scope, { instanceId: INSTANCE_ID, nodeId: 'node_owner' });
    } finally {
      legacy.output.close();
      subscribed.output.close();
      forwarder.stop();
    }
  });
});

test('browser access approval requests cross the shared instance stream', async () => {
  await withAttachmentApp(async app => {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const bus = new ControlPlaneEventBus();
    const events = [];
    bus.on(event => events.push(event));
    const tunnel = new ControlPlaneNodeAgentTunnelTransport(bus, {
      validateInstanceScope: (nodeId, instanceId) => nodeId === 'node_owner' && instanceId === INSTANCE_ID,
    });
    const forwarder = createForwarder(base);
    const output = attachOutput(forwarder, 'node_owner', tunnel);
    try {
      await waitFor(() => output.frames.find(frame => frame.type === 'node-agent.streams.hello'), 'instance stream handshake');
      const request = {
        requestRef: 'breq_browser_access',
        state: 'pending',
        revision: 0,
        requesterSessionRef: 'session_browser',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
      capturedBus.publish('browser.access.request.changed', {
        type: 'browser.access.request.changed',
        requestRef: request.requestRef,
        state: request.state,
        revision: request.revision,
      });
      const received = await waitFor(
        () => events.find(event => event.type === 'browser.access.request.changed' && event.payload.requestRef === request.requestRef),
        'browser access approval request',
      );
      assert.equal(received.topic, 'browser');
      assert.deepEqual(received.scope, { instanceId: INSTANCE_ID, nodeId: 'node_owner' });
      assert.equal(received.payload.state, 'pending');
    } finally {
      output.output.close();
      forwarder.stop();
    }
  });
});

test('U02.2 replayed transient delta crosses forwarder only for the owning node', async () => {
  await withAttachmentApp(async app => {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const base = `http://127.0.0.1:${app.server.address().port}`;
    assert.ok(capturedBus, 'controlled instance WebEventBus must be captured');

    const ownedEvents = [];
    const ownedBus = new ControlPlaneEventBus();
    ownedBus.on(event => ownedEvents.push(event));
    const ownedTunnel = new ControlPlaneNodeAgentTunnelTransport(ownedBus, {
      validateInstanceScope: async (nodeId, instanceId) => nodeId === 'node_owner' && instanceId === INSTANCE_ID,
    });
    const ownedForwarder = createForwarder(base);
    const owned = attachOutput(ownedForwarder, 'node_owner', ownedTunnel);
    capturedBus.publish('ai-session.message-delta', {
      instanceId: INSTANCE_ID,
      sessionId: 'session-replay',
      providerSessionId: 'provider-replay',
      turnId: 'turn-replay',
      itemId: 'item-replay',
      delta: 'replayed-text',
      generatedAt: '2026-11-20T00:00:02.000Z',
    });
    try {
      const replayed = await waitFor(
        () => ownedEvents.find(event => event.type === 'ai-session.message-delta' && event.replay === true),
        'replayed message delta at Control Plane',
      );
      assert.equal(replayed.payload.delta, 'replayed-text');
      assert.equal(replayed.scope.instanceId, INSTANCE_ID);
      assert.equal(replayed.scope.nodeId, 'node_owner');
    } finally {
      ownedForwarder.stop();
      owned.output.close();
    }

    const unownedEvents = [];
    const unownedBus = new ControlPlaneEventBus();
    unownedBus.on(event => unownedEvents.push(event));
    const unownedTunnel = new ControlPlaneNodeAgentTunnelTransport(unownedBus, {
      validateInstanceScope: async () => false,
    });
    const unownedForwarder = createForwarder(base);
    const unowned = attachOutput(unownedForwarder, 'node_unowned', unownedTunnel);
    capturedBus.publish('ai-session.message-delta', {
      instanceId: INSTANCE_ID,
      sessionId: 'session-replay',
      providerSessionId: 'provider-replay',
      turnId: 'turn-replay',
      itemId: 'item-replay',
      delta: 'dropped-text',
      generatedAt: '2026-11-20T00:00:03.000Z',
    });
    try {
      await waitFor(
        () => unowned.frames.some(frame => frame.type === 'node-agent.streams.hello'),
        'unowned forwarder producer hello',
      );
      await sleep(300);
      assert.deepEqual(unownedEvents, []);
    } finally {
      unownedForwarder.stop();
      unowned.output.close();
    }
  });
});
