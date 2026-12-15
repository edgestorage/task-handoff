import assert from "node:assert/strict";
import test from "node:test";
import { instanceEndpointAccess } from "../src/core/instance-endpoint-access.ts";

test("managed thctl endpoints are private to their dedicated transport", () => {
  for (const path of [
    "/api/thctl-instance-connections",
    "/api/thctl-instance-connections/requests/thcreq_one/decision",
    "/api/thctl-instance-connections/connections/cp_one",
    "/api/internal/thctl-instance-connection",
    "/api/internal/thctl-instance-http",
  ]) {
    assert.equal(instanceEndpointAccess(path), "thctl-instance-private", path);
  }
  assert.equal(instanceEndpointAccess("/api/browser-control/relay"), "generic");
  assert.equal(instanceEndpointAccess("/api/internal/remote-desktop/attach"), "remote-desktop-private");
  assert.equal(instanceEndpointAccess("/api/%2e%2e/internal/remote-desktop/attach"), "invalid");
  assert.equal(instanceEndpointAccess("/api/ai-sessions/ais_1/color-tags/red"), "ai-session-color-tag-action");
  assert.equal(instanceEndpointAccess("/api/ai-sessions/ais_1/pinned"), "ai-session-pin-action");
});
