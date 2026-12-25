import assert from "node:assert/strict";
import test from "node:test";
import { NOTIFICATION_AGENT_TOOL_SCHEMAS } from "@task-handoff/protocol/notification-agent-tools";

const { input, output } = NOTIFICATION_AGENT_TOOL_SCHEMAS.send_notification;
const content = { title: "  完成 ", message: " 测试通过\n" };

test("send_notification projects only model-owned content", () => {
  assert.deepEqual(input.parse({
    ...content, accountId: "outside", deviceId: "other", instanceId: "fake", sessionId: "fake",
    nodeId: "fake", clientRequestId: "fake", url: "https://example.org", future: 1,
  }), { title: "完成", message: "测试通过", level: "info" });
  for (const level of ["info", "success", "warning", "error"]) {
    assert.equal(input.parse({ ...content, level }).level, level);
  }
});

test("send_notification rejects invalid content before sending", () => {
  for (const changes of [
    { title: "\t" }, { message: "\n" }, { message: 2 }, { level: "critical" }, { level: null },
    { title: "a".repeat(101) }, { message: "a".repeat(501) },
  ]) assert.equal(input.safeParse({ ...content, ...changes }).success, false);
  assert.ok(input.safeParse({ title: "a".repeat(100), message: "b".repeat(500) }).success);
});

test("only acceptance with an opaque ID is a successful result", () => {
  const accepted = { status: "accepted", notificationId: "opaque-id" };
  assert.deepEqual(output.parse({ ...accepted, devices: ["secret"], future: true }), accepted);
  for (const status of ["delivered", "no_devices", "unbound", "rate_limited"]) {
    assert.equal(output.safeParse({ ...accepted, status }).success, false);
  }
  assert.equal(output.safeParse({ status: "accepted" }).success, false);
});
