import assert from "node:assert/strict";
import test from "node:test";
import { ControlPlaneService } from "../src/control-plane/application/service.ts";

const digest = `sha256:${"b".repeat(64)}`;

test("th-mini-app frontend file proxy is rejected before node-agent access when disabled", async () => {
  const previous = process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED;
  delete process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED;
  try {
    let instanceResolved = false;
    const service = Object.create(ControlPlaneService.prototype) as ControlPlaneService & {
      requireControlledInstance: (instanceId: string, requireRunning: boolean) => Promise<unknown>;
    };
    service.requireControlledInstance = async () => {
      instanceResolved = true;
      throw new Error("The feature gate must run before instance resolution.");
    };

    await assert.rejects(
      service.thMiniAppFrontendFile("instance_one", "th_mini_app_one", "index.html", { revision: 3, digest }),
      (error: Error & { statusCode?: number; code?: string }) => {
        assert.equal(error.statusCode, 403);
        assert.equal(error.code, "feature_disabled");
        return true;
      },
    );
    assert.equal(instanceResolved, false);
  } finally {
    if (previous === undefined) delete process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED;
    else process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED = previous;
  }
});
