import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createAuthoritativeQueryRecovery } from "../src/apps/control-plane/authoritativeQueryRecovery.ts";

const source = fs.readFileSync(new URL("../src/apps/control-plane/useControlPlaneEvents.ts", import.meta.url), "utf8");
const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");
const queries = fs.readFileSync(new URL("../src/api/queries.ts", import.meta.url), "utf8");

test("Control Plane events reset reconnect backoff only after the authoritative hello", () => {
  const openHandler = source.match(/current\.addEventListener\("open",[\s\S]*?\n    \}\);/)?.[0] || "";
  const helloHandler = source.match(/if \(message\.type === SessionStreamsHelloEventType\)[\s\S]*?\n        return;/)?.[0] || "";
  assert.doesNotMatch(openHandler, /reconnectBackoff\.reset\(\)/);
  assert.match(helloHandler, /const hello = parsed\.data;[\s\S]*reconnectBackoff\.reset\(\)/);
  assert.match(helloHandler, /onAuthoritativeState\?\.\(true\)/);
  assert.match(source, /current\.addEventListener\("close",[\s\S]*onAuthoritativeState\?\.\(false\)/);
});

test("authoritative query recovery retries independently until the snapshot succeeds", async () => {
  const scheduled = [];
  const failures = [];
  let attempts = 0;
  const recovery = createAuthoritativeQueryRecovery(async () => {
    attempts += 1;
    if (attempts < 3) throw new Error(`failure ${attempts}`);
  }, {
    random: () => 0.5,
    setTimeoutFn(callback, delay) {
      scheduled.push({ callback, delay });
      return scheduled.length;
    },
    clearTimeoutFn() {},
    onFailure: (failure) => failures.push(failure),
  });

  await recovery.start();
  assert.equal(attempts, 1);
  const retryOne = scheduled.shift();
  assert.equal(retryOne.delay, 0);
  retryOne.callback();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(attempts, 2);
  const retryTwo = scheduled.shift();
  assert.equal(retryTwo.delay, 250);
  retryTwo.callback();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(attempts, 3);
  assert.equal(scheduled.length, 0);
  assert.deepEqual(failures.map(({ attempt, delay }) => ({ attempt, delay })), [
    { attempt: 1, delay: 0 },
    { attempt: 2, delay: 250 },
  ]);
});

test("authoritative query recovery cancels a pending retry when its socket generation stops", async () => {
  let attempts = 0;
  let scheduledCallback;
  const cleared = [];
  const recovery = createAuthoritativeQueryRecovery(async () => {
    attempts += 1;
    throw new Error("unavailable");
  }, {
    setTimeoutFn(callback) {
      scheduledCallback = callback;
      return 0;
    },
    clearTimeoutFn(timer) {
      cleared.push(timer);
    },
  });

  await recovery.start();
  recovery.stop();
  scheduledCallback();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(attempts, 1);
  assert.deepEqual(cleared, [0]);
});

