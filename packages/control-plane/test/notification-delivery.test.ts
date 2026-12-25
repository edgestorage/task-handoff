import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { NotificationChangedEvent, notificationDeviceInput, type NodeNotificationPage } from "@task-handoff/protocol/node-notifications";
import { ControlPlaneEventBus } from "../src/control-plane/events/bus.ts";
import { ControlPlaneIdentityService } from "../src/control-plane/identity/service.ts";
import { NotificationDelivery } from "../src/control-plane/notifications/delivery.ts";
import { createControlPlaneDatabase } from "../src/control-plane/persistence/database/index.ts";
import { controlPlaneStorePaths } from "../src/control-plane/persistence/paths.ts";

test("one Control Plane grant follows live sources, isolates foreground acknowledgements and recovers missed revisions", async (context) => {
  const root = mkdtempSync(join(tmpdir(), "cp-push-"));
  const paths = controlPlaneStorePaths(root);
  const database = await createControlPlaneDatabase(paths);
  const identity = new ControlPlaneIdentityService(paths.identitySigningPath, () => "cp_one");
  identity.init();
  const signer = identity.notificationSigner();
  const events = new ControlPlaneEventBus();
  const sources = new Map<string, string>();
  const pages = new Map<string, NodeNotificationPage["items"]>();
  const submitted: number[] = [];
  const blocked = new Set<string>();
  const failures: string[] = [];
  const start = () => new NotificationDelivery({ database, signer, events, origin: "https://push.example.test",
    warn: () => failures.push("delivery"),
    allows: async (authority, source) => !blocked.has(authority.principal) && (!source || sources.get(source.instanceId) === source.nodeId),
    inbox: {
      getNodeNotificationPolicy: async () => ({ enabled: true, revision: 1 }),
      listControlledInstances: async () => Array.from(sources, ([id, nodeId]) => ({ id, nodeId }) as never),
      requireControlledInstance: async (id) => ({ id, nodeId: sources.get(id) }) as never,
      async notificationPage(nodeId, instanceId, query) {
        assert.equal(sources.get(instanceId), nodeId);
        const items = pages.get(instanceId) ?? [];
        const selected = query.after === undefined ? items.filter((item) => !query.before || item.revision < query.before).reverse()
          : items.filter((item) => item.revision > query.after!);
        return { revision: items.length, items: selected.slice(0, query.limit), hasMore: selected.length > query.limit };
      },
    },
    async fetchImpl(url, init) {
      assert.equal(new Headers(init?.headers).has("authorization"), false);
      const body = JSON.parse(String(init!.body));
      if (String(url).endsWith("/submit")) {
        assert.equal(body.senderPublicKey, signer.publicKey);
        assert.equal("message" in body, false);
        submitted.push(body.grantRevision);
        return Response.json({ data: { status: "accepted", deliveryKey: body.deliveryKey } });
      }
      return Response.json({ data: body });
    },
  });
  let service = start();
  context.after(async () => { await service.close(); await database.close(); rmSync(root, { recursive: true, force: true }); });
  async function subscribe(principal: string) {
    const authority = { principal, authorityId: `authority_${principal}` };
    const phone = generateKeyPairSync("ed25519");
    const installationId = phone.publicKey.export({ format: "jwk" }).x!;
    const encryption = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
    const offer = await service.devices.handle(authority, { action: "prepare", mode: "direct", installationId,
      encryptionKey: { kty: "EC", crv: "P-256", x: encryption.x!, y: encryption.y! } });
    assert.equal(offer.status, "pending");
    const { grantRevision } = offer.grant;
    let sequence = 0;
    const report = (action: "activate" | "foreground" | "background" | "presented", notificationId = "") => {
      const proof = { action, installationId, grantRevision, sequence: ++sequence, notificationId };
      const signature = sign(null, Buffer.from(notificationDeviceInput(signer.publicKey, proof)), phone.privateKey).toString("base64url");
      return service.devices.handle(authority, { ...proof, signature });
    };
    assert.equal((await report("activate")).status, "active");
    return { grantRevision, report };
  }
  const foreground = await subscribe("user");
  const locked = await subscribe("cloud-account:shared");
  await foreground.report("foreground");
  function add(nodeId: string, instanceId: string) {
    sources.set(instanceId, nodeId);
    const items = pages.get(instanceId) ?? [];
    const revision = items.length + 1;
    const id = `ntf_${instanceId}_${revision}`;
    items.push({ id, revision, instanceId, sessionId: "session", createdAt: new Date().toISOString(), title: "Test", message: "Private", level: "info" });
    pages.set(instanceId, items);
    return { id, revision };
  }
  const first = add("unbound", "first");
  pages.get("first")![0].createdAt = new Date(Date.now() - 60_000).toISOString();
  events.publish(NotificationChangedEvent, { notificationId: first.id, revision: first.revision }, { scope: { nodeId: "unbound", instanceId: "first" } });
  assert.deepEqual(await foreground.report("presented", first.id), { status: "recorded", suppressed: true });
  await context.waitFor(() => assert.equal(submitted.length, 1));
  assert.deepEqual(submitted, [locked.grantRevision]);
  assert.deepEqual(await foreground.report("presented", first.id), { status: "recorded", suppressed: false });
  await foreground.report("background");
  add("other-account", "second");
  await service.sync({ nodeId: "other-account", instanceId: "second" });
  await context.waitFor(() => assert.equal(submitted.length, 3));
  assert.deepEqual(new Set(submitted.slice(1)), new Set([locked.grantRevision, foreground.grantRevision]));
  await context.waitFor(async () => assert.equal(await database.notificationPush.first(), undefined));
  await service.close();
  blocked.add("cloud-account:shared");
  add("unbound", "first");
  service = start();
  await service.recover();
  await context.waitFor(() => assert.equal(submitted.length, 4));
  assert.equal(submitted.at(-1), foreground.grantRevision);
  await service.devices.reconcile();
  assert.equal((await database.notificationPush.devices()).length, 1);
  await foreground.report("foreground");
  const retry = add("unbound", "first");
  await service.sync({ nodeId: "unbound", instanceId: "first" });
  const queued = await database.notificationPush.first();
  assert.equal(queued?.notificationId, retry.id);
  await database.notificationPush.retry(queued!, new Date(Date.now() + 60_000).toISOString());
  assert.deepEqual(await foreground.report("presented", retry.id), { status: "recorded", suppressed: false });
  assert.equal(await database.notificationPush.pending(foreground.grantRevision, retry.id), true);
  await database.notificationPush.finish(foreground.grantRevision, retry.id);
  add("other-account", "second");
  await service.sync({ nodeId: "other-account", instanceId: "second" });
  sources.delete("second");
  events.publish("node.deleted", { nodeId: "other-account" });
  await context.waitFor(async () => assert.equal(await database.notificationPush.first(), undefined));
  assert.equal(submitted.length, 4);
  assert.deepEqual(failures, []);
});
