import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { NotificationRecipientSchema, notificationSigningInput } from "@task-handoff/cloud-contracts";
import { openNotification, sealNotification } from "../src/control-plane/notifications/envelope.ts";
import { notificationGateway } from "../src/control-plane/notifications/gateway.ts";

function sender() {
  const keys = generateKeyPairSync("ed25519");
  return { publicKey: keys.publicKey.export({ format: "jwk" }).x!,
    sign: (message: string) => sign(null, Buffer.from(message), keys.privateKey).toString("base64url") };
}

function device(installationId: string, senderPublicKey: string) {
  const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    recipient: NotificationRecipientSchema.parse({
      installationId, senderPublicKey, encryptionKey: keys.publicKey.export({ format: "jwk" }),
      grantRevision: 1, expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }),
    privateKey: keys.privateKey.export({ format: "jwk" }),
  };
}

const notification = {
  id: "ntf_sensitive_id", instanceId: "inst_private", sessionId: "session_private", revision: 11,
  title: "Private title", message: "部署完成", level: "success" as const, createdAt: "2026-12-24T00:00:00.000Z",
};

test("iOS opens the Control Plane JWE and rejects tampering and stale grants", { skip: process.platform !== "darwin" }, async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "notification-interop-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const mobile = fileURLToPath(new URL("../../../apps/mobile/", import.meta.url));
  const binary = join(directory, "check");
  execFileSync("xcrun", ["swiftc", join(mobile, "modules/task-handoff-notifications/ios/NotificationEnvelope.swift"),
    join(mobile, "scripts/check-notification-envelope.swift"), "-o", binary]);
  const signer = sender();
  const { recipient, privateKey } = device("phone", signer.publicKey);
  const envelope = await sealNotification({ notification, signer, recipient, expiresAt: Date.now() + 30_000 });
  const open = (grant = recipient, input = envelope) => execFileSync(binary, [], {
    input: JSON.stringify({ grant, envelope: input, secret: privateKey.d }), encoding: "utf8",
  }).trim();
  assert.equal(open(), notification.message);
  assert.equal(open({ ...recipient, grantRevision: 2 }), "rejected");
  assert.equal(open(recipient, { ...envelope, ciphertext: envelope.ciphertext + "X" }), "rejected");
});

const androidClasspath = process.env.NOTIFICATION_ANDROID_TEST_CLASSPATH;
test("Android opens the Control Plane JWE and rejects tampering and stale grants", {
  skip: androidClasspath ? false : "Set NOTIFICATION_ANDROID_TEST_CLASSPATH to bcprov-jdk18on and org.json jars",
}, async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "notification-android-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const mobile = fileURLToPath(new URL("../../../apps/mobile/", import.meta.url));
  execFileSync("javac", ["-cp", androidClasspath!, "-d", directory,
    join(mobile, "modules/task-handoff-notifications/android/src/main/java/expo/modules/taskhandoffnotifications/NotificationEnvelope.java"),
    join(mobile, "scripts/NotificationEnvelopeCheck.java")]);
  const signer = sender();
  const { recipient, privateKey } = device("phone", signer.publicKey);
  const encoded = createPrivateKey({ key: privateKey, format: "jwk" }).export({ type: "pkcs8", format: "der" }).toString("base64");
  const envelope = await sealNotification({ notification, signer, recipient, expiresAt: Date.now() + 30_000 });
  const open = (grant = recipient, input = envelope) => execFileSync("java", ["-cp", `${directory}${delimiter}${androidClasspath}`,
    "expo.modules.taskhandoffnotifications.NotificationEnvelopeCheck"], {
    input: JSON.stringify({ grant, envelope: input, privateKey: encoded }), encoding: "utf8",
  }).trim();
  assert.equal(open(), notification.message);
  assert.equal(open({ ...recipient, grantRevision: 2 }), "rejected");
  assert.equal(open(recipient, { ...envelope, ciphertext: envelope.ciphertext + "X" }), "rejected");
});

