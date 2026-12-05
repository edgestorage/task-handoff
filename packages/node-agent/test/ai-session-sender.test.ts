import assert from "node:assert/strict";
import test from "node:test";
import { AI_SESSION_SENDER_CONTROL_PLANE_HEADER } from "@task-handoff/protocol/ai-sessions";
import { trustedAiSessionSenderControlPlaneId } from "../src/instances/ai-session-sender.ts";

test("authenticated pairing identity overrides a forged sender header", () => {
  assert.equal(trustedAiSessionSenderControlPlaneId({
    headers: { [AI_SESSION_SENDER_CONTROL_PLANE_HEADER]: "cpl_forged" },
    authenticatedControlPlaneId: "cpl_paired",
    localManagerAuth: false,
  }), "cpl_paired");
});

test("local manager requests preserve only a valid sender header", () => {
  assert.equal(trustedAiSessionSenderControlPlaneId({
    headers: { [AI_SESSION_SENDER_CONTROL_PLANE_HEADER]: " cpl_local " },
    localManagerAuth: true,
  }), "cpl_local");
  assert.equal(trustedAiSessionSenderControlPlaneId({
    headers: { [AI_SESSION_SENDER_CONTROL_PLANE_HEADER]: "x".repeat(161) },
    localManagerAuth: true,
  }), undefined);
  assert.equal(trustedAiSessionSenderControlPlaneId({
    headers: { [AI_SESSION_SENDER_CONTROL_PLANE_HEADER]: "cpl_untrusted" },
    localManagerAuth: false,
  }), undefined);
});