test("event connection recovers Node, Instance, and Story snapshots for each socket generation", () => {
  assert.match(source, /\["nodes", \["nodeState", "nodeEnrollment"\]\]/);
  assert.match(source, /\["nodeTrust", \["nodeTrust"\]\]/);
  assert.match(source, /\["cloudNodeRelay", \["cloudNodeRelay"\]\]/);
  assert.match(source, /\["instances", \["instances"\]\]/);
  assert.match(source, /\["stories", \["stories"\]\]/);
  assert.match(source, /current\.addEventListener\("open",[\s\S]*for \(const recovery of authoritativeRecoveries\) void recovery\.start\(\)/);
  assert.match(source, /current\.addEventListener\("close",[\s\S]*stopAuthoritativeRecovery\(\)/);
  assert.match(source, /invalidateQueries\([\s\S]*throwOnError: true/);
});

test("node control-plane trust is event-driven without an interval poll", () => {
  const options = queries.match(/export function nodeControlPlaneTrustQueryOptions[\s\S]*?\n\}/)?.[0] || "";
  assert.match(source, /event\.type === "node\.control-plane-trust\.changed"[\s\S]*queueDomainInvalidation\("cloudNodeRelay"\)/);
  assert.doesNotMatch(options, /refetchInterval/);
});

test("cloud account node state is event-driven and never interval-polled", () => {
  const accountNodes = queries.match(/export function useCloudAccountNodesQuery[\s\S]*?\n\}/)?.[0] || "";
  const relay = queries.match(/export function useCloudNodeRelayQuery[\s\S]*?\n\}/)?.[0] || "";
  assert.match(source, /event\.type === "cloud-node-relay\.changed"[\s\S]*CloudNodeRelayChangedEventSchema[\s\S]*queueDomainInvalidation\("cloudNodeRelay"\)/);
  assert.match(source, /queueDomainInvalidation\("cloudNodeRelay"\)/);
  assert.doesNotMatch(accountNodes, /refetchInterval/);
  assert.doesNotMatch(relay, /refetchInterval/);
  assert.doesNotMatch(workbench, /useCloudAccountNodesQuery\(\{[\s\S]*?refetchIntervalMs/);
});

test("Control Plane events declare list delta demand separately from detail timeline demand", () => {
  assert.match(source, /const messageDeltaDemand = aiSessionMessageDeltaDemand\.value/);
  assert.match(source, /messageDeltas: instanceId[\s\S]*scopedMessageDeltaDemanded \? \[instanceId\] : \[\]/);
  assert.match(source, /timelineSessions: aiSessionTimelineDemand\.value\.filter/);
  assert.match(source, /watch\(\[aiSessionMessageDeltaDemand, aiSessionTimelineDemand\]/);
  assert.match(source, /watch\(\(\) => JSON\.stringify\(toValue\(input\.resourceMetricInstanceIds \|\| \[\]\)\)[\s\S]*?sendSubscription\(socket\);/);
  assert.doesNotMatch(source, /replaySince/);
  assert.doesNotMatch(source, /replaySince[\s\S]{0,320}invalidateQueries/);
  assert.doesNotMatch(source, /messageDeltas: \{ allInstances: true/);
});

test("new Control Plane clients advertise precise transient subscription support in the socket URL", () => {
  assert.match(source, /url\.searchParams\.set\("aiSessionTransient", "1"\)/);
  assert.match(source, /url\.searchParams\.set\("resourceMetricsScope", "1"\)/);
});

test("Control Plane events keep the existing socket active in both directions", () => {
  assert.match(source, /startKeepalive\(current\)/);
  assert.match(source, /setInterval\([\s\S]*type: "ping"[\s\S]*20_000/);
  assert.match(source, /EventKeepalivePongSchema\.safeParse\(message\)\.success/);
  assert.match(source, /current\.addEventListener\("close",[\s\S]*stopKeepalive\(\)/);
  assert.match(source, /onBeforeUnmount\([\s\S]*?disconnect\(\);/);
  assert.match(source, /function disconnect\(\)[\s\S]*?stopKeepalive\(\)/);
});

test("fleet diagnostics are consumed locally while semantic content changes recover authoritative queries", () => {
  const handler = source.match(/if \(event\.type === "node\.fleet\.updated"\)[\s\S]*?\n    \}/)?.[0] || "";
  assert.match(handler, /applyNodeFleetState\(queryClient, state\.data\)/);
  assert.match(handler, /return state\.data\.contentChanged === false/);
});

test("current node connection events converge one cached node and legacy payloads retain query recovery", () => {
  const handler = source.match(/if \(event\.type === "node\.connection\.updated"[\s\S]*?\n    \}/)?.[0] || "";
  assert.match(handler, /NodeStateProjectionEventSchema/);
  assert.match(handler, /applyNodeStateProjection\(queryClient, state\.data\)/);
  assert.match(handler, /state\.success \?/);
});

test("AI and App Session operation receipts do not invalidate the instance board", () => {
  assert.match(source, /event\.type\?\.startsWith\("instance\.ai-session\."\)/);
  assert.match(source, /event\.type\?\.startsWith\("instance\.app-session\."\)/);
});

test("trigger deployment events update the instance trigger projection and recover v0.0.23 events", () => {
  assert.match(source, /event\.type === "trigger\.deployment\.bound"[\s\S]*ControlPlaneAiSessionTriggerBoundEventSchema/);
  assert.match(source, /upsertInstanceTriggerBinding\(queryClient, bound\.data\.instanceId/);
  assert.match(source, /Compatibility for v0\.0\.23[\s\S]*recoverInstanceTriggers/);
  assert.match(source, /event\.type === "trigger\.deployment\.unbound"[\s\S]*removeInstanceTriggerBinding/);
});

test("trigger recovery timestamps snapshots before starting the request", () => {
  assert.match(source, /const observedAt = new Date\(\)\.toISOString\(\);\s*try \{\s*const snapshot = await getControlledInstanceTriggers\(instanceId\);\s*triggerRevisions\.baseline\(instanceId, snapshot\.revision\);\s*replaceInstanceTriggerSnapshot\(queryClient, instanceId, snapshot, observedAt\)/);
});

test("trigger stream events stay scoped to template and session trigger caches", () => {
  const templateHandler = source.match(/if \(event\.type === "trigger\.template\.changed"\)[\s\S]*?\n    \}/)?.[0] || "";
  assert.match(templateHandler, /queueInvalidation\(\["control-plane-trigger-templates"\]\)/);
  assert.match(templateHandler, /queueInvalidation\(\["control-plane-triggers"\]\)/);
  assert.doesNotMatch(templateHandler, /recoverInstanceTriggers/);
  assert.match(source, /event\.type === "trigger\.session\.changed" \|\| event\.type === "trigger\.run\.changed" \|\| event\.type === "trigger\.script-runtime\.changed"/);
  assert.match(source, /parseSessionTriggerRuntimeEvent\(event\.payload\)/);
  assert.match(source, /sessionTriggerState\.applyRuntimeEvent\(runtimeEvent, sharedControlPlaneClient\)/);
  assert.match(source, /if \(runtimeEvent\.kind === "run"\) return true;/);
  assert.match(source, /if \(runtimeEvent\.kind === "script-runtime"\) return true;/);
  assert.match(source, /applyInstanceSessionTriggerChange\(queryClient/);
});

test("instance process incarnation changes recover watched session triggers", () => {
  assert.match(source, /const incarnationChanged = observeInstanceProcessIncarnation\(lifecycle\.data\.instanceId, lifecycle\.data\.processIncarnationId\)/);
  assert.match(source, /if \(incarnationChanged\) \{\s*void sessionTriggerState\.recoverInstance\(lifecycle\.data\.instanceId, sharedControlPlaneClient\);\s*\}/);
});

test("legacy trigger recovery never proxies an instance that cannot accept traffic", () => {
  const recovery = source.match(/async function recoverInstanceTriggers\(instanceId: string\)[\s\S]*?\n  \}/)?.[0] || "";
  assert.match(recovery, /const instance = cachedInstance\(instanceId\)/);
  assert.match(recovery, /if \(instance && !isInstanceAppReady\(instance\)\) return/);
  assert.doesNotMatch(recovery, /new Date\(\)\.toISOString\(\);\s*if/);
});

test("the session stream starts only after both initial authoritative snapshots settle", () => {
  assert.match(workbench, /const sessionEventsEnabled = computed\(\(\) => sessionQueriesEnabled\.value[\s\S]*!controlPlaneAiSessions\.isPending\.value[\s\S]*!controlPlaneAppSessions\.isPending\.value[\s\S]*&& scopeSnapshotReady\.value\)/);
  assert.match(workbench, /watch\(\[sessionQueriesEnabled, sessionQueryInstanceId\][\s\S]*?scopeSnapshotReady\.value = false;[\s\S]*?recoverScopeSnapshot\(scope, generation\)/);
  assert.match(workbench, /useControlPlaneEvents\(\{[\s\S]*enabled: sessionEventsEnabled/);
});

test("scope changes replace the socket generation and reconnect in the new scope", () => {
  assert.match(source, /let socketGeneration = 0;/);
  assert.match(source, /const generation = \+\+socketGeneration;/);
  assert.match(source, /if \(socket !== current \|\| generation !== socketGeneration\) return;/);
  assert.match(source, /function disconnect\(\) \{[\s\S]*?socketGeneration \+= 1;[\s\S]*?clearMessageSubscriptions\(\);[\s\S]*?stopAuthoritativeRecovery\(\);[\s\S]*?stopKeepalive\(\);[\s\S]*?if \(reconnectTimer\) \{[\s\S]*?clearTimeout\(reconnectTimer\);[\s\S]*?current\?\.close\(\);/);
  assert.match(source, /watch\(\(\) => toValue\(input\.instanceId \|\| ""\), \(\) => \{[\s\S]*?disconnect\(\);[\s\S]*?connect\(\);[\s\S]*?\}\);/);
});

test("connecting fallback recovers each target instance without refetching the global board", () => {
  assert.match(workbench, /fetchInstanceBoardPayload\(undefined, instanceId\)/);
  assert.match(workbench, /applyInstanceBoardTargetSnapshot/);
  assert.doesNotMatch(workbench, /connectingRefreshTimer[\s\S]{0,500}refetchQueries/);
});
