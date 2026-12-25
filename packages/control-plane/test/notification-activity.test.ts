import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { compactDecrypt } from "jose";
import { activitySubmissionInput, ActivitySubmissionSchema, type ActivitySubmission } from "@task-handoff/cloud-contracts";
import { AiSessionEventType } from "@task-handoff/protocol/ai-sessions";
import { ControlPlaneEventBus } from "../src/control-plane/events/bus.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { notificationDeviceInput } from "@task-handoff/protocol/node-notifications";
import { supportsControlPlaneLiveActivities } from "@task-handoff/protocol/control-plane-access";
import { ActivityDelivery, projectActivity } from "../src/control-plane/notifications/activities.ts";
import { ControlPlaneNotificationDevices } from "../src/control-plane/notifications/devices.ts";
import { ControlPlaneIdentityService } from "../src/control-plane/identity/service.ts";
import { createControlPlaneDatabase } from "../src/control-plane/persistence/database/index.ts";
import { controlPlaneStorePaths } from "../src/control-plane/persistence/paths.ts";

test("v0.0.81 stays local and manual selection matches both instance and session", () => {
  assert.equal(supportsControlPlaneLiveActivities({ notificationPush: true }), false);
  const sessions = [{ id: "same", status: "waiting", phase: "approval" }, { id: "other", status: "running" }];
  assert.deepEqual(projectActivity({ kind: "session", instanceId: "one", sessionId: "same" }, [
    { instanceId: "one", sessions }, { instanceId: "two", sessions },
  ]), { activeCount: 0, waitingCount: 1, approval: true });
});

test("iOS retries live activity tokens after transport failures and drops superseded reports", { skip: process.platform !== "darwin" }, (context) => {
  const root = mkdtempSync(join(tmpdir(), "activity-tokens-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const mobile = fileURLToPath(new URL("../../../apps/mobile/", import.meta.url));
  const binary = join(root, "token-check");
  execFileSync("xcrun", ["swiftc", join(mobile, "modules/task-handoff-notifications/ios/ActivityTokenQueue.swift"),
    join(mobile, "scripts/check-activity-token-queue.swift"), "-o", binary]);
  execFileSync(binary);
});

test("signed previews coalesce deltas but complete and advance unread sessions immediately", async (context) => {
  const now = Date.now();
  context.mock.timers.enable({ apis: ["Date"], now });
  const root = mkdtempSync(join(tmpdir(), "cp-preview-"));
  const paths = controlPlaneStorePaths(root);
  const identity = new ControlPlaneIdentityService(paths.identitySigningPath, () => "cp_preview");
  identity.init();
  const signer = identity.notificationSigner();
  const database = await createControlPlaneDatabase(paths);
  const device = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const installationId = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x!;
  const origin = "https://gateway.example.test";
  const grant = { installationId, senderPublicKey: signer.publicKey, grantRevision: 1, expiresAt: new Date(now + 60_000).toISOString() };
  const previews: string[] = [];
  const calls: ActivitySubmission[] = [];
  const events = new ControlPlaneEventBus();
  const sessions = [
    { id: "older", title: "private-old", status: "idle", updatedAt: new Date(now - 1).toISOString(), unread: true, lastMessage: "private-older" },
    { id: "latest", title: "private-new", status: "running", updatedAt: new Date(now).toISOString(), unread: false, lastMessage: "" },
  ];
  const instances = [{ id: "one", nodeId: "node", online: true }, { id: "hidden", nodeId: "other", online: true }, { id: "offline", nodeId: "node", online: false }];
  let text = "private-initial";
  let reads = 0;
  const delivery = new ActivityDelivery({ database, origin, signer, allows: async (_row, source) => source?.instanceId !== "hidden",
    fetchImpl: async (_url, init) => {
      const raw = String(init?.body);
      assert.doesNotMatch(raw, /private-|hidden/);
      const input = ActivitySubmissionSchema.parse(JSON.parse(raw));
      const publicKey = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: signer.publicKey }, format: "jwk" });
      assert.ok(verify(null, Buffer.from(activitySubmissionInput(input)), publicKey, Buffer.from(input.signature, "base64url")));
      calls.push(input);
      if (input.state.preview) {
        const { plaintext } = await compactDecrypt(input.state.preview, device.privateKey);
        previews.push(JSON.parse(Buffer.from(plaintext).toString()).message);
      }
      return Response.json({});
    } }, {
    cachedControlledInstanceAccess: () => instances,
    listAiSessions: async () => ({ instances: instances.map(({ id }) => ({ instanceId: id, aiSessions: { sessions } })) }) as never,
    getAiSessionActiveMessage: async (instanceId, sessionId) => {
      assert.deepEqual([instanceId, sessionId], ["one", "latest"]);
      reads++;
      return { message: { turnId: "turn", itemId: "item", text, position: { streamId: "stream", itemSequence: 1, offset: 1 } } };
    },
  }, assert.fail, events);
  context.after(async () => { await delivery.close(); await database.close(); rmSync(root, { recursive: true, force: true }); });
  await database.notificationPush.saveActivity({ revision: 1, principal: "owner", authorityId: "local", installationId, origin,
    grantJson: JSON.stringify(grant), targetJson: JSON.stringify({ kind: "summary", previewKey: device.publicKey.export({ format: "jwk" }) }) });
  await delivery.refresh();
  assert.deepEqual(previews, [text]);
  assert.equal(calls[0]?.state.activeCount, 1);
  assert.deepEqual(events.aiSessionTransientDemand().messageDeltas.instanceIds, ["one"]);
  const delta = (instanceId: string) => delivery.messages.changed({ type: AiSessionEventType.MessageDelta, payload: {
    instanceId, sessionId: "latest", turnId: "turn", itemId: "item", generatedAt: new Date().toISOString(), delta: "not the snapshot",
  } } as never);
  assert.equal(delta("hidden"), false);
  assert.equal(delta("one"), true);
  text = "private-latest";
  context.mock.timers.tick(9999);
  assert.equal(delta("one"), false);
  await delivery.refresh();
  assert.equal(reads, 1);
  context.mock.timers.tick(1);
  await delivery.refresh();
  assert.deepEqual(previews, ["private-initial", text]);
  Object.assign(sessions[1], { status: "idle", unread: true, lastMessage: "private-final 部署完成" });
  await delivery.refresh();
  assert.deepEqual(events.aiSessionTransientDemand().messageDeltas.instanceIds, []);
  assert.equal(calls.at(-1)?.state.unreadCount, 2);
  assert.equal(previews.at(-1), "private-final 部署完成");
  if (process.platform === "darwin") {
    const mobile = fileURLToPath(new URL("../../../apps/mobile/", import.meta.url));
    const binary = join(root, "preview-check");
    execFileSync("xcrun", ["swiftc", ...["NotificationEnvelope", "ActivityPreview"].map((name) =>
      join(mobile, `modules/task-handoff-notifications/ios/${name}.swift`)), join(mobile, "scripts/check-activity-preview.swift"), "-o", binary]);
    const input = calls.at(-1)!;
    const props = { ...input.state, previewProof: input.signature, revision: input.revision, generation: "remote", title: "TaskHandoff" };
    const open = (value: typeof props, grantRevision = 1, key = device.privateKey) => execFileSync(binary, [], { encoding: "utf8", input: JSON.stringify({
      grant: { ...grant, origin, grantRevision }, props: JSON.stringify(value), secret: key.export({ format: "jwk" }).d,
    }) }).trim();
    assert.equal(open(props), "private-new\nprivate-final 部署完成");
    const running = calls.at(-2)!;
    assert.equal(open({ ...running.state, generation: "remote", title: "TaskHandoff", revision: running.revision,
      previewProof: running.signature }), "private-new\nprivate-latest");
    assert.equal(open({ ...props, unreadCount: 3 }), "signature");
    assert.equal(open(props, 2), "signature");
    assert.equal(open(props, 1, generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey), "decryption");
  }
  sessions[1].unread = false;
  await delivery.refresh();
  assert.equal(previews.at(-1), "private-older");
  sessions[0].unread = false;
  await delivery.refresh();
  assert.deepEqual(calls.at(-1)?.state, { activeCount: 0, waitingCount: 0, approval: false });
});

