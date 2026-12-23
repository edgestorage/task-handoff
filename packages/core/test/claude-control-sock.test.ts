import assert from "node:assert/strict";
import net from "node:net";
import { PassThrough } from "node:stream";
import test from "node:test";
import { callClaudeControl, subscribeClaudeDaemonJob } from "../src/core/claude-control-sock.ts";

test("Claude replies and subscriptions decode UTF-8 independently across packets", async (context) => {
  const reply = Object.assign(new PassThrough(), { setTimeout() {} });
  const subscription = new PassThrough();
  const sockets = [reply, subscription];
  context.mock.method(net, "connect", () => sockets.shift());
  const request = callClaudeControl({ op: "list" });
  const messages: unknown[] = [];
  const stop = subscribeClaudeDaemonJob("abcde123", { onMessage: (message) => messages.push(message) });
  const message = { text: "中文消息🧪" };
  for (const byte of Buffer.from(JSON.stringify(message) + "\n")) {
    reply.write(Buffer.of(byte));
    subscription.write(Buffer.of(byte));
  }
  assert.deepEqual(await request, message);
  assert.deepEqual(messages, [message]);
  stop();
});
