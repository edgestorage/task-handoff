import assert from "node:assert/strict";
import test from "node:test";
import { createControlPlaneTriggersApi } from "../src/triggers.ts";

test("session trigger presence uses the snapshot and revision-delta endpoint shapes", async () => {
  const requests: string[] = [];
  const api = createControlPlaneTriggersApi({
    async request(path: string) {
      requests.push(path);
      if (path.includes("sinceRevision=4")) {
        return {
          data: {
            revision: 5,
            sinceRevision: 4,
            syncRequired: false,
            upserts: [{ instanceId: "inst_1", sessionId: "session-a", active: true, revision: 5 }],
            removed: [],
          },
        };
      }
      return {
        data: {
          revision: 5,
          presences: [{ instanceId: "inst_1", sessionId: "session-a", active: true, revision: 5 }],
        },
      };
    },
  } as never);

  assert.deepEqual(await api.listSessionTriggerPresence(), {
    revision: 5,
    presences: [{ instanceId: "inst_1", sessionId: "session-a", active: true, revision: 5 }],
  });
  assert.deepEqual(await api.listSessionTriggerPresence(4), {
    revision: 5,
    sinceRevision: 4,
    syncRequired: false,
    upserts: [{ instanceId: "inst_1", sessionId: "session-a", active: true, revision: 5 }],
    removed: [],
  });
  assert.deepEqual(requests, ["/api/session-trigger-presence", "/api/session-trigger-presence?sinceRevision=4"]);
});