test("signed activity grant follows permitted instances, deduplicates projections and revokes on access loss", async (context) => {
  const root = mkdtempSync(join(tmpdir(), "cp-activity-"));
  const paths = controlPlaneStorePaths(root);
  const database = await createControlPlaneDatabase(paths);
  const identity = new ControlPlaneIdentityService(paths.identitySigningPath, () => "cp_one");
  identity.init();
  const signer = identity.notificationSigner();
  const calls: Array<{ url: string; body: any }> = [];
  let authorized = true;
  const instances = [{ id: "private-one", nodeId: "private-node", online: true }, { id: "hidden", nodeId: "other-node", online: true }, { id: "offline", nodeId: "other", online: false }];
  const options = { database, signer, origin: "https://gateway.example.test",
    allows: async (_owner: unknown, source?: { instanceId: string }) => authorized && source?.instanceId !== "hidden",
    fetchImpl: (async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return Response.json({ data: { status: "accepted" } });
    }) as typeof fetch };
  const devices = new ControlPlaneNotificationDevices(options);
  const delivery = new ActivityDelivery(options, {
    cachedControlledInstanceAccess: () => instances,
    listAiSessions: async () => ({ instances: instances.map(({ id }) => ({ instanceId: id, aiSessions: {
      sessions: [{ id: "private-session", status: "running", title: "private-title" }],
    } })) }) as never,
  }, assert.fail);
  devices.activities = delivery;
  context.after(async () => { await delivery.close(); await database.close(); rmSync(root, { recursive: true, force: true }); });
  const phone = generateKeyPairSync("ed25519");
  const installationId = phone.publicKey.export({ format: "jwk" }).x!;
  const authority = { principal: "user", authorityId: "session" };
  const offer = await devices.handle(authority, { action: "activity-prepare", installationId, target: { kind: "summary" } });
  assert.equal(offer.status, "activity-pending");
  const proof = { action: "activity-activate" as const, installationId, grantRevision: offer.grant.grantRevision, sequence: 1 };
  const signature = sign(null, Buffer.from(notificationDeviceInput(signer.publicKey, proof)), phone.privateKey).toString("base64url");
  await assert.rejects(devices.handle({ ...authority, principal: "other" }, { ...proof, signature }));
  await devices.handle(authority, { ...proof, signature });
  await delivery.refresh();
  await delivery.refresh();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.state.activeCount, 1);
  instances.push({ id: "new", nodeId: "new-node", online: true });
  await delivery.refresh();
  assert.equal(calls[1].body.state.activeCount, 2);
  assert.ok(calls[1].body.revision > calls[0].body.revision);
  assert.doesNotMatch(JSON.stringify(calls), /private-|hidden|new-node/);
  instances.splice(0, instances.length, { id: "offline", nodeId: "other", online: false });
  await delivery.refresh();
  assert.equal(calls[2].body.state.activeCount, 0);
  authorized = false;
  await delivery.refresh();
  assert.match(calls[3].url, /activity\/revoke$/);
  assert.deepEqual(await database.notificationPush.activities(), []);
});