test("per-installation JWE keeps content private and retry identity stable", async () => {
  const signer = sender();
  const phone = device("phone", signer.publicKey);
  const tablet = device("tablet", signer.publicKey);
  const options = { notification, signer, expiresAt: Date.now() + 120_000 };
  const envelope = await sealNotification({ ...options, recipient: phone.recipient });
  const retry = await sealNotification({ ...options, recipient: phone.recipient });
  const other = await sealNotification({ ...options, recipient: tablet.recipient });
  assert.equal(envelope.expiresAt, phone.recipient.expiresAt);
  assert.equal(envelope.deliveryKey, retry.deliveryKey);
  assert.notEqual(envelope.ciphertext, retry.ciphertext);
  assert.notEqual(envelope.deliveryKey, other.deliveryKey);
  const { revision, ...content } = notification;
  for (const field of Object.values(content)) assert.ok(!JSON.stringify(envelope).includes(field));
  assert.deepEqual(await openNotification({ ...phone, envelope: { ...envelope, future: true } }), content);
  assert.deepEqual(await openNotification({ ...tablet, envelope: other }), content);
  await assert.rejects(openNotification({ ...tablet, envelope }));
  await assert.rejects(openNotification({ ...phone, privateKey: tablet.privateKey, envelope }));
  await assert.rejects(openNotification({ ...phone, envelope, recipient: { ...phone.recipient, grantRevision: 2 } }));
});

test("recipient checks trusted sender, expiry, signature and encrypted delivery identity", async () => {
  const signer = sender();
  const phone = device("phone", signer.publicKey);
  const options = { notification, signer, expiresAt: Date.now() + 30_000, recipient: phone.recipient };
  const envelope = await sealNotification(options);
  await assert.rejects(sealNotification({ ...options, signer: sender() }));
  await assert.rejects(sealNotification({ ...options, expiresAt: Date.now() - 1 }));
  for (const changes of [
    { senderPublicKey: sender().publicKey }, { installationId: "another" }, { expiresAt: new Date(0).toISOString() },
    { expiresAt: phone.recipient.expiresAt }, { ciphertext: `X${envelope.ciphertext.slice(1)}` },
    { signature: "a".repeat(86) }, { grantRevision: 2 },
  ]) await assert.rejects(openNotification({ ...phone, envelope: { ...envelope, ...changes } }));
  const mismatch = { ...envelope, deliveryKey: "x".repeat(43) };
  mismatch.signature = signer.sign(notificationSigningInput(mismatch));
  await assert.rejects(openNotification({ ...phone, envelope: mismatch }), /delivery mismatch/);
});

test("oversize encrypted payload is not truncated or converted to plaintext", async () => {
  const signer = sender();
  const { recipient } = device("phone", signer.publicKey);
  await assert.rejects(sealNotification({
    signer, recipient, expiresAt: Date.now() + 30_000,
    notification: { ...notification, message: "\u0001".repeat(500) },
  }), { code: "NOTIFICATION_ENVELOPE_INVALID" });
});

test("gateway checks live grant again after sealing, refuses redirects and verifies acknowledgement identity", async () => {
  const signer = sender();
  const phone = device("phone", signer.publicKey);
  const grant = { signer, recipient: phone.recipient };
  const input = {
    delivery: { installationId: "phone", grantRevision: 1, notificationId: notification.id },
    notification, expiresAt: Date.now() + 30_000, signal: new AbortController().signal,
  };
  const origin = "https://gateway.example.test";
  const requests: string[] = [];
  let authorized = true;
  let status = 200;
  const fetchImpl: typeof fetch = async (url, init) => {
    assert.equal(String(url), `${origin}/api/v1/notifications/submit`);
    assert.equal(init?.redirect, "error");
    const body = String(init?.body);
    assert.ok(!body.includes(notification.instanceId));
    const envelope = JSON.parse(body);
    const content = await openNotification({ ...phone, envelope });
    assert.equal(content.message, notification.message);
    requests.push(envelope.deliveryKey);
    return Response.json({ data: { status: "accepted", deliveryKey: requests.length === 1 ? "b".repeat(43) : envelope.deliveryKey } }, { status });
  };
  const options = { origin, fetchImpl, authorize: () => authorized ? grant : undefined };
  assert.throws(() => notificationGateway({ ...options, origin: "http://gateway.example.test" }));
  const send = notificationGateway(options);
  const pending = send(input);
  authorized = false;
  assert.equal(await pending, "rejected");
  assert.equal(requests.length, 0);
  authorized = true;
  assert.equal(await send(input), "retry");
  assert.equal(await send(input), "accepted");
  status = 503;
  assert.equal(await send(input), "retry");
  status = 410;
  assert.equal(await send(input), "revoked");
  status = 413;
  assert.equal(await send(input), "rejected");
  assert.equal(new Set(requests).size, 1);
});
