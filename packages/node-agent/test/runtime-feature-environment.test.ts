import assert from "node:assert/strict";
import test from "node:test";
import {
  fileAccessScopeRuntimeEnvironment,
  localThMiniAppRuntimeEnvironment,
  thMiniAppDebugFeatureEnabled,
  thMiniAppDebugRuntimeEnvironment,
  thMiniAppsRuntimeEnvironment,
} from "../src/runtimes/runtime-feature-environment.ts";

test("the hidden file access scope gate is enabled only by the exact value 1", () => {
  assert.deepEqual(fileAccessScopeRuntimeEnvironment({ TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED: "1" }), {
    TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED: "1",
  });
  for (const value of [undefined, "", "0", "true", "yes", " 1 "]) {
    assert.deepEqual(fileAccessScopeRuntimeEnvironment({ TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED: value }), {
      TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED: "0",
    });
  }
});

test("the th-mini-app feature flag is enabled only by the exact value 1", () => {
  assert.deepEqual(thMiniAppsRuntimeEnvironment({ TASK_HANDOFF_TH_MINI_APPS_ENABLED: "1" }), {
    TASK_HANDOFF_TH_MINI_APPS_ENABLED: "1",
  });
  for (const value of [undefined, "", "0", "true", "yes", " 1 "]) {
    assert.deepEqual(thMiniAppsRuntimeEnvironment({ TASK_HANDOFF_TH_MINI_APPS_ENABLED: value }), {
      TASK_HANDOFF_TH_MINI_APPS_ENABLED: "0",
    });
  }
});

test("local controlled instances receive the Node Agent's fixed Node executable", () => {
  assert.deepEqual(localThMiniAppRuntimeEnvironment({}, "/opt/task-handoff/node"), {
    TASK_HANDOFF_TH_MINI_APP_NODE_EXECUTABLE: "/opt/task-handoff/node",
  });
  assert.deepEqual(localThMiniAppRuntimeEnvironment({ TASK_HANDOFF_TH_MINI_APP_NODE_EXECUTABLE: " /custom/node " }, "/opt/task-handoff/node"), {
    TASK_HANDOFF_TH_MINI_APP_NODE_EXECUTABLE: "/custom/node",
  });
});

test("th-mini-app debugging can be rolled back independently", () => {
  for (const value of [undefined, "", "1", "true", "yes"]) {
    assert.equal(thMiniAppDebugFeatureEnabled({ TASK_HANDOFF_TH_MINI_APP_DEBUG_ENABLED: value }), true);
  }
  for (const value of ["0", "false", "OFF", " no "]) {
    assert.equal(thMiniAppDebugFeatureEnabled({ TASK_HANDOFF_TH_MINI_APP_DEBUG_ENABLED: value }), false);
    assert.deepEqual(thMiniAppDebugRuntimeEnvironment({ TASK_HANDOFF_TH_MINI_APP_DEBUG_ENABLED: value }), {
      TASK_HANDOFF_TH_MINI_APP_DEBUG_ENABLED: "0",
    });
  }
});
