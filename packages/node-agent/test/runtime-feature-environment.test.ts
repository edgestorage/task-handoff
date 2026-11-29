import assert from "node:assert/strict";
import test from "node:test";
import {
  localMiniAppRuntimeEnvironment,
  miniAppDebugFeatureEnabled,
  miniAppDebugRuntimeEnvironment,
  miniAppsRuntimeEnvironment,
} from "../src/runtimes/runtime-feature-environment.ts";

test("the mini-app feature flag is enabled only by the exact value 1", () => {
  assert.deepEqual(miniAppsRuntimeEnvironment({ TASK_HANDOFF_MINI_APPS_ENABLED: "1" }), {
    TASK_HANDOFF_MINI_APPS_ENABLED: "1",
  });
  for (const value of [undefined, "", "0", "true", "yes", " 1 "]) {
    assert.deepEqual(miniAppsRuntimeEnvironment({ TASK_HANDOFF_MINI_APPS_ENABLED: value }), {
      TASK_HANDOFF_MINI_APPS_ENABLED: "0",
    });
  }
});

test("local controlled instances receive the Node Agent's fixed Node executable", () => {
  assert.deepEqual(localMiniAppRuntimeEnvironment({}, "/opt/task-handoff/node"), {
    TASK_HANDOFF_MINI_APP_NODE_EXECUTABLE: "/opt/task-handoff/node",
  });
  assert.deepEqual(localMiniAppRuntimeEnvironment({ TASK_HANDOFF_MINI_APP_NODE_EXECUTABLE: " /custom/node " }, "/opt/task-handoff/node"), {
    TASK_HANDOFF_MINI_APP_NODE_EXECUTABLE: "/custom/node",
  });
});

test("mini-app debugging can be rolled back independently", () => {
  for (const value of [undefined, "", "1", "true", "yes"]) {
    assert.equal(miniAppDebugFeatureEnabled({ TASK_HANDOFF_MINI_APP_DEBUG_ENABLED: value }), true);
  }
  for (const value of ["0", "false", "OFF", " no "]) {
    assert.equal(miniAppDebugFeatureEnabled({ TASK_HANDOFF_MINI_APP_DEBUG_ENABLED: value }), false);
    assert.deepEqual(miniAppDebugRuntimeEnvironment({ TASK_HANDOFF_MINI_APP_DEBUG_ENABLED: value }), {
      TASK_HANDOFF_MINI_APP_DEBUG_ENABLED: "0",
    });
  }
});
